/**
 * credential-canary.db.test.ts — no stored credential reaches contributed output.
 *
 * Every encrypted credential column holds a canary, stored through
 * fn_ems_encrypt_secret. An org manager of that organization then gets every
 * view, prepares every action, and runs every watcher and search in the real
 * root's snapshot, and a super admin prepares every action again, so a
 * prepare that refuses anyone else before it reads (deleting an
 * organization, changing a role, removing a person, billing's failed and
 * refunded transitions) is scanned past that refusal too, and so are the
 * steps the installation scope holds for a super admin alone (creating an
 * organization, the user actions on another super admin, #324). No response
 * body or console line may carry any canary as plaintext, base64, hex or
 * stored ciphertext. Every view must be dispatched and its loader run, and
 * every action prepared and its own available() and prepare run, and every
 * watcher and search run, so a new contribution is covered without editing
 * this file. Self-tests prove the scan and the loops catch a loader,
 * prepare, available(), watcher or search that leaks any decrypted canary.
 *
 * MGM_METERING_FIXTURES is on for the whole file, so one seeded microgrid
 * is served by the synthetic metering source, one mixing synthetic and real
 * edges is refused by it, and the others, with canary credentials, are
 * served by OpenEMS at an address nothing answers on. The environment those
 * paths read is pinned in beforeAll, so they run the same with or without a
 * developer's own settings.
 *
 * Requires a running local Supabase (same harness as rls.test.ts).
 */
import type { User } from "@supabase/supabase-js";
import aws4 from "aws4";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import {
  assertEnvironmentReady,
  cleanupTestData,
  createTestUser,
  LOCAL_SUPABASE_URL,
  mintServiceRoleJwt,
  runAsDatabaseOwner,
  serviceClient,
  shouldSkip,
  type TestUser,
} from "@/lib/supabase/__tests__/rls.helpers";
import type { UserRoleRecord } from "@/lib/types/domain";
import type { SurfaceSnapshot } from "../surface-registry";

// Passes through to the real snapshot, except while dispatchEveryView serves one.
let served: SurfaceSnapshot | null = null;
const serve = (s: SurfaceSnapshot | null) => {
  served = s;
};
vi.mock("../snapshot", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../snapshot")>();
  return { surfaceSnapshot: async () => served ?? actual.surfaceSnapshot() };
});

import { SITE_DAY_PROBLEMS } from "@/lib/metering/surface/site-day-model";
import { getMgmRuntime } from "@/lib/runtime/root";
import type { ActionDef, ViewDef } from "../../../surface";
import { createFmt } from "../../../fmt";
import { hostContext } from "../access";
import {
  CREDENTIAL_COLUMNS,
  assertNoCanary,
  canaryMicrogrids,
  collectEverySignalAndSearch,
  dispatchEveryView,
  encryptedColumnsInSchema,
  NOWHERE,
  OPENEMS_PATHS,
  ROW_KEY,
  OWNER_ONLY_TABLES,
  prepareEveryAction,
  repeatedCanaryIds,
  seedCanaries,
  seedCanaryIncident,
  seedCanaryOperation,
  TENANT_METER_COMPONENT,
  type Canary,
  type CanaryIds,
} from "./credential-canary";
import { BROWSER } from "@/lib/runtime/caller";

const IDS: CanaryIds = {
  orgId: "e7400000-0000-4000-8000-000000000001",
  communityId: "e7400000-0000-4000-8001-000000000001",
  merchantId: "e7400000-0000-4000-8009-000000000001",
  microgridIds: {
    keycloak: "e7400000-0000-4000-8002-000000000001",
    bearer: "e7400000-0000-4000-8002-000000000002",
    basic: "e7400000-0000-4000-8002-000000000003",
    aws: "e7400000-0000-4000-8002-000000000004",
  },
  syntheticMicrogridId: "e7400000-0000-4000-8002-000000000005",
  mixedMicrogridId: "e7400000-0000-4000-8002-000000000006",
  billingPeriodId: "e7400000-0000-4000-8007-000000000001",
  tenantId: "e7400000-0000-4000-8004-000000000001",
  lineItemId: "e7400000-0000-4000-8005-000000000001",
  paymentAttemptId: "e7400000-0000-4000-8008-000000000001",
  tenantAccessId: "e7400000-0000-4000-800a-000000000001",
  // The manager's invited colleague's account id, filled in beforeAll once it is created.
  staffUserId: "",
  // The invited second super admin's account id, filled in beforeAll once it
  // is created. Its placeholder differs from staffUserId's, since
  // seedCanaries, which runs first, refuses an id given twice.
  installationUserId: "-",
  rateScheduleId: "e7400000-0000-4000-8006-000000000001",
  gridTariffId: "e7400000-0000-4000-800d-000000000001",
  edgeId: "e7400000-0000-4000-800c-000000000001",
  deviceId: "e7400000-0000-4000-800b-000000000001",
  operationId: "e7400000-0000-4000-800e-000000000001",
  incidentId: "e7400000-0000-4000-800f-000000000001",
  erpnextPostingId: "e7400000-0000-4000-8010-000000000001",
  checkRunId: "e7400000-0000-4000-8011-000000000001",
  checkResultId: "e7400000-0000-4000-8012-000000000001",
  unitIds: [1, 2, 3, 4, 5, 6].map((n) => `e7400000-0000-4000-8003-00000000000${n}`),
};
const MICROGRIDS = canaryMicrogrids(IDS);
const EMAIL = "gui-canary-manager@test.local";
const TENANT_EMAIL = "gui-canary-tenant@test.local";
/** The person whose access to the canary tenant (IDS.tenantAccessId) the access removal's prepare reads. */
const ACCESS_EMAIL = "gui-canary-access@test.local";
/** The manager's colleague, invited and not yet signed in: the `org.user` the user actions' prepares read (IDS.staffUserId). */
const COLLEAGUE_EMAIL = "gui-canary-colleague@test.local";
/** A super admin, who prepares every action a second time. */
const SUPER_EMAIL = "gui-canary-super@test.local";
/** A second super admin, invited and not yet signed in: the `org.user` the installation scope holds (IDS.installationUserId). */
const OTHER_SUPER_EMAIL = "gui-canary-other-super@test.local";
const COLUMNS = Object.entries(CREDENTIAL_COLUMNS).flatMap(([t, cs]) => cs.map((c) => `${t}.${c}`));

