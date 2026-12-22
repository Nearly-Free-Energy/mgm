/**
 * GET /api/gui/view serves the site checks plugin's two views (#525): a
 * microgrid's runs (`checks.runs`) and one run, line by line (`checks.run`),
 * which is what `mgm view` reads. The host resolves the microgrid through the
 * person's own client and the run through the `organizationOf` the plugin
 * contributes (check_runs' staff policy), and the loaders read under the
 * tables' staff read policies.
 *
 * It holds that the organization's manager reads the runs with their counts
 * by status and one run's lines with readings, limits, photo counts and the
 * comment only in the ext; that another organization's manager and a tenant
 * get a plain 404 for both; that a run under another microgrid's path is a
 * 404; and that while Site checks is off the runs stay readable, as on the
 * pages (ADR-013), under the gate's notice with the actions disabled. Neither
 * view is marked for an assistant, so an agent client of the manager gets
 * a 404 for both while the assistant is on (and the assistant gate's 409
 * while it is off).
 *
 * Requires a running local Supabase (same harness as rls.test.ts).
 */
import { NextRequest } from "next/server";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  assertEnvironmentReady,
  cleanupTestData,
  clientAs,
  createTestUser,
  mintAgentJwt,
  runAsDatabaseOwner,
  serviceClient,
  shouldSkip,
  TEST_AGENT_CLIENT_ID,
  type TestUser,
} from "@/lib/supabase/__tests__/rls.helpers";
import { recordCaller } from "@/lib/runtime/caller";

let caller: TestUser | null = null;
/** An agent client's, when the request is an assistant's: built on the person's agent token (mgm_agent). */
let agentClient: ReturnType<typeof clientAs> | null = null;
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => {
    if (agentClient) return agentClient;
    if (!caller) throw new Error("[site-checks.db] no caller");
    return caller.client;
  },
}));

import { SITE_CHECKS_PLUGIN_NAME, SITE_CHECKS_PLUGIN_VERSION } from "@/lib/plugins/bundled";
import { SITE_CHECKS_DISABLED_MESSAGE } from "@/lib/site-checks/refusals";
import { GET } from "../route";

const id = (group: number, n: number) => `e5270000-0000-4000-81${String(group).padStart(2, "0")}-${String(n).padStart(12, "0")}`;
const ORG = id(0, 1);
const OTHER_ORG = id(0, 2);
const COMMUNITY = id(1, 1);
const OTHER_COMMUNITY = id(1, 2);
const MG = id(2, 1);
const MG_SECOND = id(2, 2);
const OTHER_MG = id(2, 3);
const TENANT = id(5, 1);
const PHOTOS = [id(9, 1), id(9, 2)];
const EMAIL = "gui-checks-manager@test.local";
const OTHER_EMAIL = "gui-checks-other@test.local";
const TENANT_EMAIL = "gui-checks-tenant@test.local";

const CHECKLIST = {
  name: "Site preparation",
  version: "1",
  lines: [
    { ref: "1.01", section: "Inverter", title: "Supply voltage", what: "Measure at the board.", look_for: "In range.", reading: { unit: "V", min: 220, max: 240 } },
    { ref: "1.02", section: "Inverter", title: "Mounted on a fire-safe wall", what: "Look.", look_for: "No timber behind it." },
    { ref: "1.03", section: "Labels", title: "Isolator labels", what: "Look.", look_for: "Fitted." },
  ],
};

let manager: TestUser;
let other: TestUser;
let tenantUser: TestUser;
let runId: string;
let secondRun: string;
let results: Record<string, string>;

type Value = { t: string; text: string; v?: unknown };
type Model = {
  type: string;
  view: string;
  org: string;
  title: string;
  subtitle?: string;
  notice?: { tone: string; text: string };
  entity?: { kind: string; id: string };
  actions: { action: string; enabled: boolean; reason?: string; params: Record<string, string> }[];
  body: { rows: { id: string; href?: string; cells: Record<string, Value>; actions: { action: string; enabled: boolean }[] }[] };
  ext?: { schema: string; data: { lines: { ref: string; result: string; comment: string | null }[] } };
};

