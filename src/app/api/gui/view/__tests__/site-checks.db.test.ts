/**
 * GET /api/gui/view serves the site checks plugin's two views (#525): a
 * microgrid's runs (`checks.runs`) and one run, line by line (`checks.run`),
 * which is what `mgm view` reads. The host resolves the microgrid through the
 * person's own client and the run through the `organizationOf` the plugin
 * contributes (check_runs' staff policy), and the loaders read under the
 * tables' staff read policies.
 *
 * It holds that the organization's manager reads the runs with their counts
 * by status and one run's lines with readings, limits, photo counts, and the
 * run's title, the comment and each line's revision only in the exts, the
 * revision also as Record a line's prefill; that another organization's
 * manager and a tenant get a plain 404 for both; that a run under another microgrid's path is a
 * 404; and that while Site checks is off the runs stay readable, as on the
 * pages (ADR-013), under the gate's notice with the actions disabled.
 *
 * Both views are marked for an assistant (src/lib/gui/assistant-reads.ts,
 * 20261221120000). An agent client of the manager, its token minted as
 * mgm_agent and recorded as an agent client as createClient records one,
 * reads both through the assistant read interface with statuses, readings,
 * limits, counts and the checklist's text, and no run title, comment, revision, photo
 * path or person; is refused while the assistant or Site checks is off;
 * and gets a 404 in another organization. Under the role, the database
 * refuses the title, the comment, the revision, the people, the storage path and the
 * result history outright. The operator's own assistant (in-process, as `authenticated`)
 * gets the title, the comment and the revision withheld by the entries.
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
import { BROWSER, recordCaller } from "@/lib/runtime/caller";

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

import { getCurrentUserAccess } from "@/lib/auth/access";
import { createFmt } from "@/lib/gui/fmt";
import { hostContext } from "@/lib/gui/host/server/access";
import { readForAssistant } from "@/lib/gui/host/server/assistant-read";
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
  body: { rows: { id: string; href?: string; cells: Record<string, Value>; actions: { action: string; enabled: boolean; prefill?: unknown }[] }[] };
  ext?: { schema: string; data: { title?: string | null; runs?: { run: string; title: string | null }[]; lines: { ref: string; result: string; revision: number | null; comment: string | null }[] } };
};

const view = (href: string) => GET(new NextRequest(`http://localhost/api/gui/view?href=${encodeURIComponent(href)}`));
const as = async (user: TestUser, href: string) => {
  caller = user;
  return view(href);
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

async function setAssistant(org: string, enabled: boolean) {
  const svc = await serviceClient();
  const { error } = await svc
    .from("mgm_plugins")
    .upsert({ org_id: org, plugin_name: "assistant", version: "1", enabled }, { onConflict: "org_id,plugin_name" });
  if (error) throw new Error(`[site-checks.db] mgm_plugins assistant: ${error.message}`);
}

/** The agent token of `user`, recorded as an agent client, as createClient builds one from a client's token. */
async function agentOf(user: TestUser) {
  const client = clientAs(await mintAgentJwt(user.userId));
  recordCaller(client, { kind: "agent", clientId: TEST_AGENT_CLIENT_ID });
  return client;
}

/** The same request as an agent client of `user`, reading in `org`, as an assistant names it. */
const asAgent = async (user: TestUser, href: string, org = ORG) => {
  caller = user;
  agentClient = await agentOf(user);
  try {
    return await GET(new NextRequest(`http://localhost/api/gui/view?href=${encodeURIComponent(href)}&org=${org}`));
  } finally {
    agentClient = null;
  }
};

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
    // Named by its checklist and version; the title only in the ext.
    expect(row.cells.run.text).toBe("Site preparation, version 1");
    expect(row.cells.checklist.text).toBe("Site preparation");
    expect(row.cells.status.text).toBe("In progress");
    expect(model.ext).toEqual({ schema: "checks.runs@1", data: { runs: [{ run: runId, title: "Before commissioning" }] } });
    expect(model.actions).toEqual([expect.objectContaining({ action: "checks.start-run", enabled: true, params: { id: MG } })]);
    // The other microgrid's run is on its own list.
    const second = (await (await as(manager, runsHref(MG_SECOND))).json()) as Model;
    expect(second.body.rows.map((r) => r.id)).toEqual([secondRun]);
    expect(second.ext?.data).toEqual({ runs: [{ run: secondRun, title: null }] });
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
    expect(model).toMatchObject({ view: "checks.run", org: ORG, entity: { kind: "checks.run", id: runId }, title: "Site preparation, version 1" });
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
    // No cell holds the run's title or the comment; the ext does.
    expect(JSON.stringify({ ...model, ext: undefined })).not.toContain("Mounted on timber");
    expect(JSON.stringify({ ...model, ext: undefined })).not.toContain("Before commissioning");
    expect(model.ext).toEqual({
      schema: "checks.run@2",
      data: {
        title: "Before commissioning",
        lines: [
          { ref: "1.01", result: results["1.01"], revision: 1, comment: null },
          { ref: "1.02", result: results["1.02"], revision: 1, comment: "Mounted on timber." },
          { ref: "1.03", result: results["1.03"], revision: 0, comment: null },
        ],
      },
    });
    // No storage path or photo link anywhere in it.
    expect(JSON.stringify(model)).not.toContain(".jpg");
    expect(model.actions).toEqual([expect.objectContaining({ action: "checks.submit-run", enabled: true, params: { runId } })]);
    expect(first.actions).toEqual([expect.objectContaining({ action: "checks.record-result", enabled: true, prefill: { revision: 1 } })]);
    expect(third.actions).toEqual([expect.objectContaining({ action: "checks.record-result", enabled: true, prefill: { revision: 0 } })]);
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

