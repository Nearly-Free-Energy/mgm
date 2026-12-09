/**
 * GET /api/gui/view serves the workers view (`org.workers`, /workers, #462)
 * through the host against the local database, and POST /api/gui/prepare
 * prepares pausing a duty from it: a super admin sees every worker, a duty
 * running with Pause and a paused one with Resume, each prefilled with its
 * job, as the installation's view (no organization); an org manager is
 * refused the view (403) and the action (404); a person whose rows are all
 * tenant rows gets the answer a missing page gets.
 *
 * The duties are written under test jobs (WORKER_JOBS' real jobs,
 * notifying-deliver and monitoring-evaluate, have workers their migrations
 * create, which this suite leaves alone) in one owner
 * block that re-issues fn_worker_job_spec and puts
 * the migration's definition back before it commits, as
 * worker_tables.test.ts does: nothing here rewrites a worker row, so the
 * rows stay valid, and the view reads no failure limit for them
 * (fn_worker_status answers NULL), which the model's tests cover.
 *
 * Requires a running local Supabase (same harness as rls.test.ts).
 */
import { NextRequest } from "next/server";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  assertEnvironmentReady,
  cleanupTestData,
  createTestUser,
  runAsDatabaseOwner,
  serviceClient,
  shouldSkip,
  type TestUser,
} from "@/lib/supabase/__tests__/rls.helpers";

let caller: TestUser | null = null;
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => {
    if (!caller) throw new Error("[workers.db] no caller");
    return caller.client;
  },
}));

import { GET } from "../route";
import { POST as PREPARE } from "../../prepare/route";

const ORG = "e6e70000-0000-4000-8000-000000000001";
const COMMUNITY = "e6e70000-0000-4000-8001-000000000001";
const MICROGRID = "e6e70000-0000-4000-8002-000000000001";
const TENANT = "e6e70000-0000-4000-8004-000000000001";
const RUNNING = "e6e70000-0000-4000-9000-000000000001";
const PAUSED = "e6e70000-0000-4000-9000-000000000002";
const STAMP = Date.now();
const RUNNING_JOB = `test-wview-${STAMP}-running`;
const PAUSED_JOB = `test-wview-${STAMP}-paused`;
const EMAILS = {
  superAdmin: `gui-workers-super-${STAMP}@test.local`,
  manager: `gui-workers-manager-${STAMP}@test.local`,
  tenant: `gui-workers-tenant-${STAMP}@test.local`,
};

let superAdmin: TestUser;
let manager: TestUser;
let tenantUser: TestUser;

type Row = { id: string; cells: Record<string, { text: string; v?: unknown }>; actions: Record<string, unknown>[] };
type Model = { view: string; org: string | null; kind: string; body: { rows: Row[] } };

function owner(sql: string): void {
  const result = runAsDatabaseOwner(sql);
  if (!result.ok) throw new Error(`[workers.db] owner statement failed: ${result.output}`);
}

const view = (href: string) =>
  GET(new NextRequest(`http://localhost/api/gui/view?href=${encodeURIComponent(href)}`, { headers: { "accept-language": "en-GB" } }));

const prepare = (body: unknown) =>
  PREPARE(
    new NextRequest("http://localhost/api/gui/prepare", {
      method: "POST",
      headers: { "content-type": "application/json", "accept-language": "en-GB", origin: "http://localhost" },
      body: JSON.stringify(body),
    }),
  );

async function cleanup() {
  owner(`DELETE FROM public.mgm_workers WHERE job LIKE 'test-wview-%'`);
  await cleanupTestData({ orgIds: [ORG], userEmails: Object.values(EMAILS) });
}

