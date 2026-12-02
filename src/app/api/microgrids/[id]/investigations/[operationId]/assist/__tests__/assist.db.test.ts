/**
 * POST /api/microgrids/[id]/investigations/[operationId]/assist against the
 * database (#133 A3-8): the real route with each person's own client, the
 * real composer, capability and write functions, the registered scripted
 * double, and the host's own reader (`hostReadPort`) reading the marked
 * investigation view through the assistant read interface, in the person's
 * session. A run of the double proposes what the deterministic investigator
 * computes from the rows that read returned, and the database checks form and
 * citations.
 *
 *   - a request that does not carry the digest of the step the person was
 *     shown starts nothing (#411): no body, `{}`, an empty digest (428
 *     `operations_assist_confirmation_required`), the digest of another
 *     investigation's step or of a step that changed (409
 *     `operations_assist_step_changed`), each leaving the investigation
 *     running, with nothing captured, no run reserved and nothing written;
 *   - the happy path: the result is stored, equal to the investigator's, the
 *     run is recorded (one row, completed, a closed trace whose reads name the
 *     record's evidence id), and nothing else changed;
 *   - who is refused and how: no session (401), another organization's manager
 *     and a tenant-only account (the microgrid is not theirs to see), an agent
 *     client (403, before anything is read), an investigation under another
 *     microgrid's path (404), the assistant plugin off (409
 *     `assistant_disabled`, nothing captured, no run), Investigations off (409
 *     `operations_disabled`);
 *   - cancel then assist: 409 `operation_not_running`, no run reserved;
 *   - two tabs at once: one result, one run; the other is refused;
 *   - a stop leaves the investigation running with the run recorded, and
 *     Continue stores the standard result.
 *
 * Requires a running local Supabase (same harness as rls.test.ts);
 * `SKIP_RLS_TESTS=1` skips it.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

const session = vi.hoisted(() => ({
  caller: null as { client: unknown } | null,
  beforeRead: null as (() => Promise<void>) | null,
}));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => {
    if (!session.caller) {
      // No session: the client's own check answers no user.
      return { auth: { getUser: async () => ({ data: { user: null }, error: null }) }, from: () => ({}) };
    }
    return session.caller.client;
  },
}));
// The real reader, with a hook before each read, so a test can change the world while a run is in progress.
vi.mock("@/lib/gui/host/server/harness-read", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/gui/host/server/harness-read")>();
  return {
    ...actual,
    hostReadPort: (...args: Parameters<typeof actual.hostReadPort>) => {
      const port = actual.hostReadPort(...args);
      return {
        read: async (target: Parameters<typeof port.read>[0], signal: AbortSignal) => {
          await session.beforeRead?.();
          return port.read(target, signal);
        },
      };
    },
  };
});

import { NextRequest } from "next/server";
import { buildRefusedSiteDaySnapshot, SITE_DAY_DEFECT_EVIDENCE } from "@/lib/metering/site-day-evidence";
import { ASSISTANT_PLUGIN_VERSION, OPERATIONS_PLUGIN_NAME, OPERATIONS_PLUGIN_VERSION } from "@/lib/plugins/bundled";
import { recordCaller } from "@/lib/runtime/caller";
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
import { siteDayResultSchema } from "@/lib/operations/site-day-result";
import { currentAssistedRun } from "@/lib/operations/assisted-model";
import { assistStepDigest } from "@/lib/operations/surface/assist-notice";
import { POST as assistRoute } from "../route";
import { POST as cancelRoute } from "../../cancel/route";
import { POST as continueRoute } from "../../continue/route";

const ORG = "0c5a0000-0000-4000-8000-00000000000a";
const OTHER_ORG = "0c5a0000-0000-4000-8000-00000000000b";
const COMMUNITY = "0c5a0000-0000-4000-8001-00000000000a";
const OTHER_COMMUNITY = "0c5a0000-0000-4000-8001-00000000000b";
const MG = "0c5a0000-0000-4000-8002-000000000001";
const MG_OTHER = "0c5a0000-0000-4000-8002-000000000002";
const OTHER_MG = "0c5a0000-0000-4000-8002-000000000003";
const TENANT = "0c5a0000-0000-4000-8005-000000000001";

const STAMP = Date.now();
const EMAIL = {
  manager: `assist-route-mgr-${STAMP}@test.local`,
  agent: `assist-route-agent-${STAMP}@test.local`,
  other: `assist-route-other-${STAMP}@test.local`,
  tenant: `assist-route-tenant-${STAMP}@test.local`,
};
const EMAILS = Object.values(EMAIL);

let manager: TestUser;
let agent: TestUser;
let other: TestUser;
let tenantUser: TestUser;
let day = 0;

beforeAll(async () => {
  if (shouldSkip()) return;
  await assertEnvironmentReady();
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", await mintServiceRoleJwt());
  vi.stubEnv("MGM_PUBLIC_SUPABASE_URL", LOCAL_SUPABASE_URL);
  vi.stubEnv("SUPABASE_INTERNAL_URL", "");
  await cleanupTestData({ orgIds: [ORG, OTHER_ORG], userEmails: EMAILS });
  const svc = await serviceClient();
  const insert = async (table: string, rows: Record<string, unknown> | Record<string, unknown>[]) => {
    const { error } = await svc.from(table).insert(rows as never);
    if (error) throw new Error(`[assist.db] ${table}: ${error.message}`);
  };
  await insert("organizations", [
    { id: ORG, name: "Assist DB Org" },
    { id: OTHER_ORG, name: "Assist DB Other Org" },
  ]);
  await insert("communities", [
    { id: COMMUNITY, org_id: ORG, name: "Community" },
    { id: OTHER_COMMUNITY, org_id: OTHER_ORG, name: "Other community" },
  ]);
  await insert("microgrids", [
    { id: MG, community_id: COMMUNITY, name: "Assisted site", currency: "UGX", timezone: "Africa/Kampala" },
    { id: MG_OTHER, community_id: COMMUNITY, name: "Second site", currency: "UGX", timezone: "Africa/Kampala" },
    { id: OTHER_MG, community_id: OTHER_COMMUNITY, name: "Other organization's site", currency: "UGX", timezone: "Africa/Kampala" },
  ]);
  await insert("tenants", { id: TENANT, microgrid_id: MG, display_name: "Unit T", primary_phone: "+000000000001" });
  await setPlugin(OPERATIONS_PLUGIN_NAME, true);
  await setPlugin("assistant", true);
  manager = await createTestUser({ email: EMAIL.manager, role: "org_manager", scopeId: ORG });
  agent = await createTestUser({ email: EMAIL.agent, role: "org_manager", scopeId: ORG });
  // The client of an agent's bearer token, as createClient records it.
  recordCaller(agent.client as object, { kind: "agent", clientId: "0c5a0000-0000-4000-8009-0000000000cc" });
  other = await createTestUser({ email: EMAIL.other, role: "org_manager", scopeId: OTHER_ORG });
  tenantUser = await createTestUser({ email: EMAIL.tenant, role: "tenant", scopeId: TENANT });
}, 120_000);

afterAll(async () => {
  if (shouldSkip()) return;
  session.caller = null;
  vi.unstubAllEnvs();
  await resetMgmRuntimeForTests();
  await cleanupTestData({ orgIds: [ORG, OTHER_ORG], userEmails: EMAILS });
}, 120_000);

afterEach(async () => {
  if (shouldSkip()) return;
  session.caller = null;
  session.beforeRead = null;
  await setPlugin(OPERATIONS_PLUGIN_NAME, true);
  await setPlugin("assistant", true);
  // Test cleanup, as the owner: no API role deletes either table's rows (a run goes with its operation).
  const cleared = runAsDatabaseOwner(`DELETE FROM public.operations WHERE org_id IN ('${ORG}', '${OTHER_ORG}')`);
  if (!cleared.ok) throw new Error(`[assist.db] cleanup failed: ${cleared.output}`);
});

async function setPlugin(plugin: string, enabled: boolean | null): Promise<void> {
  const svc = await serviceClient();
  if (enabled === null) {
    await svc.from("mgm_plugins").delete().eq("org_id", ORG).eq("plugin_name", plugin);
    return;
  }
  const version = plugin === "assistant" ? ASSISTANT_PLUGIN_VERSION : OPERATIONS_PLUGIN_VERSION;
  const { error } = await svc.from("mgm_plugins").upsert({ org_id: ORG, plugin_name: plugin, version, enabled }, { onConflict: "org_id,plugin_name" });
  if (error) throw new Error(`[assist.db] mgm_plugins: ${error.message}`);
}

function ownerRows<T>(sql: string): T[] {
  const result = runAsDatabaseOwner(sql);
  if (!result.ok) throw new Error(`[assist.db] owner query failed: ${result.output}`);
  return JSON.parse(result.stdout) as T[];
}
const operationRow = (id: string) =>
  ownerRows<{ status: string; failure_code: string | null; result: unknown }>(`SELECT status, failure_code, result FROM public.operations WHERE id = '${id}'`)[0];
const evidenceIds = (id: string) => ownerRows<{ id: string }>(`SELECT id FROM public.operation_evidence WHERE operation_id = '${id}' ORDER BY captured_at`).map((r) => r.id);
const runsOf = (id: string) =>
  ownerRows<{ status: string; steps: number; tool_calls: number; harness_id: string; started_by: string; trace: { kind: string; tool?: string; evidence?: string[] }[] }>(
    `SELECT status, steps, tool_calls, harness_id, started_by, trace FROM public.operation_agent_runs WHERE operation_id = '${id}'`
  );

/** A running investigation holding one stored refused read, created and kept the way a person's session does. */
async function running(microgrid = MG): Promise<string> {
  day += 1;
  const date = `2026-09-${String(day).padStart(2, "0")}`;
  const made = await manager.client.rpc("fn_operation_create", { _microgrid_id: microgrid, _window_date: date, _window_tz: "Africa/Kampala", _window_zone: "microgrid" });
  if (made.error || !made.data) throw new Error(`[assist.db] create: ${made.error?.message ?? "no row"}`);
  const id = (made.data as { id: string }).id;
  const kept = await manager.client.rpc("fn_operation_capture", {
    _operation_id: id,
    _attempt_key: `0c5a0000-0000-4000-8003-0000000000${String(day).padStart(2, "0")}`,
    _outcome: "refused",
    _content: buildRefusedSiteDaySnapshot({
      date,
      zone: { tz: "Africa/Kampala", zone: "microgrid" },
      provider: null,
      sources: null,
      refusal: SITE_DAY_DEFECT_EVIDENCE,
    }) as never,
  });
  if (kept.error) throw new Error(`[assist.db] capture: ${kept.error.message}`);
  return id;
}

