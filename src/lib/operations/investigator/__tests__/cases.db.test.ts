/**
 * The investigator's results against the database (#133 A2-12): for every one
 * of the 24 cases, the case's evidence is stored through the operations
 * capability (create, capture), read back as the stored snapshot, the
 * investigator turns it into a result, and the capability sends that to
 * `fn_operation_result` on the real stack, which accepts it. Then a handful
 * of mutated results show where the TypeScript schema and the database
 * agree, and which refusals only the database can make (a citation to
 * another operation's evidence, a pointer that names nothing, the outcome
 * rule's window zone), and every value of every closed list the schema holds
 * is run through the database's shape function.
 *
 * Each case's capture is the one the regeneration test rebuilds from its
 * pins, handed to the capability in place of its own `captureSiteDay` (as
 * operations.db.test.ts does for a refusal), so what the database stores is
 * that case's snapshot, in the window creation recorded for the case's
 * microgrid, which carries the case's stored time zone. Everything after the
 * capture is real: the composer, the write functions, the stored jsonb.
 *
 * Requires a running local Supabase (same harness as rls.test.ts);
 * `SKIP_RLS_TESTS=1` skips it.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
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
import { CASE_NOW } from "@/lib/metering/__tests__/investigation-cases.capture";
import { CASES, CASE_VARIANTS, type CaseId } from "@/lib/metering/__tests__/investigation-cases.pins";
import { MeteringCapability } from "@/lib/metering/capability";
import { siteDayEvidenceSchema } from "@/lib/metering/site-day-evidence";
import { OPERATIONS_PLUGIN_NAME, OPERATIONS_PLUGIN_VERSION } from "@/lib/plugins/bundled";
import { resetMgmRuntimeForTests } from "@/lib/runtime/root";
import { composeOperations } from "../../compose";
import type { OperationsCapabilityContract, OperationsResult } from "../../repository";
import {
  RESULT_CATEGORIES,
  RESULT_CONFIRM_BY,
  RESULT_ESCALATE_TO,
  RESULT_HYPOTHESES,
  RESULT_HYPOTHESIS_CATEGORY,
  RESULT_OUTCOMES,
  siteDayResultProblem,
} from "../../site-day-result";
import { investigate, type EvidenceRecord } from "../index";
import { captureAllCases, type CapturedCase } from "./case-evidence";

const ORG = "0c5b0000-0000-4000-8000-00000000000a";
const COMMUNITY = "0c5b0000-0000-4000-8001-00000000000a";
const microgridOf = (id: CaseId) => `0c5b0000-0000-4000-8002-0000000000${id.slice(1)}`;

const STAMP = Date.now();
const EMAIL = `investigator-db-mgr-${STAMP}@test.local`;

let manager: TestUser;
let cases: Record<CaseId, CapturedCase>;

beforeAll(async () => {
  if (shouldSkip()) return;
  await assertEnvironmentReady();
  // The same environment operations.db.test.ts sets up, for the same reasons:
  // the root loads its platform plugins on the first composition, and the
  // provider registry reads these names.
  vi.stubEnv("MGM_METERING_FIXTURES", "1");
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", await mintServiceRoleJwt());
  vi.stubEnv("MGM_PUBLIC_SUPABASE_URL", LOCAL_SUPABASE_URL);
  vi.stubEnv("SUPABASE_INTERNAL_URL", "");
  for (const name of ["MGM_OPENEMS_MICROGRID_ID", "MGM_OPENEMS_URL", "MGM_OPENEMS_USERNAME", "MGM_OPENEMS_PASSWORD"]) {
    vi.stubEnv(name, "");
  }
  vi.stubEnv("OPENEMS_KEYCLOAK_TOKEN_URLS", "");
  await cleanupTestData({ orgIds: [ORG], userEmails: [EMAIL] });

  const svc = await serviceClient();
  const insert = async (table: string, rows: Record<string, unknown> | Record<string, unknown>[]) => {
    const { error } = await svc.from(table).insert(rows as never);
    if (error) throw new Error(`[investigator.db] ${table}: ${error.message}`);
  };
  await insert("organizations", { id: ORG, name: "Investigator DB Org" });
  await insert("communities", { id: COMMUNITY, org_id: ORG, name: "Community" });
  // One microgrid per case, with the case's stored zone (§ 1: 'Not/AZone' is stored as text and read as a UTC fallback).
  await insert(
    "microgrids",
    CASES.map((c) => ({
      id: microgridOf(c.id),
      community_id: COMMUNITY,
      name: `Case ${c.id}`,
      currency: "UGX",
      timezone: CASE_VARIANTS[c.microgrid].zone,
    }))
  );
  const { error } = await svc
    .from("mgm_plugins")
    .upsert(
      { org_id: ORG, plugin_name: OPERATIONS_PLUGIN_NAME, version: OPERATIONS_PLUGIN_VERSION, enabled: true },
      { onConflict: "org_id,plugin_name" }
    );
  if (error) throw new Error(`[investigator.db] mgm_plugins: ${error.message}`);
  manager = await createTestUser({ email: EMAIL, role: "org_manager", scopeId: ORG });

  // The cases are captured with the clock where the regeneration test has it,
  // and the real clock comes back before anything touches the database.
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(CASE_NOW);
  try {
    cases = await captureAllCases();
  } finally {
    vi.useRealTimers();
  }
}, 120_000);

afterAll(async () => {
  if (shouldSkip()) return;
  vi.unstubAllEnvs();
  await resetMgmRuntimeForTests();
  await cleanupTestData({ orgIds: [ORG], userEmails: [EMAIL] });
}, 120_000);

afterEach(() => {
  if (shouldSkip()) return;
  vi.restoreAllMocks();
});

type Ops = OperationsCapabilityContract;

/** One request: compose with the manager's client, run `fn`, dispose. */
async function step<T>(fn: (ops: Ops) => Promise<T>): Promise<T> {
  const composed = await composeOperations({ supabase: manager.client, organizationId: ORG });
  if (!composed.ok) throw new Error(`composeOperations: ${composed.status} ${composed.code}`);
  try {
    return await fn(composed.data.operations);
  } finally {
    await composed.data.dispose();
  }
}