type AssistantAnswer = {
  type: string;
  view: string;
  org: string;
  ext: string | null;
  withheld: { what: string; path: string }[];
  model: Model;
};

desc("an assistant reading the views (agent: \"read\", 20261221120000)", () => {
  beforeAll(async () => {
    if (shouldSkip()) return;
    await setAssistant(ORG, true);
    await setAssistant(OTHER_ORG, true);
  });

  /** What no answer to an assistant may hold: the run's title, the comment, a photo's path or id, or who did anything. */
  const expectNothingPrivate = (answer: unknown) => {
    const text = JSON.stringify(answer);
    for (const absent of ["Before commissioning", "Mounted on timber", ".jpg", ...PHOTOS, manager.userId, EMAIL]) {
      expect(text, absent).not.toContain(absent);
    }
  };

  it("serves an agent client the runs with their counts, and no action, person or photo", async () => {
    const res = await asAgent(manager, runsHref());
    const body = (await res.json()) as AssistantAnswer;
    expect(res.status, JSON.stringify(body)).toBe(200);
    expect(body).toMatchObject({ type: "assistant-view", view: "checks.runs", org: ORG });
    expect(body.model.body.rows.map((r) => r.id)).toEqual([runId]);
    const [row] = body.model.body.rows;
    const count = (key: string) => row.cells[key].v;
    expect([count("meets"), count("fails"), count("clarify"), count("not_applicable"), count("monitoring"), count("open")]).toEqual([1, 1, 0, 0, 0, 1]);
    expect(row.cells.run.text).toBe("Site preparation, version 1");
    expect(body.model.ext?.data.runs).toEqual([{ run: runId, title: null }]);
    expect(body.withheld.map((w) => w.path)).toContainEqual(expect.stringContaining("runs.title"));
    expect(body.model.actions).toEqual([]);
    expectNothingPrivate(body);
  });

  it("serves an agent client the run's lines with readings, limits and photo counts, the title, comment and revision withheld", async () => {
    const res = await asAgent(manager, runHref());
    const body = (await res.json()) as AssistantAnswer;
    expect(res.status, JSON.stringify(body)).toBe(200);
    expect(body).toMatchObject({ type: "assistant-view", view: "checks.run", org: ORG });
    const [first, second] = body.model.body.rows;
    expect(body.model.body.rows.map((r) => r.cells.ref.text)).toEqual(["1.01", "1.02", "1.03"]);
    expect(first.cells.reading).toMatchObject({ t: "number", v: 231.5 });
    expect(first.cells.limits.text).toBe("220–240 V");
    expect(second.cells.status.text).toBe("Fails");
    expect(second.cells.photos.v).toBe(2);
    expect([...body.model.actions, ...body.model.body.rows.flatMap((r) => r.actions)]).toEqual([]);
    expect(body.ext).toBe("checks.run@2");
    expect(body.model.ext?.data.lines.map((l) => [l.ref, l.revision, l.comment])).toEqual([
      ["1.01", null, null],
      ["1.02", null, null],
      ["1.03", null, null],
    ]);
    expect(body.model.ext?.data.title).toBeNull();
    expect(body.withheld.map((w) => w.path)).toContainEqual(expect.stringContaining("lines.comment"));
    expect(body.withheld.map((w) => w.path)).toContainEqual(expect.stringContaining("lines.revision"));
    expect(body.withheld.map((w) => w.path)).toContainEqual(expect.stringMatching(/ext\.data\.title$/));
    expectNothingPrivate(body);
  });

  it("withholds the run's title, the comment and the revisions from the operator's own assistant too, which reads as the person", async () => {
    const client = manager.client;
    const host = hostContext(await getCurrentUserAccess(client), new Headers({ "accept-language": "en-GB" }), {
      newClient: async () => client,
      makeFmt: (locale) => createFmt({ locale }),
      caller: BROWSER,
    });
    if (!host.ok) throw new Error(`[site-checks.db] context refused: ${host.code}`);
    const out = await readForAssistant(host.ctx, { type: "view", href: runHref(), org: ORG });
    expect(out.ok, JSON.stringify(out)).toBe(true);
    expectNothingPrivate(out);
    expect(JSON.stringify(out)).toContain("lines.comment");
    // This read selects the revisions (it runs as the person), so the entry alone withholds them.
    const { model } = (out as unknown as { value: AssistantAnswer }).value;
    expect(model.ext?.data.lines.map((l) => l.revision)).toEqual([null, null, null]);
    expect(JSON.stringify(model)).not.toContain("prefill");
  });

  // The assistant's gate is asked first (agentView), so both views get its
  // answer. With Site checks off, the runs view gets the plugin gate's
  // answer before its loader runs (dispatchView); the run view is a 404
  // before that, because the host resolves the run's organization through
  // check_runs, which the role reads only while both plugins are on.
  it.each([
    ["the assistant", (on: boolean) => setAssistant(ORG, on), [409, "assistant_disabled"], [409, "assistant_disabled"]],
    ["Site checks", (on: boolean) => setSiteChecks(on), [409, "site_checks_disabled"], [404, "gui_not_found"]],
  ] as const)("refuses an agent client both views while %s is off", async (_name, set, runs, run) => {
    await set(false);
    try {
      for (const [href, [status, code]] of [
        [runsHref(), runs],
        [runHref(), run],
      ] as const) {
        const res = await asAgent(manager, href);
        const body = await res.json();
        expect(res.status, href).toBe(status);
        expect(body, href).toMatchObject({ ok: false, code });
        expectNothingPrivate(body);
      }
    } finally {
      await set(true);
    }
  });

  it("is a 404 for another organization's agent client, in its own organization or in this one", async () => {
    for (const org of [OTHER_ORG, ORG]) {
      for (const href of [runsHref(), runHref()]) {
        const res = await asAgent(other, href, org);
        expect([403, 404], `${org} ${href}`).toContain(res.status);
        expectNothingPrivate(await res.json());
      }
    }
  });

  it("gives an agent token no run title, comment, person, photo path or result history, and nothing while either plugin is off", async () => {
    const agent = await agentOf(manager);
    for (const [table, columns] of [
      ["check_results", "comment"],
      ["check_results", "recorded_by"],
      ["check_results", "revision"],
      ["check_results", "*"],
      ["check_runs", "title"],
      ["check_runs", "started_by"],
      ["check_runs", "submitted_by"],
      ["check_photos", "storage_path"],
      ["check_photos", "added_by"],
      ["check_list_versions", "imported_by"],
      ["check_lists", "created_by"],
      ["check_result_changes", "id"],
    ] as const) {
      const { error } = await agent.from(table).select(columns).limit(1);
      expect(error?.code, `${table} ${columns}`).toBe("42501");
    }
    const runs = async () => (await agent.from("check_runs").select("id").eq("org_id", ORG)).data ?? [];
    expect(await runs()).toHaveLength(2);
    for (const set of [(on: boolean) => setAssistant(ORG, on), (on: boolean) => setSiteChecks(on)]) {
      await set(false);
      try {
        expect(await runs()).toEqual([]);
        expect((await agent.from("check_results").select("id").eq("org_id", ORG)).data ?? []).toEqual([]);
        expect((await agent.from("check_photos").select("id").eq("org_id", ORG)).data ?? []).toEqual([]);
        expect((await agent.rpc("fn_site_checks_run_counts", { _microgrid_id: MG })).data ?? []).toEqual([]);
      } finally {
        await set(true);
      }
    }
    // Another organization's agent token reads none of them.
    const stranger = await agentOf(other);
    expect((await stranger.from("check_runs").select("id").eq("org_id", ORG)).data ?? []).toEqual([]);
  });
});
