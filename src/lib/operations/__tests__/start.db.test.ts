/**
 * Starting, continuing, reading and cancelling an investigation against the
 * database (#133 A2-13, A2-15): the real route handlers with each person's own client, the
 * real capability and write functions, the deterministic investigator, a real
 * `captureSiteDay` over the synthetic provider (MGM_METERING_FIXTURES on),
 * and the investigation views' own loaders.
 *
 *   - the start action's path, through its route: create, capture, result,
 *     completed, as the signed-in person, and what is stored;
 *   - a refused read is stored and answered from; an access refusal ends the
 *     investigation failed with `access_refused` and stores nothing;
 *   - a day that has not ended creates nothing; a repeat is a second
 *     investigation (the action is declared "unsafe");
 *   - the cancel route: it ends a running investigation, a repeat is refused
 *     and writes nothing, and another microgrid's path does not reach it;
 *   - the continue route: it finishes a running investigation that holds
 *     nothing by capturing, and one that holds a record by writing the result
 *     from it, with no second record; a repeat is refused and writes nothing;
 *   - the plugin off in the database: start, continue and cancel are refused (409), the
 *     reader composer and both loaders still answer, and the writing composer
 *     is refused;
 *   - who may read: a tenant-only account and another organization's manager
 *     are refused by the reader composer, and the entity lookup answers only
 *     the organization of an investigation the caller's policy shows.
 *
 * Requires a running local Supabase (same harness as rls.test.ts);
 * `SKIP_RLS_TESTS=1` skips it.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

const session = vi.hoisted(() => ({ caller: null as { client: unknown } | null }));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => {
    if (!session.caller) throw new Error("[start.db] no caller");
    return session.caller.client;
  },
}));

import { NextRequest } from "next/server";
import { createFmt } from "@/lib/gui/fmt";
import type { InstallationRequest, SurfaceRequest } from "@/lib/gui/surface";
import { MeteringCapability } from "@/lib/metering/capability";
import { CASE_DEVICES } from "@/lib/metering/fixture/case-ids";
import { OPERATIONS_PLUGIN_NAME, OPERATIONS_PLUGIN_VERSION } from "@/lib/plugins/bundled";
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
import { dayKeyInZone } from "@/lib/timezone/day-key";
import { POST as assistRoute } from "@/app/api/microgrids/[id]/investigations/[operationId]/assist/route";
import { currentAssistedRun } from "@/lib/operations/assisted-model";
import { assistStepDigest } from "@/lib/operations/surface/assist-notice";
import { POST as cancelRoute } from "@/app/api/microgrids/[id]/investigations/[operationId]/cancel/route";
import { POST as continueRoute } from "@/app/api/microgrids/[id]/investigations/[operationId]/continue/route";
import { POST as startRoute } from "@/app/api/microgrids/[id]/investigations/route";
import { composeOperations, composeOperationsReader } from "../compose";
import { siteDayResultSchema } from "../site-day-result";
import { loadInvestigation, operationOrganization } from "../surface/investigation";
import { loadInvestigations } from "../surface/investigations";

const ORG_A = "0c5b0000-0000-4000-8000-00000000000a";
const ORG_B = "0c5b0000-0000-4000-8000-00000000000b";
const COMMUNITY_A = "0c5b0000-0000-4000-8001-00000000000a";
const COMMUNITY_B = "0c5b0000-0000-4000-8001-00000000000b";
const MG = "0c5b0000-0000-4000-8002-000000000001";
/** A second microgrid of organization A, for a path that names the wrong one. */
const MG_OTHER = "0c5b0000-0000-4000-8002-000000000002";
const MG_B = "0c5b0000-0000-4000-8002-000000000003";
const TENANT = "0c5b0000-0000-4000-8005-000000000001";
const KAMPALA = "Africa/Kampala";
/** A finished day well before any clock the suite runs on, and after the 2000-01-01 floor. */
const DATE = "2026-10-14";

const STAMP = Date.now();
const EMAIL = {
  managerA: `start-db-mgr-a-${STAMP}@test.local`,
  managerB: `start-db-mgr-b-${STAMP}@test.local`,
  tenant: `start-db-tenant-${STAMP}@test.local`,
};
const EMAILS = Object.values(EMAIL);

