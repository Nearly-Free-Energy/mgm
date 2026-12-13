/**
 * The investigation view as an assistant reads it, against a database (#133
 * A3-5, ADR-007 decision 9): real stored investigations made through the
 * operations capability and the start route (a real `captureSiteDay` over the
 * synthetic provider, MGM_METERING_FIXTURES on), read through
 * `readForAssistant` with each person's own client.
 *
 *   - the answer holds the stored records' rows with their evidence ids and
 *     device ids, no action, one link, and no staff user id, device name,
 *     tenant name or phone number, whatever the rows hold;
 *   - the evidence ids a model sees are what a result's citations need: a
 *     result built from the answer's ext alone is accepted by
 *     `fn_operation_result`, the investigator's own citations all read in
 *     it, and a citation to an id or a pointer the answer does not show is
 *     refused by the database;
 *   - who reads nothing: another organization's manager and a tenant-only
 *     person, through the interface and through the tables as `authenticated`,
 *     and an agent client, which the entry does not serve;
 *   - the person's own page of a completed investigation, through
 *     `dispatchView`: its result, no action, and Started and Ended in the
 *     window's zone, matching the stored `created_at` and `ended_at`.
 *
 * Requires a running local Supabase (same harness as rls.test.ts);
 * `SKIP_RLS_TESTS=1` skips it.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

const session = vi.hoisted(() => ({ caller: null as { client: unknown } | null }));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => {
    if (!session.caller) throw new Error("[investigation-assistant.db] no caller");
    return session.caller.client;
  },
}));

import { NextRequest } from "next/server";
import { getCurrentUserAccess } from "@/lib/auth/access";
import { createFmt } from "@/lib/gui/fmt";
import { hostContext } from "@/lib/gui/host/server/access";
import { readForAssistant } from "@/lib/gui/host/server/assistant-read";
import { dispatchView } from "@/lib/gui/host/server/view";
import { CASE_DEVICES } from "@/lib/metering/fixture/case-ids";
import { OPERATIONS_PLUGIN_NAME, OPERATIONS_PLUGIN_VERSION } from "@/lib/plugins/bundled";
import { BROWSER, type Caller } from "@/lib/runtime/caller";
import { resetMgmRuntimeForTests } from "@/lib/runtime/root";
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
import { POST as startRoute } from "@/app/api/microgrids/[id]/investigations/route";
import { composeOperations } from "../../compose";
import { investigate } from "../../investigator";
import { RESULT_CITATION_RE, siteDayResultSchema, type SiteDayResult } from "../../site-day-result";
import { InvestigationExt, type InvestigationExtData } from "../investigation-ext";
import { readCitation } from "../investigation-rows";
import { UNREADABLE_RECORD, UNREADABLE_RESULT } from "../investigation-model";

const ORG_A = "0c5c0000-0000-4000-8000-00000000000a";
const ORG_B = "0c5c0000-0000-4000-8000-00000000000b";
const COMMUNITY_A = "0c5c0000-0000-4000-8001-00000000000a";
const COMMUNITY_B = "0c5c0000-0000-4000-8001-00000000000b";
const MG = "0c5c0000-0000-4000-8002-000000000001";
const MG_B = "0c5c0000-0000-4000-8002-000000000003";
const TENANT = "0c5c0000-0000-4000-8005-000000000001";
const KAMPALA = "Africa/Kampala";
const DATE = "2026-10-14";
const AGENT: Caller = { kind: "agent", clientId: "0c5c0000-0000-4000-8fff-0000000000c1" };

/** Text that must not reach an answer: a device's name, a tenant's name and phone, the microgrid's address. */
const DEVICE_NAME = "CANARY-DEVICE-5c11";
const TENANT_NAME = "CANARY-TENANT-5c11";
const PHONE = "+256700005c11";
const COUNTRY = "CANARY-COUNTRY-5c11";

const STAMP = Date.now();
const EMAIL = {
  managerA: `inv-assist-mgr-a-${STAMP}@test.local`,
  managerB: `inv-assist-mgr-b-${STAMP}@test.local`,
  tenant: `inv-assist-tenant-${STAMP}@test.local`,
};
const EMAILS = Object.values(EMAIL);