const view = (href: string) => GET(new NextRequest(`http://localhost/api/gui/view?href=${encodeURIComponent(href)}`));
const as = async (user: TestUser, href: string) => {
  caller = user;
  return view(href);
};
/** The same request as an agent client of `user`, the way createClient builds one from a client's token. */
const asAgent = async (user: TestUser, href: string) => {
  caller = user;
  agentClient = clientAs(await mintAgentJwt(user.userId));
  recordCaller(agentClient, { kind: "agent", clientId: TEST_AGENT_CLIENT_ID });
  try {
    // An assistant names the organization it reads in (`org`).
    return await GET(new NextRequest(`http://localhost/api/gui/view?href=${encodeURIComponent(href)}&org=${ORG}`));
  } finally {
    agentClient = null;
  }
};
const runsHref = (mg = MG) => `/microgrids/${mg}/checks`;
const runHref = (run = runId, mg = MG) => `/microgrids/${mg}/checks/${run}`;

async function setSiteChecks(enabled: boolean) {
  const svc = await serviceClient();
  const { error } = await svc
    .from("mgm_plugins")
    .upsert({ org_id: ORG, plugin_name: SITE_CHECKS_PLUGIN_NAME, version: SITE_CHECKS_PLUGIN_VERSION, enabled }, { onConflict: "org_id,plugin_name" });
  if (error) throw new Error(`[site-checks.db] mgm_plugins: ${error.message}`);
}

async function cleanup() {
  const svc = await serviceClient();
  await svc.from("mgm_plugins").delete().in("org_id", [ORG, OTHER_ORG]);
  await cleanupTestData({ orgIds: [ORG, OTHER_ORG], userEmails: [EMAIL, OTHER_EMAIL, TENANT_EMAIL] });
}

beforeAll(async () => {
  if (shouldSkip()) return;
  await assertEnvironmentReady();
  await cleanup();
  const svc = await serviceClient();
  const insert = async (table: string, rows: Record<string, unknown> | Record<string, unknown>[]) => {
    const { error } = await svc.from(table).insert(rows as never);
    if (error) throw new Error(`[site-checks.db] ${table}: ${error.message}`);
  };
  await insert("organizations", [
    { id: ORG, name: "GUI Site Checks Org" },
    { id: OTHER_ORG, name: "GUI Site Checks Other Org" },
  ]);
  await insert("communities", [
    { id: COMMUNITY, org_id: ORG, name: "Community" },
    { id: OTHER_COMMUNITY, org_id: OTHER_ORG, name: "Other community" },
  ]);
  await insert("microgrids", [
    { id: MG, community_id: COMMUNITY, name: "Checked site", currency: "UGX", timezone: "Africa/Kampala" },
    { id: MG_SECOND, community_id: COMMUNITY, name: "Second site", currency: "UGX", timezone: "Africa/Kampala" },
    { id: OTHER_MG, community_id: OTHER_COMMUNITY, name: "Other organization's site", currency: "UGX", timezone: "Africa/Kampala" },
  ]);
  await insert("tenants", { id: TENANT, microgrid_id: MG, display_name: "Unit T", primary_phone: "+000000000001" });
  await setSiteChecks(true);
  manager = await createTestUser({ email: EMAIL, role: "org_manager", scopeId: ORG });
  other = await createTestUser({ email: OTHER_EMAIL, role: "org_manager", scopeId: OTHER_ORG });
  tenantUser = await createTestUser({ email: TENANT_EMAIL, role: "tenant", scopeId: TENANT });

  // Written the way a person writes them: through the plugin's functions, with their own client.
  const imported = await manager.client.rpc("fn_site_checks_import", { _org_id: ORG, _checklist: CHECKLIST });
  if (imported.error) throw new Error(`[site-checks.db] import: ${imported.error.message}`);
  const version = imported.data as string;
  const started = await manager.client.rpc("fn_site_checks_start_run", { _microgrid_id: MG, _version_id: version, _title: "Before commissioning" });
  if (started.error) throw new Error(`[site-checks.db] start: ${started.error.message}`);
  runId = started.data as string;
  const second = await manager.client.rpc("fn_site_checks_start_run", { _microgrid_id: MG_SECOND, _version_id: version, _title: null });
  if (second.error) throw new Error(`[site-checks.db] start second: ${second.error.message}`);
  secondRun = second.data as string;

  const { data: rows, error } = await manager.client.from("check_results").select("id, check_lines!inner(ref)").eq("run_id", runId);
  if (error || !rows) throw new Error(`[site-checks.db] results: ${error?.message}`);
  results = Object.fromEntries((rows as unknown as { id: string; check_lines: { ref: string } }[]).map((r) => [r.check_lines.ref, r.id]));
  const record = async (ref: string, status: string, reading: number | null, comment: string | null) => {
    const out = await manager.client.rpc("fn_site_checks_record", { _result_id: results[ref], _status: status, _reading: reading, _comment: comment });
    if (out.error) throw new Error(`[site-checks.db] record ${ref}: ${out.error.message}`);
  };
  await record("1.01", "meets", 231.5, null);
  await record("1.02", "fails", null, "Mounted on timber.");
  // Two photo rows on the failing line, as the add-photo function records them.
  const photos = runAsDatabaseOwner(
    `INSERT INTO public.check_photos (id, result_id, org_id, storage_path, content_type, bytes) VALUES ${PHOTOS.map(
      (p) => `('${p}', '${results["1.02"]}', '${ORG}', '${ORG}/${runId}/${results["1.02"]}/${p}.jpg', 'image/jpeg', 11)`,
    ).join(", ")};`,
  );
  if (!photos.ok) throw new Error(`[site-checks.db] photos: ${photos.output}`);
}, 120_000);