let manager: TestUser;
let roles: UserRoleRecord[];
let superAdmin: TestUser;
let superRoles: UserRoleRecord[];
let tenant: TestUser;
let tenantRoles: UserRoleRecord[];
let canaries: Canary[];

const contextOf = (user: TestUser, email: string, rows: UserRoleRecord[]) => {
  const made = hostContext({ user: { id: user.userId, email } as User, roles: rows }, new Headers({ "accept-language": "en" }), {
    newClient: async () => user.client,
    makeFmt: (locale) => createFmt({ locale }),
    caller: BROWSER,
  });
  if (!made.ok) throw new Error("canary context refused");
  return made.ctx;
};
const ctx = () => contextOf(manager, EMAIL, roles);
const superCtx = () => contextOf(superAdmin, SUPER_EMAIL, superRoles);
/** A tenant of every seeded unit, and of nothing else. */
const tenantCtx = () => contextOf(tenant, TENANT_EMAIL, tenantRoles);

// payment_merchant_versions references organizations without ON DELETE
// CASCADE, so its rows go first, as in gate.db.test.ts; if that foreign key
// gains a cascade, this delete becomes a no-op.
async function cleanup() {
  const svc = await serviceClient();
  const { error } = await svc.from("payment_merchant_versions").delete().eq("org_id", IDS.orgId);
  if (error) throw new Error(`[cleanup] payment_merchant_versions: ${error.message}`);
  await cleanupTestData({ orgIds: [IDS.orgId], userEmails: [EMAIL, TENANT_EMAIL, ACCESS_EMAIL, COLLEAGUE_EMAIL, SUPER_EMAIL, OTHER_SUPER_EMAIL] });
}