let managerA: TestUser;
let managerB: TestUser;
let tenantUser: TestUser;

const device = (microgridIndex: number, dd: string) => `0c5b0000-0000-4000-8004-00000${microgridIndex}${dd.padStart(6, "0")}`;

beforeAll(async () => {
  if (shouldSkip()) return;
  await assertEnvironmentReady();
  // Read when the root loads its platform plugins, on the first composition.
  vi.stubEnv("MGM_METERING_FIXTURES", "1");
  // The provider registry asks every source whether it serves the microgrid;
  // see operations.db.test.ts for why these names are stubbed.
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
    if (error) throw new Error(`[start.db] ${table}: ${error.message}`);
  };
  await insert("organizations", [
    { id: ORG_A, name: "Start DB Org A" },
    { id: ORG_B, name: "Start DB Org B" },
  ]);
  await insert("communities", [
    { id: COMMUNITY_A, org_id: ORG_A, name: "Community A" },
    { id: COMMUNITY_B, org_id: ORG_B, name: "Community B" },
  ]);
  const sites: [number, string, string, string][] = [
    [1, MG, COMMUNITY_A, "Synthetic site"],
    [2, MG_OTHER, COMMUNITY_A, "Other site"],
    [3, MG_B, COMMUNITY_B, "Other organization's site"],
  ];
  for (const [index, id, community, name] of sites) {
    await insert("microgrids", { id, community_id: community, name, currency: "UGX", timezone: KAMPALA });
    const edge = `0c5b0000-0000-4000-8003-00000000000${index}`;
    await insert("edges", { id: edge, microgrid_id: id, name: `Edge ${index}`, openems_edge_id: `SYNTHETIC-EDGE-START-${index}` });
    for (const d of CASE_DEVICES) {
      await insert("devices", {
        id: device(index, d.dd),
        edge_id: edge,
        name: `Device ${d.dd}`,
        device_type: d.type,
        openems_component_id: d.componentId,
      });
    }
  }
  const units: Record<string, unknown>[] = [];
  const links: Record<string, unknown>[] = [];
  for (const dd of ["11", "12", "13"]) {
    const unit = `0c5b0000-0000-4000-8005-0000000001${dd}`;
    units.push({ id: unit, microgrid_id: MG, display_name: `Unit ${dd}`, primary_phone: "+000000000000" });
    links.push({ tenant_id: unit, device_id: device(1, dd), role: "primary_consumption_meter", effective_from: "2026-01-01", effective_to: null });
  }
  await insert("tenants", [{ id: TENANT, microgrid_id: MG, display_name: "Unit T", primary_phone: "+000000000001" }, ...units]);
  await insert("tenant_devices", links);
  // The operations plugin is off without a row (defaultEnabled).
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
  vi.restoreAllMocks();
  session.caller = null;
  await setPlugin(ORG_A, true);
  const svc = await serviceClient();
  await svc.from("mgm_plugins").delete().eq("org_id", ORG_A).in("plugin_name", ["metering", "assistant"]);
  // Each test starts from no investigations (and ten running ones are a
  // microgrid's limit). Written as the owner: it is test cleanup, not a path;
  // no API role can delete either table's rows.
  const cleared = runAsDatabaseOwner(
    `DELETE FROM public.operations WHERE org_id IN ('${ORG_A}', '${ORG_B}')`
  );
  if (!cleared.ok) throw new Error(`[start.db] cleanup failed: ${cleared.output}`);
});

// ── Helpers ─────────────────────────────────────────────────────────────

async function setPlugin(orgId: string, enabled: boolean | null, plugin: string = OPERATIONS_PLUGIN_NAME): Promise<void> {
  const svc = await serviceClient();
  if (enabled === null) {
    await svc.from("mgm_plugins").delete().eq("org_id", orgId).eq("plugin_name", plugin);
    return;
  }
  const { error } = await svc
    .from("mgm_plugins")
    .upsert({ org_id: orgId, plugin_name: plugin, version: OPERATIONS_PLUGIN_VERSION, enabled }, { onConflict: "org_id,plugin_name" });
  if (error) throw new Error(`[start.db] mgm_plugins: ${error.message}`);
}