let managerA: TestUser;
let managerB: TestUser;
let tenantUser: TestUser;

const device = (microgridIndex: number, dd: string) => `0c5c0000-0000-4000-8004-00000${microgridIndex}${dd.padStart(6, "0")}`;
const tenantMeters = CASE_DEVICES.filter((d) => d.tenantLinked).map((d) => device(1, d.dd));

beforeAll(async () => {
  if (shouldSkip()) return;
  await assertEnvironmentReady();
  // The same environment start.db.test.ts sets up, for the same reasons.
  vi.stubEnv("MGM_METERING_FIXTURES", "1");
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", await mintServiceRoleJwt());
  vi.stubEnv("MGM_PUBLIC_SUPABASE_URL", LOCAL_SUPABASE_URL);
  vi.stubEnv("SUPABASE_INTERNAL_URL", "");
  for (const name of ["MGM_OPENEMS_MICROGRID_ID", "MGM_OPENEMS_URL", "MGM_OPENEMS_USERNAME", "MGM_OPENEMS_PASSWORD"]) {
    vi.stubEnv(name, "");
  }
  vi.stubEnv("OPENEMS_KEYCLOAK_TOKEN_URLS", "");
  await cleanupTestData({ orgIds: [ORG_A, ORG_B], userEmails: EMAILS });

  const svc = await serviceClient();
  const insert = async (table: string, rows: Record<string, unknown> | Record<string, unknown>[]) => {
    const { error } = await svc.from(table).insert(rows as never);
    if (error) throw new Error(`[investigation-assistant.db] ${table}: ${error.message}`);
  };
  await insert("organizations", [
    { id: ORG_A, name: "Inv Assist Org A" },
    { id: ORG_B, name: "Inv Assist Org B" },
  ]);
  await insert("communities", [
    { id: COMMUNITY_A, org_id: ORG_A, name: "Community A" },
    { id: COMMUNITY_B, org_id: ORG_B, name: "Community B" },
  ]);
  const sites: [number, string, string, string][] = [
    [1, MG, COMMUNITY_A, "Synthetic site"],
    [3, MG_B, COMMUNITY_B, "Other organization's site"],
  ];
  for (const [index, id, community, name] of sites) {
    await insert("microgrids", { id, community_id: community, name, currency: "UGX", timezone: KAMPALA, address_country: COUNTRY });
    const edge = `0c5c0000-0000-4000-8003-00000000000${index}`;
    await insert("edges", { id: edge, microgrid_id: id, name: `Edge ${index}`, openems_edge_id: `SYNTHETIC-EDGE-ASSIST-${index}` });
    for (const d of CASE_DEVICES) {
      await insert("devices", {
        id: device(index, d.dd),
        edge_id: edge,
        name: `${DEVICE_NAME}-${d.dd}`,
        device_type: d.type,
        openems_component_id: d.componentId,
      });
    }
  }
  const units: Record<string, unknown>[] = [];
  const links: Record<string, unknown>[] = [];
  for (const dd of ["11", "12", "13"]) {
    const unit = `0c5c0000-0000-4000-8005-0000000001${dd}`;
    units.push({ id: unit, microgrid_id: MG, display_name: `${TENANT_NAME}-${dd}`, primary_phone: PHONE });
    links.push({ tenant_id: unit, device_id: device(1, dd), role: "primary_consumption_meter", effective_from: "2026-01-01", effective_to: null });
  }
  await insert("tenants", [{ id: TENANT, microgrid_id: MG, display_name: `${TENANT_NAME}-T`, primary_phone: PHONE }, ...units]);
  await insert("tenant_devices", links);
  await setPlugin(ORG_A, true);
  await setPlugin(ORG_B, true);

  managerA = await createTestUser({ email: EMAIL.managerA, role: "org_manager", scopeId: ORG_A });
  managerB = await createTestUser({ email: EMAIL.managerB, role: "org_manager", scopeId: ORG_B });
  tenantUser = await createTestUser({ email: EMAIL.tenant, role: "tenant", scopeId: TENANT });
}, 120_000);