afterAll(async () => {
  if (shouldSkip()) return;
  caller = null;
  await cleanup();
}, 120_000);

const desc = describe.skipIf(shouldSkip());

desc("the runs view through the host", () => {
  it("lists the microgrid's runs only, each with its counts by status, a link to the run and Start a run", async () => {
    const res = await as(manager, runsHref());
    expect(res.status).toBe(200);
    const model = (await res.json()) as Model;
    expect(model).toMatchObject({ type: "view", view: "checks.runs", org: ORG, entity: { kind: "microgrid", id: MG } });
    expect(model.notice).toBeUndefined();
    expect(model.body.rows.map((r) => r.id)).toEqual([runId]);
    const [row] = model.body.rows;
    expect(row.href).toBe(runHref());
    const count = (key: string) => row.cells[key].v;
    expect([count("meets"), count("fails"), count("clarify"), count("not_applicable"), count("monitoring"), count("open")]).toEqual([1, 1, 0, 0, 0, 1]);
    expect(row.cells.run.text).toBe("Before commissioning");
    expect(row.cells.checklist.text).toBe("Site preparation");
    expect(row.cells.status.text).toBe("In progress");
    expect(model.actions).toEqual([expect.objectContaining({ action: "checks.start-run", enabled: true, params: { id: MG } })]);
    // The other microgrid's run is on its own list, named by its checklist.
    const second = (await (await as(manager, runsHref(MG_SECOND))).json()) as Model;
    expect(second.body.rows.map((r) => [r.id, r.cells.run.text])).toEqual([[secondRun, "Site preparation"]]);
  });

  it("is a 404 for another organization's manager and a tenant", async () => {
    expect((await as(other, runsHref())).status).toBe(404);
    expect((await as(tenantUser, runsHref())).status).toBe(404);
  });

  it("stays readable while Site checks is off, under the gate's notice with Start a run disabled", async () => {
    await setSiteChecks(false);
    try {
      const res = await as(manager, runsHref());
      expect(res.status).toBe(200);
      const model = (await res.json()) as Model;
      expect(model.notice?.text).toBe(SITE_CHECKS_DISABLED_MESSAGE);
      expect(model.body.rows.map((r) => r.id)).toEqual([runId]);
      expect(model.actions.every((a) => !a.enabled)).toBe(true);
    } finally {
      await setSiteChecks(true);
    }
  });
});