function ownerRows<T>(sql: string): T[] {
  const result = runAsDatabaseOwner(sql);
  if (!result.ok) throw new Error(`[start.db] owner query failed: ${result.output}`);
  return JSON.parse(result.stdout) as T[];
}

type OperationRow = { id: string; status: string; failure_code: string | null; result: unknown; created_by: string | null; ended_by: string | null };
const operationsOf = (microgridId: string) =>
  ownerRows<OperationRow>(
    `SELECT id, status, failure_code, result, created_by, ended_by FROM public.operations WHERE microgrid_id = '${microgridId}' ORDER BY created_at`
  );
const evidenceOf = (operationId: string) =>
  ownerRows<{ outcome: string; captured_by: string | null }>(
    `SELECT outcome, captured_by FROM public.operation_evidence WHERE operation_id = '${operationId}' ORDER BY captured_at`
  );

/** One request to a route as the signed-in person. */
async function send(
  handler: typeof startRoute | typeof cancelRoute | typeof continueRoute | typeof assistRoute,
  user: TestUser,
  path: string,
  params: Record<string, string>,
  body: unknown
) {
  session.caller = user;
  const response = await (handler as unknown as (r: NextRequest, c: { params: Promise<Record<string, string>> }) => Promise<Response>)(
    new NextRequest(`http://localhost${path}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }),
    { params: Promise.resolve(params) }
  );
  return { status: response.status, json: (await response.json()) as Record<string, unknown> };
}

const start = (user: TestUser = managerA, microgridId = MG, date = DATE) =>
  send(startRoute, user, `/api/microgrids/${microgridId}/investigations`, { id: microgridId }, { date });

const startAssisted = (user: TestUser = managerA, microgridId = MG, date = DATE) =>
  send(startRoute, user, `/api/microgrids/${microgridId}/investigations`, { id: microgridId }, { date, assist: true });

/** Sends the assist request as the host does, with the digest of the step for this organization and investigation (#411). */
const assist = async (operationId: string, user: TestUser = managerA, microgridId = MG, organizationId = ORG_A) =>
  send(assistRoute, user, `/api/microgrids/${microgridId}/investigations/${operationId}/assist`, { id: microgridId, operationId }, {
    confirmation: { digest: assistStepDigest({ run: await currentAssistedRun(), organizationId, operationId }), acknowledged: [] },
  });

const cancel = (operationId: string, user: TestUser = managerA, microgridId = MG) =>
  send(cancelRoute, user, `/api/microgrids/${microgridId}/investigations/${operationId}/cancel`, { id: microgridId, operationId }, {});

const continueOn = (operationId: string, user: TestUser = managerA, microgridId = MG) =>
  send(continueRoute, user, `/api/microgrids/${microgridId}/investigations/${operationId}/continue`, { id: microgridId, operationId }, {});

/** The request a view's loader gets from the host. */
const surfaceRequest = (user: TestUser, params: Record<string, string>, organizationId = ORG_A): SurfaceRequest => ({
  supabase: user.client,
  user: { id: user.userId } as never,
  roles: [],
  organizationId,
  params,
  search: new URLSearchParams(),
  locale: "en-GB",
  now: new Date("2026-11-25T09:00:00+03:00"),
  fmt: createFmt({ locale: "en-GB" }),
});

const desc = describe.skipIf(shouldSkip());

// ── Start, asking the assistant (#133 A3-8) ───────────────────────────

desc("the start action's route with the choice to ask the assistant", () => {
  it("reads and keeps the day, writes no result and leaves the investigation running; then the assist route finishes it with a recorded run", async () => {
    await setPlugin(ORG_A, true, "assistant");
    const started = await startAssisted();
    expect(started.status).toBe(201);
    expect(started.json).toMatchObject({ status: "running", failure_code: null, outcome: "captured" });
    const id = started.json.investigation_id as string;
    expect(operationsOf(MG)).toEqual([expect.objectContaining({ id, status: "running", result: null, created_by: managerA.userId })]);
    expect(evidenceOf(id)).toEqual([{ outcome: "read", captured_by: managerA.userId }]);

    // The demoable slice: the route runs the scripted double through the real reader, and the result is stored.
    const asked = await assist(id);
    expect(asked.status).toBe(200);
    expect(asked.json).toMatchObject({ status: "completed", outcome: "completed", run_recorded: true });
    const [row] = operationsOf(MG);
    expect(row.status).toBe("completed");
    expect(siteDayResultSchema.safeParse(row.result).success).toBe(true);
    // One record, still: the assisted step captures only when none is stored.
    expect(evidenceOf(id)).toHaveLength(1);
    const runs = ownerRows<{ status: string; harness_id: string; started_by: string }>(
      `SELECT status, harness_id, started_by FROM public.operation_agent_runs WHERE operation_id = '${id}'`
    );
    expect(runs).toEqual([{ status: "completed", harness_id: "scripted", started_by: managerA.userId }]);
  }, 120_000);

  it("is refused with the assistant's own 409 while the assistant is off (no state row), creating nothing", async () => {
    const answer = await startAssisted();
    expect(answer.status).toBe(409);
    expect(answer.json).toMatchObject({ code: "assistant_disabled" });
    expect(operationsOf(MG)).toEqual([]);
    // A plain start does not ask the assistant's gate: it still works.
    expect((await start()).status).toBe(201);
  }, 120_000);

  it("leaves a stopped assisted run for Continue: the assistant has had its one run, and Continue stores the standard result without a second record", async () => {
    await setPlugin(ORG_A, true, "assistant");
    const id = (await startAssisted()).json.investigation_id as string;
    // A run that stopped before it wrote anything: reserved and ended as an error, as a refused read leaves it.
    const reserved = await managerA.client.rpc("fn_operation_agent_run_reserve", {
      _operation_id: id,
      _harness_id: "scripted",
      _harness_version: "1",
      _model_config_id: "scripted-echo",
    });
    expect(reserved.error).toBeNull();
    // Ended by the person who started it, as the step ends a run that stopped on a refused read.
    const ended = await managerA.client.rpc("fn_operation_agent_run_finish", {
      _run_id: (reserved.data as { id: string }).id,
      _status: "error",
      _steps: 1,
      _tool_calls: 1,
      _input_tokens: 0,
      _output_tokens: 0,
      _cost_micro: 0,
      _latency_ms: 120,
      _trace: [],
    });
    expect(ended.error).toBeNull();
    expect(ownerRows<{ status: string }>(`SELECT status FROM public.operation_agent_runs WHERE operation_id = '${id}'`)).toEqual([{ status: "error" }]);
    const second = await assist(id);
    expect(second.status).toBe(409);
    expect(second.json).toMatchObject({ code: "agent_run_exists", investigation_id: id, href: `/microgrids/${MG}/investigations/${id}` });
    expect(operationsOf(MG)[0]).toMatchObject({ status: "running", result: null });
    const continued = await continueOn(id);
    expect(continued.status).toBe(200);
    expect(continued.json).toMatchObject({ status: "completed", outcome: "completed" });
    expect(evidenceOf(id)).toHaveLength(1);
  }, 120_000);
});

// ── Start ───────────────────────────────────────────────────────────────

desc("the start action's route", () => {
  it("creates, captures a real read, writes the investigator's result and completes, as the signed-in person", async () => {
    const answer = await start();
    expect(answer.status).toBe(201);
    expect(answer.json).toMatchObject({ status: "completed", failure_code: null, outcome: "completed", message: "Investigation finished." });
    const id = answer.json.investigation_id as string;
    expect(answer.json.href).toBe(`/microgrids/${MG}/investigations/${id}`);

    const [row] = operationsOf(MG);
    expect(row).toMatchObject({ id, status: "completed", created_by: managerA.userId, ended_by: managerA.userId });
    // One stored read, attributed to the person, and a result that is the investigator's: a document of the closed schema.
    expect(evidenceOf(id)).toEqual([{ outcome: "read", captured_by: managerA.userId }]);
    expect(siteDayResultSchema.safeParse(row.result).success).toBe(true);
  }, 120_000);

  it("stores a refused read as evidence and answers from it, when metering is off for the organization", async () => {
    // Metering off: its refusal is evidence (docs/investigation-cases.md, C14).
    await setPlugin(ORG_A, false, "metering");
    const answer = await start();
    expect(answer.status).toBe(201);
    expect(answer.json).toMatchObject({ status: "completed", outcome: "completed" });
    const id = answer.json.investigation_id as string;
    expect(evidenceOf(id)).toEqual([{ outcome: "refused", captured_by: managerA.userId }]);
    const [row] = operationsOf(MG);
    expect(row.result).toMatchObject({ outcome: "evidence_limited", findings: [{ cat: "refusal" }] });
  }, 120_000);

  it("ends the investigation failed with access_refused when metering refuses the person, and stores nothing", async () => {
    vi.spyOn(MeteringCapability.prototype, "captureSiteDay").mockResolvedValueOnce({
      outcome: "access_refused",
      status: 403,
      code: "metering_forbidden",
    });
    const answer = await start();
    // A recorded failure, not an error: the investigation exists and says why.
    expect(answer.status).toBe(201);
    expect(answer.json).toMatchObject({ status: "failed", failure_code: "access_refused", outcome: "failed" });
    expect(String(answer.json.message)).toContain("refused your access");
    const id = answer.json.investigation_id as string;
    expect(evidenceOf(id)).toEqual([]);
    expect(operationsOf(MG)[0]).toMatchObject({ id, status: "failed", failure_code: "access_refused", ended_by: managerA.userId, result: null });
  }, 120_000);

  it("creates nothing for a day that has not ended in the microgrid's zone", async () => {
    const today = dayKeyInZone(Date.now(), KAMPALA);
    const answer = await start(managerA, MG, today);
    expect(answer.status).toBe(422);
    expect(answer.json).toMatchObject({ code: "window_not_closed" });
    expect(answer.json.investigation_id).toBeUndefined();
    expect(operationsOf(MG)).toEqual([]);
  });

  it("makes a second investigation of the same day when sent twice, as the action's repeat 'unsafe' says", async () => {
    const first = await start();
    const second = await start();
    expect([first.status, second.status]).toEqual([201, 201]);
    expect(first.json.investigation_id).not.toBe(second.json.investigation_id);
    expect(operationsOf(MG)).toHaveLength(2);
  }, 120_000);

  it("is refused for a person who cannot act on the microgrid's organization, writing nothing", async () => {
    expect((await start(managerB)).status).toBe(404);
    expect((await start(tenantUser)).status).toBe(404);
    expect(operationsOf(MG)).toEqual([]);
    // A manager of the organization starting another organization's microgrid is not found either.
    expect((await start(managerA, MG_B)).status).toBe(404);
    expect(operationsOf(MG_B)).toEqual([]);
  });

  it("is refused with the gate's 409 while the plugin is off, and creates nothing", async () => {
    await setPlugin(ORG_A, false);
    const answer = await start();
    expect(answer.status).toBe(409);
    expect(answer.json).toMatchObject({ code: "operations_disabled" });
    expect(operationsOf(MG)).toEqual([]);
  });
});

// ── Cancel ──────────────────────────────────────────────────────────────

/** A running investigation, left so by a capture that stored nothing: made through the capability, as a person does. */
async function running(microgridId = MG): Promise<string> {
  const composed = await composeOperations({ supabase: managerA.client, organizationId: ORG_A });
  if (!composed.ok) throw new Error(`compose: ${composed.code}`);
  try {
    const created = await composed.data.operations.createInvestigation({ microgrid_id: microgridId, date: DATE });
    if (!created.ok) throw new Error(`create: ${created.code}`);
    return created.data.id;
  } finally {
    await composed.data.dispose();
  }
}

desc("the cancel action's route", () => {
  it("ends a running investigation, and a second send is refused and writes nothing", async () => {
    const id = await running();
    const first = await cancel(id);
    expect(first.status).toBe(200);
    expect(first.json).toMatchObject({ investigation_id: id, status: "cancelled" });
    const after = operationsOf(MG)[0];
    expect(after).toMatchObject({ status: "cancelled", ended_by: managerA.userId });

    const second = await cancel(id);
    expect(second.status).toBe(409);
    expect(second.json).toMatchObject({ code: "operation_not_running" });
    expect(operationsOf(MG)[0]).toEqual(after);
  }, 120_000);

  it("does not reach an investigation through another microgrid's path", async () => {
    const id = await running();
    const answer = await cancel(id, managerA, MG_OTHER);
    expect(answer.status).toBe(404);
    expect(answer.json).toMatchObject({ code: "operations_not_found" });
    expect(operationsOf(MG)[0]).toMatchObject({ id, status: "running" });
  }, 120_000);

  it("is refused for another organization's manager and a tenant, and while the plugin is off", async () => {
    const id = await running();
    expect((await cancel(id, managerB)).status).toBe(404);
    expect((await cancel(id, tenantUser)).status).toBe(404);
    await setPlugin(ORG_A, false);
    const off = await cancel(id);
    expect(off.status).toBe(409);
    expect(off.json).toMatchObject({ code: "operations_disabled" });
    expect(operationsOf(MG)[0]).toMatchObject({ id, status: "running" });
  }, 120_000);
});

// ── Continue ────────────────────────────────────────────────────────────

/** A real read stored for a running investigation, as a start's capture step leaves it when the request then fails. */
async function captureOnly(operationId: string): Promise<void> {
  const composed = await composeOperations({ supabase: managerA.client, organizationId: ORG_A });
  if (!composed.ok) throw new Error(`compose: ${composed.code}`);
  try {
    const captured = await composed.data.operations.captureEvidence(operationId);
    if (!captured.ok || captured.data.disposition !== "stored") throw new Error("capture did not store a record");
  } finally {
    await composed.data.dispose();
  }
}

desc("the continue action's route", () => {
  it("captures and completes an investigation that holds nothing, and a second send is refused and writes nothing", async () => {
    const id = await running();
    expect(evidenceOf(id)).toEqual([]);
    const first = await continueOn(id);
    expect(first.status).toBe(200);
    expect(first.json).toMatchObject({ investigation_id: id, status: "completed", outcome: "completed", message: "Investigation finished." });
    const [row] = operationsOf(MG);
    expect(row).toMatchObject({ id, status: "completed", ended_by: managerA.userId });
    expect(evidenceOf(id)).toEqual([{ outcome: "read", captured_by: managerA.userId }]);
    expect(siteDayResultSchema.safeParse(row.result).success).toBe(true);

    const second = await continueOn(id);
    expect(second.status).toBe(409);
    expect(second.json).toMatchObject({ code: "operation_not_running" });
    expect(second.json.investigation_id).toBeUndefined();
    expect(operationsOf(MG)[0]).toEqual(row);
    expect(evidenceOf(id)).toHaveLength(1);
  }, 120_000);

  it("writes the result from the record a failed start left, without capturing a second", async () => {
    const id = await running();
    await captureOnly(id);
    const spy = vi.spyOn(MeteringCapability.prototype, "captureSiteDay");
    const answer = await continueOn(id);
    expect(answer.status).toBe(200);
    expect(answer.json).toMatchObject({ status: "completed", outcome: "completed" });
    expect(spy).not.toHaveBeenCalled();
    expect(evidenceOf(id)).toEqual([{ outcome: "read", captured_by: managerA.userId }]);
    expect(siteDayResultSchema.safeParse(operationsOf(MG)[0].result).success).toBe(true);
  }, 120_000);

  it("writes the result from a stored refused read without reading the source again, and a second send writes nothing", async () => {
    // Metering off: the stored record is a refusal, which continuing seals as it is (a refusal is a finding).
    await setPlugin(ORG_A, false, "metering");
    const id = await running();
    await captureOnly(id);
    const spy = vi.spyOn(MeteringCapability.prototype, "captureSiteDay");
    const first = await continueOn(id);
    expect(first.status).toBe(200);
    expect(first.json).toMatchObject({ status: "completed", outcome: "completed" });
    expect(operationsOf(MG)[0].result).toMatchObject({ outcome: "evidence_limited", findings: [{ cat: "refusal" }] });
    const second = await continueOn(id);
    expect(second.status).toBe(409);
    expect(spy).not.toHaveBeenCalled();
    expect(evidenceOf(id)).toEqual([{ outcome: "refused", captured_by: managerA.userId }]);
  }, 120_000);

  it("keeps an investigation running when the capture fails, and names it so the person can continue or cancel it", async () => {
    const id = await running();
    vi.spyOn(MeteringCapability.prototype, "captureSiteDay").mockRejectedValueOnce(new Error("defect"));
    const failed = await continueOn(id);
    expect(failed.status).toBe(500);
    expect(failed.json).toMatchObject({ code: "operations_capture_failed", investigation_id: id });
    expect(String(failed.json.error)).toContain("continue or cancel");
    expect(operationsOf(MG)[0]).toMatchObject({ id, status: "running" });
    expect(evidenceOf(id)).toEqual([]);
    // Continuing again, with the source back, finishes it.
    vi.restoreAllMocks();
    expect((await continueOn(id)).json).toMatchObject({ status: "completed" });
  }, 120_000);

  it("makes one record when two continues overlap on an empty investigation and both reads are refused", async () => {
    // Metering off: its refusal is evidence, so each continue stores a refused record.
    await setPlugin(ORG_A, false, "metering");
    const id = await running();
    const answers = await Promise.all([continueOn(id), continueOn(id), continueOn(id)]);
    // One writes the result; the others get the stored record and are refused a second result, or finish it first.
    expect(answers.filter((a) => a.status === 200).length).toBeGreaterThanOrEqual(1);
    for (const a of answers) expect([200, 409]).toContain(a.status);
    // A request that lost the race to complete it is told it ended, not that it is still running.
    for (const a of answers.filter((x) => x.status === 409)) {
      expect(a.json).toMatchObject({ code: "operation_not_running" });
      expect(String(a.json.error)).not.toContain("still running");
      expect(a.json.investigation_id).toBeUndefined();
    }
    expect(evidenceOf(id)).toEqual([{ outcome: "refused", captured_by: managerA.userId }]);
    expect(operationsOf(MG)[0]).toMatchObject({ id, status: "completed", failure_code: null });
  }, 120_000);

  it("ends an investigation failed with access_refused when metering refuses the person, as a start does", async () => {
    const id = await running();
    vi.spyOn(MeteringCapability.prototype, "captureSiteDay").mockResolvedValueOnce({
      outcome: "access_refused",
      status: 403,
      code: "metering_forbidden",
    });
    const answer = await continueOn(id);
    expect(answer.status).toBe(200);
    expect(answer.json).toMatchObject({ status: "failed", failure_code: "access_refused", outcome: "failed" });
    expect(evidenceOf(id)).toEqual([]);
  }, 120_000);

  it("refuses a cancelled investigation, and does not reach one through another microgrid's path", async () => {
    const id = await running();
    expect((await continueOn(id, managerA, MG_OTHER)).status).toBe(404);
    expect(operationsOf(MG)[0]).toMatchObject({ id, status: "running" });
    expect((await cancel(id)).status).toBe(200);
    const answer = await continueOn(id);
    expect(answer.status).toBe(409);
    expect(answer.json).toMatchObject({ code: "operation_not_running" });
    expect(evidenceOf(id)).toEqual([]);
  }, 120_000);

  it("is refused for another organization's manager and a tenant, and while the plugin is off", async () => {
    const id = await running();
    expect((await continueOn(id, managerB)).status).toBe(404);
    expect((await continueOn(id, tenantUser)).status).toBe(404);
    await setPlugin(ORG_A, false);
    const off = await continueOn(id);
    expect(off.status).toBe(409);
    expect(off.json).toMatchObject({ code: "operations_disabled" });
    expect(operationsOf(MG)[0]).toMatchObject({ id, status: "running" });
    expect(evidenceOf(id)).toEqual([]);
  }, 120_000);
});

// ── Reading while the plugin is off ─────────────────────────────────────

desc("reading stored investigations", () => {
  it("answers through the read-only composer and both loaders while the plugin is off, and not through the writing composer", async () => {
    const done = await start();
    const id = done.json.investigation_id as string;
    const live = await running();

    await setPlugin(ORG_A, false);

    // The writing composer is refused by the gate; the reader is not asked it.
    expect(await composeOperations({ supabase: managerA.client, organizationId: ORG_A })).toMatchObject({
      ok: false,
      status: 409,
      code: "operations_disabled",
    });
    const reader = await composeOperationsReader({ supabase: managerA.client, organizationId: ORG_A });
    if (!reader.ok) throw new Error(`reader refused: ${reader.code}`);
    try {
      const one = await reader.data.operations.getInvestigation(id);
      expect(one).toMatchObject({ ok: true, data: { investigation: { id, status: "completed" } } });
      expect(one.ok && one.data.evidence.map((e) => [e.outcome, e.snapshot !== null])).toEqual([["read", true]]);
      const list = await reader.data.operations.listInvestigations(MG);
      expect(list.ok && list.data.map((i) => i.id).sort()).toEqual([id, live].sort());
    } finally {
      await reader.data.dispose();
    }

    // The views' loaders, as the host calls them (the host adds the gate's notice and disables the actions).
    const page = await loadInvestigation(surfaceRequest(managerA, { id: MG, operationId: id }));
    expect(page).toMatchObject({ ok: true, model: { title: expect.stringContaining("Investigation of"), actions: [] } });
    const runningPage = await loadInvestigation(surfaceRequest(managerA, { id: MG, operationId: live }));
    expect(runningPage).toMatchObject({
      ok: true,
      model: {
        actions: [
          { action: "operations.continue-investigation", params: { id: MG, operationId: live } },
          { action: "operations.cancel-investigation", params: { id: MG, operationId: live } },
        ],
      },
    });
    const listing = await loadInvestigations(surfaceRequest(managerA, { id: MG }));
    expect(listing).toMatchObject({ ok: true });
    expect(listing.ok && listing.model.body.rows.map((r) => r.id).sort()).toEqual([id, live].sort());
    // The start action is the page's own, supplied with the day it begins at; it is the host that disables it.
    expect(listing.ok && listing.model.actions).toEqual([
      { action: "operations.start-investigation", params: { id: MG }, prefill: { date: "2026-11-24" } },
    ]);
  }, 180_000);

  it("shows the investigation view the same stored figures with the plugin on", async () => {
    const done = await start();
    const id = done.json.investigation_id as string;
    const on = await loadInvestigation(surfaceRequest(managerA, { id: MG, operationId: id }));
    await setPlugin(ORG_A, false);
    const off = await loadInvestigation(surfaceRequest(managerA, { id: MG, operationId: id }));
    expect(off).toEqual(on);
  }, 120_000);

  it("does not find an investigation under another microgrid's path", async () => {
    const id = await running();
    expect(await loadInvestigation(surfaceRequest(managerA, { id: MG_OTHER, operationId: id }))).toMatchObject({ ok: false, status: 404 });
  }, 120_000);

  it("refuses a tenant-only account and another organization's manager, with the plugin on and off", async () => {
    const id = await running();
    for (const off of [false, true]) {
      if (off) await setPlugin(ORG_A, false);
      for (const user of [tenantUser, managerB]) {
        expect(await composeOperationsReader({ supabase: user.client, organizationId: ORG_A }), user.userId).toMatchObject({
          ok: false,
          status: 403,
          code: "operations_forbidden",
        });
        expect(await loadInvestigation(surfaceRequest(user, { id: MG, operationId: id }))).toMatchObject({ ok: false, status: 403 });
        expect(await loadInvestigations(surfaceRequest(user, { id: MG }))).toMatchObject({ ok: false });
      }
    }
  }, 120_000);

  it("resolves an investigation to its organization through the caller's own policy, and to nothing for anyone it hides it from", async () => {
    const id = await running();
    const as = (user: TestUser) => ({ ...surfaceRequest(user, {}), organizationId: null }) as unknown as InstallationRequest;
    expect(await operationOrganization(as(managerA), id)).toBe(ORG_A);
    expect(await operationOrganization(as(managerB), id)).toBeNull();
    expect(await operationOrganization(as(tenantUser), id)).toBeNull();
    expect(await operationOrganization(as(managerA), "0c5b0000-0000-4000-8006-0000000000ff")).toBeNull();
    // It asks no plugin gate, so it answers while the plugin is off too.
    await setPlugin(ORG_A, false);
    expect(await operationOrganization(as(managerA), id)).toBe(ORG_A);
  }, 120_000);
});