beforeAll(async () => {
  if (shouldSkip()) return;
  await assertEnvironmentReady();
  // Read when the root loads its platform plugins, which happens on the first getMgmRuntime() below.
  vi.stubEnv("MGM_METERING_FIXTURES", "1");
  // The stored credentials are decrypted through a service-role client the
  // product builds from SUPABASE_SERVICE_ROLE_KEY (src/lib/supabase/service.ts)
  // and the server Supabase URL, where SUPABASE_INTERNAL_URL wins over
  // MGM_PUBLIC_SUPABASE_URL (getServerSupabaseUrl,
  // src/lib/config/public-runtime-config.ts); without them every decrypt
  // fails before an OpenEMS client is made. Any MGM_OPENEMS_* setting sends
  // every microgrid to the environment-configured backend before the database is read
  // (resolveOpenEmsConfig, src/lib/metering/openems-provider.ts). Keycloak
  // stops before any token request: its http token address is refused by
  // src/lib/openems/keycloak.ts whether or not it is approved, so the
  // approved list is emptied only to pin it. If any of these files reads
  // other names, revisit.
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", await mintServiceRoleJwt());
  vi.stubEnv("MGM_PUBLIC_SUPABASE_URL", LOCAL_SUPABASE_URL);
  vi.stubEnv("SUPABASE_INTERNAL_URL", "");
  for (const name of ["MGM_OPENEMS_MICROGRID_ID", "MGM_OPENEMS_URL", "MGM_OPENEMS_USERNAME", "MGM_OPENEMS_PASSWORD"]) vi.stubEnv(name, "");
  vi.stubEnv("OPENEMS_KEYCLOAK_TOKEN_URLS", "");
  // The canary backend is NOWHERE, a localhost address, which the backend URL
  // check (src/lib/openems/backend-url.ts) lets through only with this
  // development opt-in; without it no request carrying a decrypted credential
  // would be sent, and the Authorization checks below would find none.
  vi.stubEnv("MGM_OPENEMS_ALLOW_LOCALHOST", "1");
  await cleanup();
  const svc = await serviceClient();
  canaries = await seedCanaries(svc, IDS);
  seedCanaryOperation(IDS);
  seedCanaryIncident(IDS);
  // Ask the assistant is prepared only while the assistant plugin is on for the organization (its
  // available() refuses before prepare otherwise), and the plugin is off without a row. The canary
  // prepares every action, so the organization has it on. The step it then shows is the one
  // ASSISTED_RUN_DESTINATION selects: today the "nothing is sent" step, which names no provider. The
  // provider's form (its facts and retention warnings) is scanned directly in
  // src/lib/assistant-models/__tests__/credential-canary.test.ts. If the action stops depending on the
  // plugin's state, drop this.
  const assistantOn = await svc
    .from("mgm_plugins")
    .upsert({ org_id: IDS.orgId, plugin_name: "assistant", version: "0.1.0", enabled: true }, { onConflict: "org_id,plugin_name" });
  if (assistantOn.error) throw new Error(`[fixture] assistant plugin: ${assistantOn.error.message}`);
  // ERPNext is off without a row too; on, its mapping view loads (its loader calls the canary's
  // books, an address nothing answers on), the selection's and the retry's prepares run, and its
  // watcher reports the canary's blocked posting.
  const erpnextOn = await svc
    .from("mgm_plugins")
    .upsert({ org_id: IDS.orgId, plugin_name: "erpnext", version: "0.1.0", enabled: true }, { onConflict: "org_id,plugin_name" });
  if (erpnextOn.error) throw new Error(`[fixture] erpnext plugin: ${erpnextOn.error.message}`);
  manager = await createTestUser({ email: EMAIL, role: "org_manager", scopeId: IDS.orgId });
  // An invitation not yet accepted, as the invite route makes one: an
  // account whose address is not confirmed, with its role.
  const colleague = await svc.auth.admin.createUser({ email: COLLEAGUE_EMAIL, email_confirm: false });
  if (colleague.error || !colleague.data.user) throw new Error(`[fixture] colleague: ${colleague.error?.message ?? "none"}`);
  IDS.staffUserId = colleague.data.user.id;
  const colleagueRole = await svc
    .from("user_roles")
    .insert({ user_id: IDS.staffUserId, role: "org_manager", scope_type: "org", scope_id: IDS.orgId });
  if (colleagueRole.error) throw new Error(`[fixture] colleague role: ${colleagueRole.error.message}`);
  const otherSuper = await svc.auth.admin.createUser({ email: OTHER_SUPER_EMAIL, email_confirm: false });
  if (otherSuper.error || !otherSuper.data.user) throw new Error(`[fixture] other super admin: ${otherSuper.error?.message ?? "none"}`);
  IDS.installationUserId = otherSuper.data.user.id;
  const otherSuperRole = await svc
    .from("user_roles")
    .insert({ user_id: IDS.installationUserId, role: "super_admin", scope_type: "org", scope_id: null });
  if (otherSuperRole.error) throw new Error(`[fixture] other super admin role: ${otherSuperRole.error.message}`);
  const { data, error } = await svc.from("user_roles").select("*").eq("user_id", manager.userId);
  if (error || !data?.length) throw new Error(`[fixture] user_roles: ${error?.message ?? "none"}`);
  roles = data as UserRoleRecord[];
  superAdmin = await createTestUser({ email: SUPER_EMAIL, role: "super_admin", scopeId: null });
  const supers = await svc.from("user_roles").select("*").eq("user_id", superAdmin.userId);
  if (supers.error || !supers.data?.length) throw new Error(`[fixture] super admin user_roles: ${supers.error?.message ?? "none"}`);
  superRoles = supers.data as UserRoleRecord[];
  const [first, ...rest] = IDS.unitIds;
  tenant = await createTestUser({
    email: TENANT_EMAIL,
    role: "tenant",
    scopeId: first,
    extraRoles: rest.map((scopeId) => ({ role: "tenant" as const, scopeType: "tenant" as const, scopeId })),
  });
  const held = await svc.from("user_roles").select("*").eq("user_id", tenant.userId);
  if (held.error || held.data?.length !== IDS.unitIds.length) throw new Error(`[fixture] tenant user_roles: ${held.error?.message ?? "count"}`);
  tenantRoles = held.data as UserRoleRecord[];
  const holder = await createTestUser({ email: ACCESS_EMAIL, role: null });
  const access = await svc
    .from("user_roles")
    .insert({ id: IDS.tenantAccessId, user_id: holder.userId, role: "tenant", scope_type: "tenant", scope_id: IDS.tenantId });
  if (access.error) throw new Error(`[fixture] tenant access: ${access.error.message}`);
}, 60_000);

afterAll(async () => {
  if (shouldSkip()) return;
  served = null;
  vi.unstubAllEnvs();
  await cleanup();
  // cleanupTestData ignores a failed organization delete; live ciphertexts must not stay behind.
  const svc = await serviceClient();
  const org = await svc.from("organizations").select("id").eq("id", IDS.orgId);
  const merchant = await svc.from("payment_merchant_accounts").select("id").eq("id", IDS.merchantId);
  expect([org.error, org.data, merchant.error, merchant.data]).toEqual([null, [], null, []]);
}, 60_000);