afterAll(async () => {
  if (shouldSkip()) return;
  session.caller = null;
  vi.unstubAllEnvs();
  await resetMgmRuntimeForTests();
  await cleanupTestData({ orgIds: [ORG_A, ORG_B], userEmails: EMAILS });
}, 120_000);

afterEach(async () => {
  if (shouldSkip()) return;
  session.caller = null;
  await setPlugin(ORG_A, true);
  // Written as the owner: it is test cleanup, not a path; no API role can delete either table's rows.
  const cleared = runAsDatabaseOwner(`DELETE FROM public.operations WHERE org_id IN ('${ORG_A}', '${ORG_B}')`);
  if (!cleared.ok) throw new Error(`[investigation-assistant.db] cleanup failed: ${cleared.output}`);
});

// ── Helpers ─────────────────────────────────────────────────────────────

async function setPlugin(orgId: string, enabled: boolean): Promise<void> {
  const svc = await serviceClient();
  const { error } = await svc
    .from("mgm_plugins")
    .upsert({ org_id: orgId, plugin_name: OPERATIONS_PLUGIN_NAME, version: OPERATIONS_PLUGIN_VERSION, enabled }, { onConflict: "org_id,plugin_name" });
  if (error) throw new Error(`[investigation-assistant.db] mgm_plugins: ${error.message}`);
}

function ownerRows<T>(sql: string): T[] {
  const result = runAsDatabaseOwner(sql);
  if (!result.ok) throw new Error(`[investigation-assistant.db] owner query failed: ${result.output}`);
  return JSON.parse(result.stdout) as T[];
}

const evidenceIds = (operationId: string) =>
  ownerRows<{ id: string }>(`SELECT id FROM public.operation_evidence WHERE operation_id = '${operationId}' ORDER BY captured_at`).map((r) => r.id);

/** A running investigation holding one real stored read, made through the capability as a person does. */
async function runningWithRead(): Promise<string> {
  const composed = await composeOperations({ supabase: managerA.client, organizationId: ORG_A });
  if (!composed.ok) throw new Error(`compose: ${composed.code}`);
  try {
    const created = await composed.data.operations.createInvestigation({ microgrid_id: MG, date: DATE });
    if (!created.ok) throw new Error(`create: ${created.code}`);
    const captured = await composed.data.operations.captureEvidence(created.data.id);
    if (!captured.ok || captured.data.disposition !== "stored") throw new Error("capture did not store a record");
    return created.data.id;
  } finally {
    await composed.data.dispose();
  }
}

/** A completed investigation, through the start route: capture, the investigator's result, completed. */
async function completed(): Promise<string> {
  session.caller = managerA;
  const response = await (startRoute as unknown as (r: NextRequest, c: { params: Promise<Record<string, string>> }) => Promise<Response>)(
    new NextRequest(`http://localhost/api/microgrids/${MG}/investigations`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ date: DATE }),
    }),
    { params: Promise.resolve({ id: MG }) }
  );
  const json = (await response.json()) as { investigation_id?: string; status?: string };
  if (response.status !== 201 || json.status !== "completed") throw new Error(`start: ${response.status} ${JSON.stringify(json)}`);
  return json.investigation_id!;
}

const hrefOf = (operationId: string, microgridId = MG) => `/microgrids/${microgridId}/investigations/${operationId}`;

async function context(user: TestUser, caller: Caller = BROWSER) {
  session.caller = user;
  const client = user.client;
  const made = hostContext(await getCurrentUserAccess(client), new Headers({ "accept-language": "en-GB" }), {
    newClient: async () => client,
    makeFmt: (locale) => createFmt({ locale }),
    caller,
  });
  if (!made.ok) throw new Error(`[investigation-assistant.db] context refused: ${made.code}`);
  return made.ctx;
}

async function read(user: TestUser, href: string, org: string, caller: Caller = BROWSER) {
  return readForAssistant(await context(user, caller), { type: "view", href, org });
}

async function readOk(user: TestUser, operationId: string) {
  const out = await read(user, hrefOf(operationId), ORG_A);
  if (!out.ok) throw new Error(`refused: ${out.status} ${out.code}`);
  return out.value;
}