desc("the run view through the host", () => {
  it("serves the run's lines in order with status, reading, limits and photo count, Submit and Record, and the comment only in the ext", async () => {
    const res = await as(manager, runHref());
    expect(res.status).toBe(200);
    const model = (await res.json()) as Model;
    expect(model).toMatchObject({ view: "checks.run", org: ORG, entity: { kind: "checks.run", id: runId }, title: "Before commissioning" });
    expect(model.subtitle).toContain("1 meets · 1 fails · 0 clarify · 0 not applicable · 0 monitoring · 1 open");
    expect(model.body.rows.map((r) => r.cells.ref.text)).toEqual(["1.01", "1.02", "1.03"]);
    const [first, second, third] = model.body.rows;
    expect(first.cells.reading).toMatchObject({ t: "number", v: 231.5 });
    expect(first.cells.limits.text).toBe("220–240 V");
    expect(first.cells.status.text).toBe("Meets");
    expect(second.cells.status.text).toBe("Fails");
    expect(second.cells.photos.v).toBe(2);
    expect(third.cells.status.text).toBe("Open");
    expect(third.cells.recorded.t).toBe("empty");
    // No cell holds the comment; the ext does, by the line's ref.
    expect(JSON.stringify(model.body)).not.toContain("Mounted on timber");
    expect(model.ext).toEqual({
      schema: "checks.run@1",
      data: {
        lines: [
          { ref: "1.01", result: results["1.01"], comment: null },
          { ref: "1.02", result: results["1.02"], comment: "Mounted on timber." },
          { ref: "1.03", result: results["1.03"], comment: null },
        ],
      },
    });
    // No storage path or photo link anywhere in it.
    expect(JSON.stringify(model)).not.toContain(".jpg");
    expect(model.actions).toEqual([expect.objectContaining({ action: "checks.submit-run", enabled: true, params: { runId } })]);
    expect(first.actions).toEqual([expect.objectContaining({ action: "checks.record-result", enabled: true })]);
  });

  it.each([
    ["another organization's manager", "other", () => runHref()],
    ["a tenant", "tenant", () => runHref()],
    ["a run under another microgrid's path", "manager", () => runHref(runId, MG_SECOND)],
    ["an id no run has", "manager", () => runHref(id(7, 99))],
    ["an id that is not a uuid", "manager", () => runHref("not-a-uuid")],
    ["another organization's microgrid in the path", "manager", () => runHref(runId, OTHER_MG)],
  ] as const)("is a plain 404 for %s", async (_name, who, href) => {
    const user = { manager, other, tenant: tenantUser }[who];
    expect((await as(user, href())).status).toBe(404);
  });

  it("stays readable while Site checks is off, with Submit and Record disabled", async () => {
    await setSiteChecks(false);
    try {
      const model = (await (await as(manager, runHref())).json()) as Model;
      expect(model.notice?.text).toBe(SITE_CHECKS_DISABLED_MESSAGE);
      expect(model.body.rows).toHaveLength(3);
      expect([...model.actions, ...model.body.rows.flatMap((r) => r.actions)].every((a) => !a.enabled)).toBe(true);
    } finally {
      await setSiteChecks(true);
    }
  });
});

desc("an agent client", () => {
  // Neither view is marked agent: "read" (ASSISTANT_READING "refused"), so
  // dispatchView answers an agent client NOT_FOUND before any read once the
  // assistant's gate lets it through; with the assistant off, that gate
  // refuses first (agentView).
  it.each([false, true])("is never served either view: a 404 with the assistant on, the assistant gate's 409 with it off (on: %s)", async (on) => {
    const svc = await serviceClient();
    const { error } = await svc
      .from("mgm_plugins")
      .upsert({ org_id: ORG, plugin_name: "assistant", version: "1", enabled: on }, { onConflict: "org_id,plugin_name" });
    if (error) throw new Error(`[site-checks.db] mgm_plugins assistant: ${error.message}`);
    for (const href of [runsHref(), runHref()]) {
      const res = await asAgent(manager, href);
      const text = await res.text();
      expect(res.status, `${href} ${text}`).toBe(on ? 404 : 409);
      expect(text).not.toContain("Before commissioning");
      expect(text).not.toContain("Mounted on timber");
    }
  });
});