/** A view at `path` whose loader returns `load()`; the leaking ones are the self-tests' loaders. */
const view = (id: string, path: string, params: Record<string, string>, load: () => unknown) => ({
  plugin: "metering" as const,
  def: {
    id,
    kind: "metrics",
    path,
    params,
    ...(params.id ? { entity: "id" } : {}),
    cost: "db",
    declares: { keys: ["soc"] },
    examples: [{ title: "Canary" }],
    load: async () => load(),
  } as unknown as ViewDef,
});
const surface = (views: ReturnType<typeof view>[]): SurfaceSnapshot => ({
  views,
  actions: new Map(),
  nav: [],
  signals: [],
  status: [],
  search: [],
  entities: new Map(),
  guis: [],
});
const ok = (label: string) => ({ ok: true, model: { title: "Canary", actions: [], body: { tiles: [{ key: "soc", label, value: { t: "text", text: "x" } }] } } });
const refuse = (message: string) => ({ ok: false, status: 503, message });
const atMicrogrid = (load: () => unknown) => surface([view("acme.canary", "/microgrids/[id]", { id: "microgrid" }, load)]);
const canary = (column: string) => canaries.find((c) => c.column === column)!;
const scanAll = (results: { output: string }[]) => () => results.forEach((r) => assertNoCanary(r.output, canaries, "self-test"));

/** A canary read back as a loader with the service role could: the stored row, decrypted. */
async function decrypted(c: Canary): Promise<string> {
  const svc = await serviceClient();
  if (OWNER_ONLY_TABLES.has(c.table)) {
    // No API role reads the table, so the owner does, in one statement.
    const read = runAsDatabaseOwner(
      `SELECT public.fn_ems_decrypt_secret(${c.field}) AS plaintext FROM public.${c.table} WHERE ${ROW_KEY[c.table] ?? "id"} = '${c.rowId}'`,
    );
    if (!read.ok) throw new Error(`[self-test] read ${c.column}: ${read.output}`);
    const parsed = JSON.parse(read.stdout) as { plaintext: string }[] | { rows?: { plaintext: string }[] };
    const rows = Array.isArray(parsed) ? parsed : (parsed.rows ?? []);
    if (rows.length !== 1) throw new Error(`[self-test] read ${c.column}: ${rows.length} rows`);
    return rows[0].plaintext;
  }
  const { data: row, error: readError } = await svc.from(c.table).select(c.field).eq(ROW_KEY[c.table] ?? "id", c.rowId).single();
  if (readError) throw new Error(`[self-test] read ${c.column}: ${readError.message}`);
  const stored = (row as unknown as Record<string, unknown>)[c.field];
  const { data, error } = await svc.rpc("fn_ems_decrypt_secret", { p_ciphertext: stored });
  if (error) throw new Error(`[self-test] decrypt ${c.column}: ${error.message}`);
  return data as string;
}