const extOf = (value: Awaited<ReturnType<typeof readOk>>): InvestigationExtData => InvestigationExt.parse(value.model.ext?.data);

/** Every citation a result makes. */
const citationsOf = (r: SiteDayResult) => [
  ...r.findings.flatMap((f) => f.cites),
  ...r.hypotheses.flatMap((h) => [...h.supports, ...h.against]),
  ...r.unavailable.flatMap((u) => u.cites),
];

/**
 * What a citation may name, read from the answer's ext alone: each stored
 * record's evidence id with each row's pointer (a meter row by its device
 * id, in both forms and whole), the way ../investigation-ext.ts says a
 * citation is read. Nothing here comes from the snapshot or the database.
 */
function citable(ext: InvestigationExtData): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>();
  for (const record of ext.records) {
    if (record.state !== "stored") continue;
    const pointers = new Set<string>(["/items/meter_readings", "/items/meter_outcomes"]);
    for (const row of record.rows) {
      if ("ptr" in row) pointers.add(row.ptr);
      if (row.row === "meter") {
        pointers.add(`/items/meter_readings/${row.device}`);
        pointers.add(`/items/meter_outcomes/${row.device}`);
      }
    }
    out.set(record.evidence, pointers);
  }
  return out;
}

/** A citation's first part, the item or meter it names: up to the item's key, a series' name or a meter's device. */
function base(pointer: string): string {
  const tokens = pointer.split("/").slice(1);
  const depth = tokens[1] === "series" || tokens[1] === "meter_readings" || tokens[1] === "meter_outcomes" ? 3 : 2;
  return `/${tokens.slice(0, depth).join("/")}`;
}

const rpcResult = (user: TestUser, operationId: string, result: unknown) =>
  user.client.rpc("fn_operation_result", { _operation_id: operationId, _result: result as never });

const desc = describe.skipIf(shouldSkip());

// ── What is served ──────────────────────────────────────────────────────