function must<T>(result: OperationsResult<T>): T {
  if (!result.ok) throw new Error(`step refused: ${result.status} ${result.code} ${result.message}`);
  return result.data;
}

/** Creates the case's investigation and stores the case's capture in it, through the capability. Returns what the database holds. */
async function storeCase(id: CaseId): Promise<{ operationId: string; records: EvidenceRecord[] }> {
  const { c, capture } = cases[id];
  const op = await step(async (ops) => must(await ops.createInvestigation({ microgrid_id: microgridOf(id), date: c.date })));
  vi.spyOn(MeteringCapability.prototype, "captureSiteDay").mockResolvedValueOnce(capture);
  const stored = must(await step((ops) => ops.captureEvidence(op.id)));
  expect(stored).toMatchObject({ disposition: "stored", evidence: { outcome: capture.outcome } });
  const detail = await step(async (ops) => must(await ops.getInvestigation(op.id)));
  const records = detail.evidence.map((e) => {
    if (!e.snapshot) throw new Error(`${id}'s stored snapshot does not parse`);
    return { id: e.id, snapshot: e.snapshot };
  });
  expect(records).toHaveLength(1);
  return { operationId: op.id, records };
}

const desc = describe.skipIf(shouldSkip());

desc("every case: stored, investigated, and the result accepted by the database", () => {
  it.each(CASES.map((c) => c.id))("%s", async (id) => {
    const { operationId, records } = await storeCase(id);

    // What was stored is the case's snapshot.
    expect(siteDayEvidenceSchema.safeParse(records[0].snapshot).success).toBe(true);
    expect(records[0].snapshot).toEqual(JSON.parse(JSON.stringify(cases[id].snapshot)));

    const result = investigate(records);
    expect(siteDayResultProblem(result)).toBeNull();
    // The same answer as from the snapshot in memory, with the database's id for the record.
    const memory = JSON.stringify(investigate(cases[id].records)).replaceAll(cases[id].records[0].id, records[0].id);
    expect(JSON.stringify(result)).toBe(memory);

    const completed = must(await step((ops) => ops.writeResult(operationId, result)));
    expect(completed).toMatchObject({ id: operationId, status: "completed", failureCode: null });
    expect(completed.result).toEqual(result);
  }, 120_000);
});