describe.skipIf(shouldSkip())("the workers view through the GUI host (#462)", () => {
  beforeAll(async () => {
    await assertEnvironmentReady();
    await cleanup();
    const svc = await serviceClient();
    for (const [table, row] of [
      ["organizations", { id: ORG, name: "GUI Workers Org" }],
      ["communities", { id: COMMUNITY, org_id: ORG, name: "GUI Workers Community" }],
      ["microgrids", { id: MICROGRID, community_id: COMMUNITY, name: "GUI Workers MG", currency: "UGX", timezone: "Africa/Kampala" }],
      ["tenants", { id: TENANT, microgrid_id: MICROGRID, display_name: "GUI Workers Tenant", primary_phone: "+256700000463" }],
    ] as const) {
      const { error } = await svc.from(table).insert(row);
      if (error) throw new Error(`[workers.db] ${table}: ${error.message}`);
    }
    superAdmin = await createTestUser({ email: EMAILS.superAdmin, role: "super_admin" });
    manager = await createTestUser({ email: EMAILS.manager, role: "org_manager", scopeId: ORG });
    tenantUser = await createTestUser({ email: EMAILS.tenant, role: "tenant", scopeId: TENANT });
    owner(
      [
        "DO $fixture$",
        "DECLARE v_orig text := pg_get_functiondef('public.fn_worker_job_spec(text)'::regprocedure);",
        "BEGIN",
        `EXECUTE $ddl$CREATE OR REPLACE FUNCTION public.fn_worker_job_spec(
           _job TEXT, OUT plugin TEXT, OUT scope TEXT, OUT kind TEXT, OUT failure_limit INTEGER, OUT while_off TEXT)
         LANGUAGE plpgsql IMMUTABLE SECURITY INVOKER SET search_path = public, pg_temp
         AS $spec$ BEGIN IF _job LIKE 'test-wview-${STAMP}-%' THEN
           plugin := 'operations'; scope := 'installation'; kind := 'database'; failure_limit := 3; while_off := 'run';
         END IF; END; $spec$$ddl$;`,
        `INSERT INTO public.mgm_workers (id, job, scope_type, org_id, label, paused_at, paused_until) VALUES
           ('${RUNNING}', '${RUNNING_JOB}', 'installation', NULL, 'Running duty', NULL, NULL),
           ('${PAUSED}', '${PAUSED_JOB}', 'installation', NULL, 'Paused duty', now(), now() + interval '2 hours');`,
        `INSERT INTO public.mgm_worker_runs (worker_id, started_at, ended_at, outcome)
           VALUES ('${RUNNING}', now() - interval '1 minute', now(), 'succeeded');`,
        "EXECUTE v_orig;",
        "END",
        "$fixture$",
      ].join("\n"),
    );
  }, 180_000);

  afterAll(async () => {
    caller = null;
    await cleanup();
  }, 60_000);

  it("shows a super admin every worker, as the installation's view, with Pause or Resume on each duty", async () => {
    caller = superAdmin;
    const res = await view("/workers");
    const text = await res.text();
    expect(res.status, text).toBe(200);
    const model = JSON.parse(text) as Model;
    expect([model.view, model.kind, model.org]).toEqual(["org.workers", "collection", null]);
    const rows = model.body.rows.filter((r) => r.id === RUNNING || r.id === PAUSED);
    expect(rows.map((r) => [r.id, r.cells.worker.text, r.cells.state.v, r.cells.outcome.text])).toEqual([
      [PAUSED, "Paused duty", "paused", "—"],
      [RUNNING, "Running duty", "running", "Succeeded"],
    ]);
    expect(rows.map((r) => r.actions)).toEqual([
      [{ action: "org.resume-worker", params: {}, label: "Resume worker", enabled: true, prefill: { job: PAUSED_JOB } }],
      [{ action: "org.pause-worker", params: {}, label: "Pause worker", enabled: true, prefill: { job: RUNNING_JOB, hours: 1 } }],
    ]);
  });

  it("refuses an org manager the view, and gives a tenant-only person the answer a missing page gets", async () => {
    caller = manager;
    const refused = await view("/workers");
    expect(refused.status).toBe(403);
    expect(await refused.text()).not.toContain(RUNNING_JOB);
    caller = tenantUser;
    expect((await view("/workers")).status).toBe(404);
  });

  it("prepares pausing a duty for a super admin, with the view's starting values, and for no one else", async () => {
    caller = superAdmin;
    const res = await prepare({ action: "org.pause-worker", params: {}, body: { job: RUNNING_JOB, hours: 3 } });
    const text = await res.text();
    expect(res.status, text).toBe(200);
    expect(JSON.parse(text)).toMatchObject({
      type: "prepared",
      method: "POST",
      path: "/api/mgm/workers/pause",
      confirm: "confirm",
      repeat: "safe",
      prefill: { job: RUNNING_JOB, hours: 3 },
    });
    caller = manager;
    expect((await prepare({ action: "org.pause-worker", params: {}, body: { job: RUNNING_JOB, hours: 3 } })).status).toBe(404);
  });
});