desc("a stored investigation, read for the assistant", () => {
  it("serves the record's rows under its evidence id, the tenant meters by device id, one link and no action", async () => {
    const id = await runningWithRead();
    const [evidence] = evidenceIds(id);
    const value = await readOk(managerA, id);
    // The assistant's run (A3-10) is a section under the page that is not on the read list: the interface names it as
    // withheld and never loads it, so nothing of it is in the answer.
    expect(value).toMatchObject({
      view: "operations.investigation",
      org: ORG_A,
      cost: "db",
      ext: "operations.investigation@1",
      attached: [],
      withheld: [expect.objectContaining({ what: "view", view: "operations.investigation-run", title: "Assistant run" })],
    });
    expect(value.model.actions).toEqual([]);
    expect(value.model.links.map((l) => l.id)).toEqual(["operations.investigations-list"]);

    // The person's own page offers Continue and Cancel for a running investigation; the assistant is offered neither.
    const page = await dispatchView(await context(managerA), hrefOf(id));
    expect(page.ok && page.value.actions.map((a) => a.action).sort()).toEqual(["operations.cancel-investigation", "operations.continue-investigation"]);

    const ext = extOf(value);
    expect(ext.records).toHaveLength(1);
    const [record] = ext.records;
    expect(record).toMatchObject({ state: "stored", evidence, outcome: "read", omitted: 0 });
    if (record.state !== "stored") throw new Error("not stored");
    const meters = record.rows.flatMap((row) => (row.row === "meter" ? [row.device] : []));
    expect(meters.length).toBeGreaterThan(0);
    for (const meter of meters) expect(tenantMeters).toContain(meter);
    // The sources are by id and type, never by name.
    const sources = record.rows.filter((row) => row.row === "source");
    expect(sources.length).toBeGreaterThan(0);
  }, 120_000);

  it("holds no staff user id, device name, tenant name, phone number or address, whatever the rows hold", async () => {
    const id = await completed();
    const rows = ownerRows<{ created_by: string | null; ended_by: string | null }>(`SELECT created_by, ended_by FROM public.operations WHERE id = '${id}'`);
    expect(rows[0]).toEqual({ created_by: managerA.userId, ended_by: managerA.userId });
    const captured = ownerRows<{ captured_by: string | null }>(`SELECT captured_by FROM public.operation_evidence WHERE operation_id = '${id}'`);
    expect(captured).toEqual([{ captured_by: managerA.userId }]);

    const value = await readOk(managerA, id);
    const json = JSON.stringify(value);
    expect(json).not.toContain(managerA.userId);
    expect(json).not.toContain(EMAIL.managerA);
    expect(json).not.toContain(DEVICE_NAME);
    expect(json).not.toContain(TENANT_NAME);
    expect(json).not.toContain(PHONE);
    expect(json).not.toContain(COUNTRY);
    // The device ids are there: a citation of a meter ends in one.
    for (const meter of tenantMeters) expect(json).toContain(meter);
    // And no tenant's id, which no path of the view carries.
    expect(json).not.toContain(TENANT);
    expect(value.model.actions).toEqual([]);
  }, 120_000);

  it("serves a completed investigation's result, and every citation in it reads in the answer's own ext", async () => {
    const id = await completed();
    const value = await readOk(managerA, id);
    const ext = extOf(value);
    const [{ result }] = ownerRows<{ result: unknown }>(`SELECT result FROM public.operations WHERE id = '${id}'`);
    const parsed = siteDayResultSchema.parse(result);
    const records = new Map(ext.records.map((r) => [r.evidence, r] as const));
    const cites = citationsOf(parsed);
    expect(cites.length).toBeGreaterThan(0);
    for (const cite of cites) {
      const [evidence, pointer] = cite.split("#");
      const record = records.get(evidence);
      expect(record, `a record for ${cite}`).toBeDefined();
      expect(readCitation(record!, pointer), cite).not.toBeUndefined();
    }
    expect(value.model.actions).toEqual([]);
  }, 120_000);

  it("still serves a stored investigation while the plugin is off, under the gate's notice", async () => {
    const id = await completed();
    await setPlugin(ORG_A, false);
    const value = await readOk(managerA, id);
    expect(value.model.notice?.text).toBeTruthy();
    expect(extOf(value).records).toHaveLength(1);
  }, 120_000);

  it("gives a record that does not parse as the fixed line with its id, and nothing of its content", async () => {
    const id = await runningWithRead();
    // A stored snapshot that is not site-day-evidence/1 (written as the owner: no API role writes the table).
    const changed = runAsDatabaseOwner(
      `DO $$ BEGIN
         ALTER TABLE public.operation_evidence DISABLE TRIGGER USER;
         UPDATE public.operation_evidence SET content = '{"schema": "site-day-evidence/1", "items": {"x": "CANARY-GARBAGE-5c11"}}'::jsonb WHERE operation_id = '${id}';
         ALTER TABLE public.operation_evidence ENABLE TRIGGER USER;
       END $$`
    );
    expect(changed.ok, changed.ok ? "" : changed.output).toBe(true);
    const value = await readOk(managerA, id);
    const [evidence] = evidenceIds(id);
    expect(extOf(value).records).toEqual([{ state: "unreadable", evidence }]);
    const json = JSON.stringify(value);
    expect(json).toContain(UNREADABLE_RECORD);
    expect(json).not.toContain("CANARY-GARBAGE-5c11");
  }, 120_000);
});

// ── The person's own page ──────────────────────────────────────────────