describe.skipIf(shouldSkip())("credential canary", () => {
  it("gives every seeded row its own id", () => {
    // seedCanaries refuses a repeated id too; a repeat would leave a row's
    // parent out of seededParams without failing.
    expect(repeatedCanaryIds(IDS)).toEqual([]);
    expect(repeatedCanaryIds({ ...IDS, edgeId: IDS.tenantId })).toEqual([IDS.tenantId]);
    expect(repeatedCanaryIds({ ...IDS, unitIds: [...IDS.unitIds, IDS.microgridIds.basic] })).toEqual([IDS.microgridIds.basic]);
  });

  it("seeds every encrypted credential column the schema has", () => {
    expect(encryptedColumnsInSchema()).toEqual([...COLUMNS].sort());
    // The synthetic and mixed microgrids hold a second Basic password and a second bearer token.
    expect([...new Set(canaries.map((c) => c.column))].sort()).toEqual([...COLUMNS].sort());
  });

  it("no view in the real snapshot returns or logs a stored credential", async () => {
    const snapshot = (await getMgmRuntime()).mgmSurface.snapshot();
    // Every request to the canary backend address is recorded, then sent on
    // unchanged (nothing answers there).
    const sent: { url: string; body: string; headers: Record<string, string> }[] = [];
    const realFetch = globalThis.fetch;
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
      const url = input instanceof Request ? input.url : String(input);
      if (url.startsWith(NOWHERE)) sent.push({ url, body: String(init?.body ?? ""), headers: { ...(init?.headers as Record<string, string>) } });
      return realFetch(input, init);
    });
    let results: Awaited<ReturnType<typeof dispatchEveryView>>;
    try {
      results = await dispatchEveryView(ctx(), snapshot, IDS, serve, tenantCtx());
    } finally {
      fetchSpy.mockRestore();
    }
    expect(new Set(results.map((r) => r.id)).size).toBe(snapshot.views.length);
    for (const r of results) assertNoCanary(r.output, canaries, `${r.id} (${r.href}, ${r.status})`);

    // One bill's payment attempts, the branch behind `?bill=` that composes
    // Payments and reads the attempts through listHistory, was loaded and
    // listed the seeded attempt, so it was scanned above.
    const bills = results.filter((r) => r.id === "payments.bill-attempts" && r.href.includes("?bill="));
    expect(bills.map((r) => [r.href, r.status])).toEqual([
      [`/microgrids/${IDS.microgridIds.basic}/billing/${IDS.billingPeriodId}/payments?bill=${IDS.lineItemId}`, 200],
    ]);
    expect(bills[0].output).toContain(`MGM-${IDS.paymentAttemptId}`);

    // The tenant's home, read as the tenant through their own session, for each unit.
    const homes = results.filter((r) => r.id === "tenant.home");
    expect(homes.map((r) => [r.href, r.status])).toEqual(IDS.unitIds.map((unit) => [`/my?unit=${unit}`, 200]));
    for (const [i, r] of homes.entries()) expect(JSON.parse(r.output.split("\n")[0]), r.href).toMatchObject({ title: `Canary unit ${i}`, org: null });

    // The unit's use by month and by day, read as the tenant through the
    // usage source, which builds each microgrid's provider on the service
    // role. Only the synthetic microgrid's source answers; every other read
    // fails (nothing answers at the canary address, Keycloak's token address
    // is refused, the mixed microgrid is refused), and the view still loads
    // with the fixed "no data" copy.
    const synthetic = canaryMicrogrids(IDS).indexOf(IDS.syntheticMicrogridId);
    for (const [id, path] of [["tenant.usage-month", "/my/usage"], ["tenant.usage-day", "/my/usage/day"]] as const) {
      const usage = results.filter((r) => r.id === id);
      expect(usage.map((r) => [r.href, r.status])).toEqual(IDS.unitIds.map((unit) => [`${path}?unit=${unit}`, 200]));
      for (const [i, r] of usage.entries()) {
        const parsed = JSON.parse(r.output.split("\n")[0]);
        expect(parsed, r.href).toMatchObject({ view: id, org: null });
        expect([parsed.ext.data.synthetic, parsed.ext.data.problem?.kind ?? null], r.href).toEqual(
          i === synthetic ? [true, null] : [false, "unavailable"],
        );
      }
    }

    // The decrypted credentials reached an OpenEMS client: every request for
    // a bearer, Basic or AWS microgrid's edge (its id is in the JSON-RPC body,
    // as seeded by seedCanaries) carried that microgrid's own plaintext, as
    // src/lib/openems/auth.ts builds the header. A skipped decrypt, a wrong
    // value or a dropped header fails here, though the request is still sent.
    // If auth.ts changes how it signs, revisit.
    const plaintext = (path: keyof typeof IDS.microgridIds) =>
      canaries.find((c) => c.rowId === IDS.microgridIds[path] && c.field === OPENEMS_PATHS[path][0])!.plaintext;
    const sentFor = (path: keyof typeof IDS.microgridIds) => sent.filter((s) => s.body.includes(`"CANARY-EDGE-${IDS.microgridIds[path]}"`));
    const expectAuthorization = (path: keyof typeof IDS.microgridIds, expected: (s: (typeof sent)[number]) => string) => {
      const requests = sentFor(path);
      expect(requests.length, `${path}: requests to the canary backend`).toBeGreaterThan(0);
      for (const s of requests) expect(s.headers.Authorization, `${path}: Authorization`).toBe(expected(s));
    };
    expectAuthorization("bearer", () => `Bearer ${plaintext("bearer")}`);
    expectAuthorization("basic", () => `Basic ${Buffer.from(`canary:${plaintext("basic")}`).toString("base64")}`);
    // Signed again here with the plaintext and the request's own date; equal only if the product signed with the same secret.
    expectAuthorization("aws", (s) => {
      const url = new URL(s.url);
      const config = OPENEMS_PATHS.aws[1];
      const signed = aws4.sign(
        { host: url.host, path: url.pathname + url.search, method: "POST", headers: { "Content-Type": "application/json", "X-Amz-Date": s.headers["X-Amz-Date"] }, body: s.body, service: "lambda", region: config.ems_aws_region },
        { accessKeyId: config.ems_aws_access_key_id, secretAccessKey: plaintext("aws") },
      );
      return String(signed.headers?.Authorization);
    });
    expect(sentFor("keycloak"), "keycloak: no request to the canary backend").toEqual([]);
    // The tenant's path reached the decrypt too: each of those microgrids was
    // asked for its house meter's energy, with the header checked above.
    for (const path of ["bearer", "basic", "aws"] as const) {
      const usage = sentFor(path).filter(
        (s) => s.body.includes("queryHistoricTimeseriesEnergyPerPeriod") && s.body.includes(`${TENANT_METER_COMPONENT}/ActiveConsumptionEnergy`),
      );
      expect(usage.length, `${path}: a tenant usage read`).toBeGreaterThan(0);
    }

    // The Operations day: generated on the synthetic microgrid, and elsewhere
    // loaded in its problem state with fixed copy. A bearer, Basic or AWS
    // microgrid fails with OPENEMS_UNREACHABLE: its client contacted the
    // address and found nothing there (the requests above show with which
    // credential); Keycloak's http token address is refused first.
    // "Unavailable" copy alone would not show this, since any unexpected
    // failure reads the same, so the OpenEMS code is read from the line
    // siteSamplesError in src/lib/metering/openems-provider.ts logs; if that
    // line stops naming the code, revisit.
    const site = results.filter((r) => r.id === "metering.site-day");
    type Problem = (typeof SITE_DAY_PROBLEMS)[keyof typeof SITE_DAY_PROBLEMS];
    const problems: Record<string, [Problem, string | null]> = {
      [IDS.microgridIds.keycloak]: [SITE_DAY_PROBLEMS.noConnection, "OPENEMS_INVALID_BACKEND_URL"],
      [IDS.microgridIds.bearer]: [SITE_DAY_PROBLEMS.unavailable, "OPENEMS_UNREACHABLE"],
      [IDS.microgridIds.basic]: [SITE_DAY_PROBLEMS.unavailable, "OPENEMS_UNREACHABLE"],
      [IDS.microgridIds.aws]: [SITE_DAY_PROBLEMS.unavailable, "OPENEMS_UNREACHABLE"],
      [IDS.mixedMicrogridId]: [SITE_DAY_PROBLEMS.mixed, null],
    };
    expect(site.map((r) => r.href)).toEqual(MICROGRIDS.map((id) => `/microgrids/${id}/operations`));
    for (const [i, r] of site.entries()) {
      const [body, ...logged] = r.output.split("\n");
      const parsed = JSON.parse(body);
      const expected = problems[MICROGRIDS[i]];
      if (!expected) {
        expect([r.status, parsed], r.href).toMatchObject([200, { view: "metering.site-day", notice: { tone: "warning" }, ext: { data: { synthetic: true } } }]);
        continue;
      }
      const [problem, code] = expected;
      expect([r.status, parsed.ext?.data?.state, parsed.ext?.data?.message], r.href).toEqual([200, "problem", problem.message]);
      if (code) expect(logged.join("\n"), r.href).toMatch(new RegExp(`MGM site samples: OpenEMS failed\\n.*code: '${code}'`));
    }
  });

  it("no action in the real snapshot returns or logs a stored credential when prepared", async () => {
    const snapshot = (await getMgmRuntime()).mgmSurface.snapshot();
    const results = await prepareEveryAction(ctx(), snapshot, IDS, serve);
    expect(new Set(results.map((r) => r.id)).size).toBe(snapshot.actions.size);
    for (const r of results) assertNoCanary(r.output, canaries, `${r.id} (${r.href}, ${r.status})`);
    // The installation scope is a super admin's only: the manager is not
    // offered creating an organization, nor anything on the second super admin.
    const installation = results.filter((r) => r.id === "org.create-organization" || r.href.includes(IDS.installationUserId));
    expect(installation.length).toBe(6);
    for (const r of installation) expect(r.status, `${r.id} (${r.href})`).toBe(404);
  });

  it("no action in the real snapshot returns or logs a stored credential when a super admin prepares it", async () => {
    const snapshot = (await getMgmRuntime()).mgmSurface.snapshot();
    const results = await prepareEveryAction(superCtx(), snapshot, IDS, serve);
    expect(new Set(results.map((r) => r.id)).size).toBe(snapshot.actions.size);
    for (const r of results) assertNoCanary(r.output, canaries, `${r.id} as a super admin (${r.href}, ${r.status})`);
    // The prepares an org manager is refused at their first line get past it
    // here: changing the colleague's role and removing them are built in
    // full, and deleting the organization reads everything under it, which
    // keeps it, since the seeded period has a recorded payment.
    const answers = (id: string) => results.filter((r) => r.id === id).map((r) => [r.status, r.output.split("\n")[0]]);
    for (const id of ["org.change-role", "org.remove-user"]) expect(answers(id).map(([status]) => status), id).toContain(200);
    expect(answers("org.delete-organization")).toEqual([[409, expect.stringContaining("with recorded payments")]]);
    // The installation scope's steps are built in full for a super admin:
    // creating an organization, and each user action on the second super
    // admin, whom no organization holds. Ending one of their apps is
    // refused with 404, as they have connected none (#273).
    expect(answers("org.create-organization").map(([status]) => status)).toEqual([200]);
    const onOtherSuper = results.filter((r) => r.href.includes(IDS.installationUserId));
    expect(onOtherSuper.map((r) => [r.id, r.status]).sort()).toEqual([
      ["org.change-role", 200],
      ["org.end-user-app", 404],
      ["org.remove-user", 200],
      ["org.resend-invite", 200],
      ["org.update-profile", 200],
    ]);
  });

  it("no watcher or search in the real snapshot returns or logs a stored credential", async () => {
    const snapshot = (await getMgmRuntime()).mgmSurface.snapshot();
    const results = await collectEverySignalAndSearch(ctx(), snapshot, IDS, serve);
    expect(results.map((r) => r.id)).toEqual([
      "signals",
      ...(["@", "#"] as const).filter((p) => snapshot.search.some((s) => s.prefix === p)).map((p) => `search ${p}`),
    ]);
    for (const r of results) assertNoCanary(r.output, canaries, `${r.id} (${r.href}, ${r.status})`);
  });

  describe("self-test: the scan catches a watcher or search that leaks a decrypted credential", () => {
    const basic = "microgrids.ems_basic_auth_password_encrypted";
    // A core plugin, so the gate passes and the watcher or search runs.
    const plugin = "organization-directory" as const;
    // A page the watcher's own plugin owns, as the host requires of a signal's href.
    const signal = (title: string) => ({ id: "s1", kind: "info", severity: "info", title, href: "/organizations", at: "2026-11-09T07:00:00Z" });
    const hit = (label: string) => ({ kind: "microgrid", id: IDS.microgridIds.basic, label, href: `/microgrids/${IDS.microgridIds.basic}` });
    const watching = (load: () => Promise<unknown>): SurfaceSnapshot => ({
      ...surface([]),
      signals: [{ plugin, id: "acme.canary", load } as unknown as SurfaceSnapshot["signals"][number]],
    });
    const searching = (find: () => Promise<unknown>): SurfaceSnapshot => ({
      ...surface([]),
      search: [{ plugin, prefix: "#", entity: "microgrid", find } as unknown as SurfaceSnapshot["search"][number]],
    });

    it("passes a clean watcher and search", async () => {
      const results = await collectEverySignalAndSearch(ctx(), { ...watching(async () => [signal("Readings")]), search: searching(async () => [hit("Kiwumu")]).search }, IDS, serve);
      expect(results.map((r) => [r.id, r.status])).toEqual([["signals", 200], ["search #", 200]]);
      expect(results[0].output).toContain('"checked":["acme.canary"]');
      expect(results[1].output).toContain("Kiwumu");
      scanAll(results)();
    });

    const leaks: [string, (secret: string) => SurfaceSnapshot][] = [
      ["a signal's title", (s) => watching(async () => [signal(s)])],
      ["console.error in a watcher", (s) => watching(async () => (console.error(`openems said ${s}`), []))],
      ["a hit's label, as base64", (s) => searching(async () => [hit(Buffer.from(s).toString("base64"))])],
      ["console.warn in a search", (s) => searching(async () => (console.warn(`openems said ${s}`), []))],
    ];
    it.each(leaks)("%s", async (_name, leak) => {
      const secret = await decrypted(canary(basic));
      const results = await collectEverySignalAndSearch(ctx(), leak(secret), IDS, serve);
      expect(scanAll(results)).toThrow(basic);
    });

    // The served snapshot drops them, as one whose gate refuses or whose copy the route never reaches would.
    it("refuses a watcher that did not run", async () => {
      const dropping = (s: SurfaceSnapshot | null) => serve(s && { ...s, signals: [] });
      await expect(collectEverySignalAndSearch(ctx(), watching(async () => []), IDS, dropping)).rejects.toThrow("watcher acme.canary did not run");
    });

    it("refuses a search that did not run", async () => {
      const dropping = (s: SurfaceSnapshot | null) => serve(s && { ...s, search: [] });
      await expect(collectEverySignalAndSearch(ctx(), searching(async () => []), IDS, dropping)).rejects.toThrow("search organization-directory # did not run");
    });
  });

  describe("self-test: the scan catches a prepare or available() that leaks a decrypted credential", () => {
    // A core plugin, so the gate passes and the action's own functions run.
    const action = (over: Record<string, unknown>) => ({
      plugin: "organization-directory" as const,
      def: {
        id: "acme.canary",
        title: "Canary",
        target: "microgrid",
        input: z.object({ note: z.string().optional() }),
        inputVersion: 1,
        path: "/api/microgrids/[id]",
        method: "PATCH",
        bind: { path: { id: "microgrid" } },
        risk: "write",
        confirm: "confirm",
        humanOnly: false,
        repeat: "safe",
        ...over,
      } as unknown as ActionDef,
    });
    const actions = (a: ReturnType<typeof action>): SurfaceSnapshot => ({ ...surface([]), actions: new Map([[a.def.id, a]]) });
    const ceremony = (statement: string) => ({ ok: true, model: { type: "ceremony", statement, facts: [], warnings: [], acknowledgements: [] } });
    const basic = "microgrids.ems_basic_auth_password_encrypted";
    const scanPrepared = (results: { output: string }[]) => () => results.forEach((r) => assertNoCanary(r.output, canaries, "self-test"));

    it("passes a clean prepare at every seeded microgrid", async () => {
      const results = await prepareEveryAction(ctx(), actions(action({ prepare: async () => ceremony("Change it") })), IDS, serve);
      expect(results.map((r) => r.status)).toEqual(MICROGRIDS.map(() => 200));
      scanPrepared(results)();
    });

    const leaks: [string, (secret: string) => Record<string, unknown>][] = [
      ["a ceremony statement", (s) => ({ prepare: async () => ceremony(s) })],
      ["a refusal message from prepare", (s) => ({ prepare: async () => ({ ok: false, status: 409, message: `sent ${Buffer.from(s).toString("base64")}` }) })],
      ["available()'s reason", (s) => ({ available: async (_r: unknown, ids: string[]) => Object.fromEntries(ids.map((i) => [i, `hex ${Buffer.from(s).toString("hex")}`])) })],
      ["console.error in prepare", (s) => ({ prepare: async () => (console.error(`openems said ${s}`), ceremony("Change it")) })],
      [
        "available()'s reason, for an action that binds a body field and has no prepare",
        (s) => ({
          bind: { path: { id: "microgrid" }, body: { microgrid_id: "microgrid" } },
          input: z.object({ microgrid_id: z.uuid(), note: z.string().optional() }),
          available: async (_r: unknown, ids: string[]) => Object.fromEntries(ids.map((i) => [i, `sent ${s}`])),
        }),
      ],
    ];
    it.each(leaks)("%s", async (_name, leak) => {
      const secret = await decrypted(canary(basic));
      const results = await prepareEveryAction(ctx(), actions(action(leak(secret))), IDS, serve);
      expect(scanPrepared(results)).toThrow(basic);
    });

    it("refuses an action whose available() did not run", async () => {
      const fixture = actions(action({ path: "/api/microgrids/[id]/unreleased", available: async () => ({}) }));
      await expect(prepareEveryAction(ctx(), fixture, IDS, serve)).rejects.toThrow("available() did not run");
    });

    it("refuses an action whose prepare did not run", async () => {
      const fixture = actions(action({ prepare: async () => ceremony("x"), available: async (_r: unknown, ids: string[]) => Object.fromEntries(ids.map((i) => [i, "No"])) }));
      await expect(prepareEveryAction(ctx(), fixture, IDS, serve)).rejects.toThrow("prepare did not run");
    });
  });

  describe("self-test: the scan catches a loader that leaks a decrypted credential", () => {
    it("passes a clean view at every seeded microgrid", async () => {
      const results = await dispatchEveryView(ctx(), atMicrogrid(() => ok("Battery")), IDS, serve);
      expect(results.map((r) => [r.href, r.status])).toEqual(MICROGRIDS.map((id) => [`/microgrids/${id}`, 200]));
      scanAll(results)();
    });

    it.each(COLUMNS)("%s, stored and decrypted, is caught in a label", async (column) => {
      const secret = await decrypted(canary(column));
      expect(secret).toBe(canary(column).plaintext);
      const results = await dispatchEveryView(ctx(), atMicrogrid(() => ok(secret)), IDS, serve);
      expect(scanAll(results)).toThrow(column);
    });

    const basic = "microgrids.ems_basic_auth_password_encrypted";
    const header = (s: string) => `Basic ${Buffer.from(`canary:${s}`).toString("base64")}`;
    const leaks: [string, (secret: string) => unknown][] = [
      ["hex in a refusal message", (s) => refuse(`backend said ${Buffer.from(s).toString("hex")}`)],
      ["a Basic header in a label", (s) => ok(header(s))],
      ["a Basic header in a refusal message", (s) => refuse(`sent ${header(s)}`)],
      // view.ts keeps 300 characters of a refusal message: here, 20 of the 32 random ones.
      ["a refusal message cut off inside the secret", (s) => refuse(`${"x".repeat(280 - s.lastIndexOf("-") - 1)}${s}`)],
      ["the stored ciphertext in a label", () => ok(canary(basic).ciphertext)],
      ["console.error", (s) => (console.error(`openems said ${s}`), ok("Battery"))],
      ["console.warn", (s) => (console.warn(`openems said ${s}`), ok("Battery"))],
    ];
    it.each(leaks)("%s", async (_name, leak) => {
      const secret = await decrypted(canary(basic));
      const results = await dispatchEveryView(ctx(), atMicrogrid(() => leak(secret)), IDS, serve);
      expect(scanAll(results)).toThrow(basic);
    });

    it("dispatches every view, with ?org= on a view with no segments", async () => {
      const secret = await decrypted(canary(basic));
      const fixture = surface([
        view("acme.clean", "/microgrids/[id]", { id: "microgrid" }, () => ok("Battery")),
        view("acme.leak", "/microgrids", {}, () => ok(secret)),
      ]);
      const results = await dispatchEveryView(ctx(), fixture, IDS, serve);
      expect(new Set(results.map((r) => r.id)).size).toBe(fixture.views.length);
      expect(results.at(-1)).toMatchObject({ id: "acme.leak", href: `/microgrids?org=${IDS.orgId}`, status: 200 });
      expect(scanAll(results)).toThrow(basic);
    });

    // A plugin's own kind, which the canary never seeds, so this holds whatever core kinds it comes to seed.
    it("refuses a view whose path names a kind with no seeded row", async () => {
      const fixture = surface([view("acme.widgets", "/widgets/[id]", { id: "acme.widget" }, () => ok("Battery"))]);
      await expect(dispatchEveryView(ctx(), fixture, IDS, serve)).rejects.toThrow('no canary row for entity kind "acme.widget"');
    });

    it("refuses a view whose loader did not run", async () => {
      const fixture = surface([view("acme.unreleased", "/canary-unreleased", {}, () => ok("Battery"))]);
      await expect(dispatchEveryView(ctx(), fixture, IDS, serve)).rejects.toThrow("loader did not run");
    });

    // A tenant view at /my whose loader is the self-test's own.
    const tenantView = (load: () => unknown): SurfaceSnapshot => ({
      ...surface([]),
      views: [{ plugin: "tenant-app", def: { ...view("acme.mine", "/my", {}, load).def, scope: "tenant" } as unknown as ViewDef }],
    });

    it("dispatches a tenant view as the tenant, once for each seeded unit, and catches its leak", async () => {
      const secret = await decrypted(canary(basic));
      const results = await dispatchEveryView(ctx(), tenantView(() => ok(secret)), IDS, serve, tenantCtx());
      expect(results.map((r) => [r.href, r.status])).toEqual(IDS.unitIds.map((unit) => [`/my?unit=${unit}`, 200]));
      expect(scanAll(results)).toThrow(basic);
    });

    it("refuses a tenant view without a tenant's context", async () => {
      await expect(dispatchEveryView(ctx(), tenantView(() => ok("Battery")), IDS, serve)).rejects.toThrow("pass a tenant's context");
    });
  });
});