type Handler = typeof assistRoute | typeof cancelRoute | typeof continueRoute;
async function send(handler: Handler, user: TestUser | null, microgrid: string, operationId: string, path: string, body: unknown = {}) {
  session.caller = user;
  const response = await (handler as unknown as (r: NextRequest, c: { params: Promise<Record<string, string>> }) => Promise<Response>)(
    new NextRequest(`http://localhost/api/microgrids/${microgrid}/investigations/${operationId}/${path}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }),
    { params: Promise.resolve({ id: microgrid, operationId }) }
  );
  return { status: response.status, json: (await response.json()) as Record<string, unknown> };
}
/** The confirmation the host sends with the step it showed: the digest of the step for this organization and investigation. */
async function confirmation(operationId: string, organizationId = ORG) {
  return { confirmation: { digest: assistStepDigest({ run: await currentAssistedRun(), organizationId, operationId }), acknowledged: [] } };
}
/** Sends the assist request as the host does, with the step's digest, unless a body is given. */
const assist = async (operationId: string, user: TestUser | null = manager, microgrid = MG, body?: unknown) =>
  send(assistRoute, user, microgrid, operationId, "assist", body === undefined ? await confirmation(operationId) : body);
const cancel = (operationId: string) => send(cancelRoute, manager, MG, operationId, "cancel");
const continueOn = (operationId: string) => send(continueRoute, manager, MG, operationId, "continue");

const desc = describe.skipIf(shouldSkip());

desc("the assist route, with the registered double and the host's reader", () => {
  it("stores the investigator's result for the record the view served, records the run, and changes nothing else", async () => {
    const id = await running();
    const [evidence] = evidenceIds(id);
    const answer = await assist(id);
    expect(answer.status).toBe(200);
    expect(answer.json).toMatchObject({
      investigation_id: id,
      status: "completed",
      outcome: "completed",
      run_recorded: true,
      href: `/microgrids/${MG}/investigations/${id}`,
    });
    const row = operationRow(id);
    expect(row.status).toBe("completed");
    expect(siteDayResultSchema.safeParse(row.result).success).toBe(true);
    // A refused read is answered with the refusal finding, citing the record's own read item. The fixture's refusal is
    // MGM's own defect (SITE_DAY_DEFECT_EVIDENCE), which the investigator escalates to a maintainer.
    expect(row.result).toMatchObject({ outcome: "escalation", escalateTo: "mgm_maintainer", findings: [{ cat: "refusal", cites: [`${evidence}#/items/read`] }] });
    expect(evidenceIds(id)).toEqual([evidence]);

    // One run, started by the person, ended as completed, with the double's three model calls and two tools, and a
    // closed trace: the view read names the record's evidence id, the calculation names the citations.
    const runs = runsOf(id);
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({ status: "completed", steps: 3, tool_calls: 2, harness_id: "scripted", started_by: manager.userId });
    const calls = runs[0].trace.filter((event) => event.kind === "tool_call");
    expect(calls.map((event) => event.tool)).toEqual(["read_investigation", "investigate_stored"]);
    expect(calls[0].evidence).toEqual([evidence]);
    expect(calls[1].evidence).toEqual([`${evidence}#/items/read`]);
    expect(runs[0].trace.at(-1)?.kind).toBe("proposed_result");
  }, 120_000);

  it("refuses with no session (401), another organization's manager and a tenant-only account, writing nothing", async () => {
    const id = await running();
    expect((await assist(id, null)).status).toBe(401);
    // The microgrid is not theirs to see (its policies), which is what both are told.
    for (const user of [other, tenantUser]) {
      const refused = await assist(id, user);
      expect([403, 404], JSON.stringify(refused.json)).toContain(refused.status);
      expect(refused.json.investigation_id).toBeUndefined();
    }
    expect(operationRow(id).status).toBe("running");
    expect(runsOf(id)).toEqual([]);
  }, 120_000);

  it("refuses an agent client with 403 before anything is read, however the investigation stands", async () => {
    const id = await running();
    const refused = await assist(id, agent);
    expect(refused.status).toBe(403);
    expect(refused.json).toMatchObject({ code: "operations_agent_refused" });
    expect(operationRow(id)).toMatchObject({ status: "running", result: null });
    expect(runsOf(id)).toEqual([]);
  }, 120_000);

  it("is a 404 for an investigation under another microgrid's path, another organization's path, and an unknown id", async () => {
    const id = await running();
    const wrongMicrogrid = await assist(id, manager, MG_OTHER);
    expect(wrongMicrogrid.status).toBe(404);
    expect(wrongMicrogrid.json).toMatchObject({ code: "operations_not_found" });
    expect((await assist(id, manager, OTHER_MG)).status).toBe(404);
    const unknown = await assist("0c5a0000-0000-4000-8006-0000000000ff");
    expect(unknown.status).toBe(404);
    expect(runsOf(id)).toEqual([]);
  }, 120_000);

  it("is refused with the assistant's own 409 while it is off (no state row, or turned off), capturing nothing and reserving no run", async () => {
    const id = await running();
    for (const state of [null, false] as const) {
      await setPlugin("assistant", state);
      const refused = await assist(id);
      expect(refused.status, String(state)).toBe(409);
      expect(refused.json).toMatchObject({ code: "assistant_disabled" });
    }
    expect(operationRow(id)).toMatchObject({ status: "running", result: null });
    expect(runsOf(id)).toEqual([]);
  }, 120_000);

  it("is refused with Investigations' 409 while that plugin is off, before the assistant's gate", async () => {
    const id = await running();
    await setPlugin(OPERATIONS_PLUGIN_NAME, false);
    await setPlugin("assistant", false);
    const refused = await assist(id);
    expect(refused.status).toBe(409);
    expect(refused.json).toMatchObject({ code: "operations_disabled" });
    expect(runsOf(id)).toEqual([]);
  }, 120_000);

  it("refuses an investigation that was cancelled, with 409 operation_not_running, reserving no run", async () => {
    const id = await running();
    expect((await cancel(id)).status).toBe(200);
    const refused = await assist(id);
    expect(refused.status).toBe(409);
    expect(refused.json).toMatchObject({ code: "operation_not_running" });
    expect(refused.json.investigation_id).toBeUndefined();
    expect(operationRow(id)).toMatchObject({ status: "cancelled", result: null });
    expect(runsOf(id)).toEqual([]);
  }, 120_000);

  it("makes one run and one result when two tabs send it at once, and refuses the other", async () => {
    const id = await running();
    const answers = await Promise.all([assist(id), assist(id)]);
    expect(answers.map((a) => a.status).sort()).toEqual([200, 409]);
    const refused = answers.find((a) => a.status === 409)!;
    expect(["agent_run_exists", "operation_not_running"]).toContain(refused.json.code);
    expect(operationRow(id).status).toBe("completed");
    expect(runsOf(id)).toHaveLength(1);
    expect(evidenceIds(id)).toHaveLength(1);
    // And a third, sent after, is refused too: nothing more is written.
    expect((await assist(id)).status).toBe(409);
    expect(runsOf(id)).toHaveLength(1);
  }, 120_000);

  it("leaves a stopped run's investigation running with the run recorded, and Continue then stores the standard result", async () => {
    const id = await running();
    // While the run is in progress the assistant is turned off: the reader's gate refuses the first read.
    session.beforeRead = async () => {
      await setPlugin("assistant", false);
    };
    const stopped = await assist(id);
    expect(stopped.status).toBe(200);
    expect(stopped.json).toMatchObject({
      investigation_id: id,
      status: "running",
      outcome: "stopped",
      stop_reason: "read_refused",
      run_recorded: true,
    });
    expect(String(stopped.json.message)).toMatch(/still running.*continue it to store the standard result, or cancel it/);
    expect(operationRow(id)).toMatchObject({ status: "running", result: null });
    expect(runsOf(id).map((run) => run.status)).toEqual(["error"]);
    expect(runsOf(id)[0].trace.map((event) => event.kind)).toEqual(["step_start", "read_refused"]);

    session.beforeRead = null;
    await setPlugin("assistant", true);
    // The assistant has had its one run.
    const again = await assist(id);
    expect(again.status).toBe(409);
    expect(again.json).toMatchObject({ code: "agent_run_exists", investigation_id: id });
    // Continue stores the deterministic result from the record, with no second one.
    const continued = await continueOn(id);
    expect(continued.status).toBe(200);
    expect(operationRow(id).status).toBe("completed");
    expect(evidenceIds(id)).toHaveLength(1);
    expect(runsOf(id)).toHaveLength(1);
  }, 120_000);

  describe("a request that was not made from the step", () => {
    const untouched = async (id: string) => {
      expect(operationRow(id)).toMatchObject({ status: "running", result: null });
      expect(runsOf(id)).toEqual([]);
      // Nothing was captured or reserved: the stored record is still the one the investigation had.
      expect(evidenceIds(id)).toHaveLength(1);
    };

    it("is refused with 428 when the body has no confirmation or is empty, and 400 for a confirmation with no digest, starting nothing", async () => {
      const id = await running();
      const raw = async (body: string | null) => {
        session.caller = manager;
        const response = await assistRoute(
          new NextRequest(`http://localhost/api/microgrids/${MG}/investigations/${id}/assist`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            ...(body === null ? {} : { body }),
          }),
          { params: Promise.resolve({ id: MG, operationId: id }) }
        );
        return { status: response.status, json: (await response.json()) as Record<string, unknown> };
      };
      for (const body of [null, "", "{}"]) {
        const refused = await raw(body);
        expect(refused.status, String(body)).toBe(428);
        expect(refused.json).toMatchObject({ code: "operations_assist_confirmation_required", field: "confirmation" });
      }
      // A confirmation that carries an empty digest is not a body the schema takes.
      expect((await raw(JSON.stringify({ confirmation: { digest: "", acknowledged: [] } }))).status).toBe(400);
      await untouched(id);
    }, 120_000);

    it("is refused with 409 for the digest of another investigation's step, of a step that changed or of nothing, starting nothing", async () => {
      const id = await running();
      const other = await running(MG_OTHER);
      const forOther = await confirmation(other);
      const run = await currentAssistedRun();
      const changed = {
        confirmation: {
          digest: assistStepDigest({ run: { ...run, provider: { name: "anthropic", host: "api.anthropic.com", model: "a-model-the-step-did-not-name" }, destination: "provider" }, organizationId: ORG, operationId: id }),
          acknowledged: [],
        },
      };
      for (const body of [forOther, changed, { confirmation: { digest: "not-a-digest", acknowledged: [] } }]) {
        const refused = await assist(id, manager, MG, body);
        expect(refused.status, JSON.stringify(body)).toBe(409);
        expect(refused.json).toMatchObject({ code: "operations_assist_step_changed" });
      }
      await untouched(id);
      expect(runsOf(other)).toEqual([]);
    }, 120_000);

    it("is refused by the assistant's gate first, and then starts with the digest of its step", async () => {
      const id = await running();
      await setPlugin("assistant", false);
      const off = await assist(id, manager, MG, {});
      expect(off.status).toBe(409);
      expect(off.json).toMatchObject({ code: "assistant_disabled" });
      await setPlugin("assistant", true);
      expect((await assist(id, manager, MG, {})).status).toBe(428);
      expect((await assist(id)).status).toBe(200);
      expect(operationRow(id).status).toBe("completed");
    }, 120_000);
  });
});