desc("a completed investigation's page through the host", () => {
  it("serves its result, no action, and when it started and ended in the window's zone", async () => {
    const id = await completed();
    const page = await dispatchView(await context(managerA), hrefOf(id));
    if (!page.ok || page.value.kind !== "record") throw new Error(`not a record page: ${JSON.stringify(page)}`);
    expect(page.value).toMatchObject({ view: "operations.investigation", org: ORG_A, entity: { id } });
    expect(page.value.notice).toBeUndefined();
    // A completed investigation is not continued or cancelled.
    expect(page.value.actions).toEqual([]);
    const fields = page.value.body.sections.flatMap((s) => s.fields);
    const byKey = (key: string) => fields.find((f) => f.key === key);
    expect(byKey("status")?.value.text).toBe("Completed");
    // The stored result is shown, not the line for a result that does not parse or for none.
    expect(byKey("result_outcome")).toBeDefined();
    expect(byKey("result_note")?.value.text).not.toBe(UNREADABLE_RESULT);
    expect(byKey("result_note")?.value.text).not.toBe("None: the investigation ended without a result.");

    // context() asks for en-GB; the microgrid's zone is the window's.
    const fmt = createFmt({ locale: "en-GB" });
    // to_json writes ISO 8601 with an offset, which Date.parse reads.
    const [row] = ownerRows<{ created_at: string; ended_at: string }>(
      `SELECT to_json(created_at) #>> '{}' AS created_at, to_json(ended_at) #>> '{}' AS ended_at FROM public.operations WHERE id = '${id}'`
    );
    for (const [key, label, stored] of [
      ["started", "Started", row.created_at],
      ["ended", "Ended", row.ended_at],
    ] as const) {
      const shown = byKey(key);
      expect(shown?.label, key).toBe(label);
      const value = shown?.value;
      if (value?.t !== "datetime") throw new Error(`${key} is not a datetime: ${JSON.stringify(value)}`);
      expect(value.tz, key).toBe(KAMPALA);
      expect(Date.parse(value.v), key).toBe(Date.parse(stored));
      expect(value.text, key).toBe(fmt.datetime(value.v, KAMPALA).text);
    }
  }, 120_000);
});

// ── The evidence ids a model sees are what a result's citations need ────

desc("a result written from the answer alone", () => {
  it("is accepted by fn_operation_result when every citation is built from the answer's evidence id and rows", async () => {
    const id = await runningWithRead();
    const ext = extOf(await readOk(managerA, id));
    const [record] = ext.records;
    if (record.state !== "stored") throw new Error("not stored");
    // A finding of the summary row and a hypothesis-free answer: the only things it uses are what the answer showed.
    const summary = record.rows.find((row) => row.row === "summary");
    expect(summary).toBeDefined();
    const cite = `${record.evidence}#${summary!.row === "summary" ? summary!.ptr : ""}`;
    expect(RESULT_CITATION_RE.test(cite)).toBe(true);
    const result: SiteDayResult = {
      schema: "site-day-result/1",
      outcome: "answered",
      escalateTo: null,
      findings: [{ cat: "dark_low_battery", cites: [cite] }],
      hypotheses: [],
      unavailable: [],
    };
    const accepted = await rpcResult(managerA, id, result);
    expect(accepted.error, accepted.error?.message).toBeNull();
    const [row] = ownerRows<{ status: string; result: unknown }>(`SELECT status, result FROM public.operations WHERE id = '${id}'`);
    expect(row).toMatchObject({ status: "completed", result });
  }, 120_000);

  it("is accepted for the investigator's own result with each citation rebuilt from the answer's rows, and every one reads there", async () => {
    const id = await runningWithRead();
    const ext = extOf(await readOk(managerA, id));
    const citeable = citable(ext);

    // The investigator over the stored snapshot says what to cite; each of its citations must be nameable from the answer.
    const composed = await composeOperations({ supabase: managerA.client, organizationId: ORG_A });
    if (!composed.ok) throw new Error(`compose: ${composed.code}`);
    let result: SiteDayResult;
    try {
      const detail = await composed.data.operations.getInvestigation(id);
      if (!detail.ok) throw new Error(`get: ${detail.code}`);
      result = investigate(detail.data.evidence.map((e) => ({ id: e.id, snapshot: e.snapshot! })));
    } finally {
      await composed.data.dispose();
    }

    const rebuilt = JSON.parse(JSON.stringify(result)) as SiteDayResult;
    const rebuild = (cite: string): string => {
      const [evidence, pointer] = cite.split("#");
      const record = ext.records.find((r) => r.evidence === evidence);
      expect(record, `a record for ${cite}`).toBeDefined();
      // The item or meter the citation names is one the answer shows, and what it reads there exists.
      expect(citeable.get(evidence)?.has(base(pointer)), `${cite}: ${base(pointer)} is not in the answer`).toBe(true);
      expect(readCitation(record!, pointer), cite).not.toBeUndefined();
      return `${record!.evidence}#${base(pointer)}${pointer.slice(base(pointer).length)}`;
    };
    for (const f of rebuilt.findings) f.cites = f.cites.map(rebuild);
    for (const h of rebuilt.hypotheses) {
      h.supports = h.supports.map(rebuild);
      h.against = h.against.map(rebuild);
    }
    for (const u of rebuilt.unavailable) u.cites = u.cites.map(rebuild);
    expect(citationsOf(rebuilt).length).toBeGreaterThan(0);

    const accepted = await rpcResult(managerA, id, rebuilt);
    expect(accepted.error, accepted.error?.message).toBeNull();
  }, 120_000);

  it("is refused by fn_operation_result for an evidence id or a pointer the answer does not show", async () => {
    const id = await runningWithRead();
    const ext = extOf(await readOk(managerA, id));
    const [record] = ext.records;
    if (record.state !== "stored") throw new Error("not stored");
    const result = (cite: string): SiteDayResult => ({
      schema: "site-day-result/1",
      outcome: "answered",
      escalateTo: null,
      findings: [{ cat: "dark_low_battery", cites: [cite] }],
      hypotheses: [],
      unavailable: [],
    });
    // A record of no operation, and a pointer that names no item: neither is in the answer, both are refused.
    expect(citable(ext).get("00000000-0000-4000-8000-00000000e101")).toBeUndefined();
    const stranger = await rpcResult(managerA, id, result("00000000-0000-4000-8000-00000000e101#/items/summary"));
    expect(stranger.error?.message).toContain("result_citation_invalid");
    expect(citable(ext).get(record.evidence)?.has("/items/nope")).toBe(false);
    const nameless = await rpcResult(managerA, id, result(`${record.evidence}#/items/nope`));
    expect(nameless.error?.message).toContain("result_citation_invalid");
    const [row] = ownerRows<{ status: string }>(`SELECT status FROM public.operations WHERE id = '${id}'`);
    expect(row.status).toBe("running");
  }, 120_000);
});