desc("the TypeScript schema and the database agree on what is refused", () => {
  type Edit = (result: Record<string, any>, ctx: { other: string; own: string }) => void; // eslint-disable-line @typescript-eslint/no-explicit-any -- a document edited as plain JSON

  const mutations: [name: string, edit: Edit, schema: "refuses" | "accepts", database: string][] = [
    ["a citation to another operation's evidence", (r, { other }) => { r.findings[0].cites = [`${other}#/items/summary`]; }, "accepts", "result_citation_invalid: citation_evidence"],
    ["a citation that names nothing", (r, { own }) => { r.findings[0].cites = [`${own}#/items/nope`]; }, "accepts", "result_citation_invalid: citation_pointer"],
    ["a hypothesis code outside the list", (r) => { r.hypotheses[0].code = "ghosts"; }, "refuses", "result_shape_invalid: hypothesis_code"],
    ["an escalation without a role", (r) => { r.escalateTo = null; }, "refuses", "result_shape_invalid: outcome_escalation"],
    ["a role on a result that is not an escalation", (r) => { r.outcome = "evidence_limited"; }, "refuses", "result_shape_invalid: outcome_escalation"],
    ["a hypothesis explaining a finding of another category", (r) => { r.findings[0].cat = "no_data"; }, "refuses", "result_shape_invalid: hypothesis_finding"],
    ["a category outside the list", (r) => { r.findings[0].cat = "weather"; r.hypotheses = []; }, "refuses", "result_shape_invalid: finding_cat"],
    ["a key outside the form", (r) => { r.note = "the meter broke"; }, "refuses", "result_shape_invalid: top_keys"],
    ["21 citations in one list", (r) => { r.findings[0].cites = Array(21).fill(r.findings[0].cites[0]); }, "refuses", "result_too_large"],
  ];

  it("a result the investigator wrote is accepted, and each mutation of it is refused by the database, and by the schema where it can tell", async () => {
    const { operationId, records } = await storeCase("C17");
    const other = await storeCase("C04");
    const good = investigate(records);
    expect(good.outcome).toBe("escalation");
    const rpc = (result: unknown) =>
      manager.client.rpc("fn_operation_result", { _operation_id: operationId, _result: result as never });

    for (const [name, edit, schema, database] of mutations) {
      const mutated = JSON.parse(JSON.stringify(good)) as Record<string, unknown>;
      edit(mutated, { other: other.records[0].id, own: records[0].id });
      const problem = siteDayResultProblem(mutated);
      if (schema === "refuses") expect(problem, `${name}: the schema`).not.toBeNull();
      else expect(problem, `${name}: the schema`).toBeNull();
      const refused = await rpc(mutated);
      expect(refused.error, `${name}: the database`).not.toBeNull();
      expect(refused.error?.message, name).toContain(database);
    }

    // Each refusal left the investigation running, and the good result completes it.
    const running = await step(async (ops) => must(await ops.getInvestigation(operationId)));
    expect(running.investigation.status).toBe("running");
    expect((await rpc(good)).error).toBeNull();
  }, 120_000);

  it("the outcome rule's window zone is the database's alone: the schema accepts a limited outcome with nothing limiting it", async () => {
    const { operationId, records } = await storeCase("C04");
    const answered = investigate(records);
    expect(answered.outcome).toBe("answered");
    const limited = { ...answered, outcome: "evidence_limited" };
    expect(siteDayResultProblem(limited)).toBeNull();
    const refused = await manager.client.rpc("fn_operation_result", { _operation_id: operationId, _result: limited as never });
    expect(refused.error?.message).toContain("result_shape_invalid: outcome_limited");
  }, 120_000);
});