// ── Who reads nothing ───────────────────────────────────────────────────

desc("who reads nothing", () => {
  it("refuses another organization's manager, whichever organization they name, and shows them no row", async () => {
    const id = await completed();
    for (const org of [ORG_A, ORG_B]) {
      const out = await read(managerB, hrefOf(id), org);
      expect(out, org).toMatchObject({ ok: false, status: 404, code: "gui_not_found" });
    }
    // As `authenticated`, through the tables: the policies show them neither the operation nor its evidence.
    const operations = await managerB.client.from("operations").select("id").eq("id", id);
    expect(operations.error).toBeNull();
    expect(operations.data).toEqual([]);
    const evidence = await managerB.client.from("operation_evidence").select("id").eq("operation_id", id);
    expect(evidence.error).toBeNull();
    expect(evidence.data).toEqual([]);
  }, 120_000);

  it("refuses a person with only tenant rows, and shows them no row", async () => {
    const id = await completed();
    for (const org of [ORG_A, ORG_B]) {
      const out = await read(tenantUser, hrefOf(id), org);
      expect(out, org).toMatchObject({ ok: false, status: 404, code: "gui_not_found" });
    }
    const operations = await tenantUser.client.from("operations").select("id").eq("id", id);
    expect(operations.error).toBeNull();
    expect(operations.data).toEqual([]);
    const evidence = await tenantUser.client.from("operation_evidence").select("id").eq("operation_id", id);
    expect(evidence.error).toBeNull();
    expect(evidence.data).toEqual([]);
  }, 120_000);

  it("does not reach an investigation through another organization's microgrid path", async () => {
    const id = await completed();
    const out = await read(managerA, hrefOf(id, MG_B), ORG_A);
    expect(out).toMatchObject({ ok: false, status: 404 });
  }, 120_000);

  it("refuses an agent client as a page that does not exist: the entry does not serve one", async () => {
    const id = await completed();
    const out = await read(managerA, hrefOf(id), ORG_A, AGENT);
    expect(out).toMatchObject({ ok: false, status: 404, code: "gui_not_found" });
    // The answer a path that names no view gets.
    const nothing = await read(managerA, `/microgrids/${MG}/nothing-here`, ORG_A, AGENT);
    expect(out).toEqual(nothing);
  }, 120_000);
});