desc("every value of the schema's closed lists goes through the database's shape function", () => {
  const cite = "00000000-0000-4000-8000-00000000e101#/items/summary";
  const result = (over: Record<string, unknown> = {}) => ({
    schema: "site-day-result/1",
    outcome: "answered",
    escalateTo: null,
    findings: [{ cat: "no_data", cites: [cite] }],
    hypotheses: [],
    unavailable: [],
    ...over,
  });
  const finding = (cat: string) => ({ findings: [{ cat, cites: [cite] }] });
  const hypothesis = (code: string, confirmBy = "field_check") => ({
    hypotheses: [{ code, finding: 0, supports: [cite], against: [], confirmBy }],
  });

  const probes: [label: string, doc: unknown, expected: string | null][] = [
    ...RESULT_CATEGORIES.map((cat): [string, unknown, string | null] => [`category ${cat}`, result(finding(cat)), null]),
    ["category outside the list", result(finding("weather")), "finding_cat"],
    ...RESULT_OUTCOMES.map((outcome): [string, unknown, string | null] => [`outcome ${outcome}`, result({ outcome }), null]),
    ["outcome outside the list", result({ outcome: "fine" }), "outcome"],
    ...[null, ...RESULT_ESCALATE_TO].map((role): [string, unknown, string | null] => [`role ${role}`, result({ escalateTo: role }), null]),
    ["role outside the list", result({ escalateTo: "plumber" }), "escalate_to"],
    ...RESULT_CONFIRM_BY.map((by): [string, unknown, string | null] => [
      `confirmBy ${by}`,
      result({ ...finding("no_data"), ...hypothesis("gateway_or_link_down", by) }),
      null,
    ]),
    ["confirmBy outside the list", result({ ...finding("no_data"), ...hypothesis("gateway_or_link_down", "prayer") }), "hypothesis_confirm_by"],
    ...RESULT_HYPOTHESES.flatMap((code): [string, unknown, string | null][] => {
      const category = RESULT_HYPOTHESIS_CATEGORY[code];
      const wrong = RESULT_CATEGORIES.find((cat) => cat !== category && !Object.values(RESULT_HYPOTHESIS_CATEGORY).includes(cat as never))!;
      return [
        [`code ${code} on ${category}`, result({ ...finding(category), ...hypothesis(code) }), null],
        [`code ${code} on ${wrong}`, result({ ...finding(wrong), ...hypothesis(code) }), "hypothesis_finding"],
      ];
    }),
    ["code outside the list", result({ ...finding("no_data"), ...hypothesis("ghosts") }), "hypothesis_code"],
    ["another schema name", result({ schema: "site-day-result/2" }), "schema"],
  ];

  it("accepts each listed value, on the category the schema gives it, and refuses what is not on a list", () => {
    const values = probes
      .map(([, doc], i) => `('${i}', '${JSON.stringify(doc).replaceAll("'", "''")}'::jsonb)`)
      .join(",\n");
    const answer = runAsDatabaseOwner(
      `SELECT t.n::int AS n, public.fn_operation_result_shape_error(t.doc) AS err FROM (VALUES ${values}) AS t(n, doc) ORDER BY t.n::int`
    );
    if (!answer.ok) throw new Error(`[investigator.db] owner query failed: ${answer.output}`);
    const rows = JSON.parse(answer.stdout) as { n: number; err: string | null }[];
    expect(rows).toHaveLength(probes.length);
    expect(rows.map((row) => [probes[row.n][0], row.err])).toEqual(probes.map(([label, , expected]) => [label, expected]));
  });
});
