import { describe, expect, it, vi } from "vitest";
import {
  buildRefusedSiteDaySnapshot,
  siteDayEvidenceSchema,
  siteDayRefusal,
  type SiteDayCapture,
} from "@/lib/metering/site-day-evidence";
import type { Operation, OperationAgentRun, OperationCaptureResult, OperationEvidence } from "@/lib/types/domain";
import { OperationsCapability, type SiteDayCapturer } from "../capability";
import { OPERATIONS_DISABLED_MESSAGE } from "../errors";
import type { OperationsRepository, RepositoryOutcome } from "../repository";

const ORG = "550e8400-e29b-41d4-a716-446655440000";
const OTHER_ORG = "550e8400-e29b-41d4-a716-4466554400ff";
const MICROGRID = "550e8400-e29b-41d4-a716-446655440002";
const OP = "550e8400-e29b-41d4-a716-446655440010";
const KEY = "550e8400-e29b-41d4-a716-4466554400aa";
const OTHER_KEY = "550e8400-e29b-41d4-a716-4466554400ab";
const EVIDENCE = "550e8400-e29b-41d4-a716-4466554400e1";
const RUN = "550e8400-e29b-41d4-a716-4466554400b1";
const USER = "user-1";

/** Noon UTC on 2026-11-11: it is the 11th in Kampala (+3) and in UTC. */
const NOW = Date.parse("2026-11-11T12:00:00Z");

const operation = (over: Partial<Operation> = {}): Operation => ({
  id: OP,
  microgrid_id: MICROGRID,
  org_id: ORG,
  window_date: "2026-11-10",
  window_tz: "Africa/Kampala",
  window_zone: "microgrid",
  status: "running",
  failure_code: null,
  result: null,
  result_size: null,
  created_by: USER,
  created_at: "2026-11-11T08:00:00Z",
  ended_by: null,
  ended_at: null,
  ...over,
});

const agentRun = (over: Partial<OperationAgentRun> = {}): OperationAgentRun =>
  ({
    id: RUN,
    operation_id: OP,
    status: "running",
    started_at: "2026-11-11T08:30:00Z",
    ...over,
  }) as OperationAgentRun;

const IDENTITY = { harnessId: "double", harnessVersion: "1", modelConfigId: "double-config" };
const FIGURES = {
  status: "completed",
  steps: 1,
  toolCalls: 1,
  inputTokens: 10,
  outputTokens: 5,
  costMicro: 0,
  latencyMs: 100,
  trace: [],
} as const;

const ok = <T>(data: T): RepositoryOutcome<T> => ({ data, error: null });
const refused = (details: string, code: string, message = `${details}: text`): RepositoryOutcome<never> => ({
  data: null,
  error: { code, details, message },
});

function repo(over: Partial<OperationsRepository> = {}): OperationsRepository & { [K in keyof OperationsRepository]: ReturnType<typeof vi.fn> } {
  return {
    isPluginEnabled: vi.fn(async () => true),
    getMicrogridOrganization: vi.fn(async () => ({ microgridId: MICROGRID, orgId: ORG })),
    getMicrogridTimezone: vi.fn(async () => "Africa/Kampala"),
    getOperation: vi.fn(async () => operation()),
    getEvidenceSummaries: vi.fn(async () => []),
    getEvidence: vi.fn(async () => []),
    listOperations: vi.fn(async () => [operation()]),
    createOperation: vi.fn(async (input) =>
      ok(operation({ window_date: input.windowDate, window_tz: input.windowTz, window_zone: input.windowZone }))
    ),
    captureEvidence: vi.fn(async () => ok(captured("stored"))),
    recordResult: vi.fn(async () => ok(operation({ status: "completed", result: { schema: "site-day-result/1" }, result_size: 40 }))),
    transition: vi.fn(async (_id, to, failure) => ok(operation({ status: to, failure_code: failure }))),
    reserveAgentRun: vi.fn(async () => ok(agentRun())),
    finishAgentRun: vi.fn(async (input) => ok(agentRun({ status: input.status }))),
    ...over,
  } as never;
}

function captured(
  disposition: OperationCaptureResult["disposition"],
  over: Partial<OperationCaptureResult> = {}
): OperationCaptureResult {
  return {
    disposition,
    evidence_id: EVIDENCE,
    evidence_outcome: "read",
    evidence_size: 1000,
    operation_status: "running",
    failure_code: null,
    ...over,
  };
}

const refusedSnapshot = (status = 503, code = "METERING_UNAVAILABLE") => {
  const refusal = siteDayRefusal(status, code);
  if (refusal.kind !== "evidence") throw new Error("not evidence");
  return buildRefusedSiteDaySnapshot({
    date: "2026-11-10",
    zone: { tz: "Africa/Kampala", zone: "microgrid" },
    provider: "synthetic",
    sources: null,
    refusal,
  });
};

const readCapture = (over: Record<string, unknown> = {}): Extract<SiteDayCapture, { outcome: "read" }> =>
  ({
    outcome: "read",
    snapshot: { schema: "site-day-evidence/1", window: { date: "2026-11-10" } },
    zoneRead: { tz: "Africa/Kampala", zone: "microgrid" },
    endedBeforeDay: false,
    day: {},
    ...over,
  }) as never;

function metering(capture: SiteDayCapture | (() => Promise<SiteDayCapture>) = readCapture()) {
  return {
    captureSiteDay: vi.fn(async () => (typeof capture === "function" ? capture() : capture)),
  } satisfies SiteDayCapturer & Record<string, unknown>;
}

function make(
  repository = repo(),
  meter = metering(),
  options: { active?: () => boolean; now?: () => number; newAttemptKey?: () => string } = {}
) {
  const capability = new OperationsCapability(
    repository,
    { organizationId: ORG, userId: USER, roles: [] },
    meter,
    options.active ?? (() => true),
    { now: options.now ?? (() => NOW), newAttemptKey: options.newAttemptKey ?? (() => KEY) }
  );
  return { capability, repository, meter };
}

describe("createInvestigation", () => {
  it("creates the operation in the microgrid's stored zone for a finished day", async () => {
    const { capability, repository } = make();
    const result = await capability.createInvestigation({ microgrid_id: MICROGRID, date: "2026-11-10" });
    expect(repository.createOperation).toHaveBeenCalledWith({
      microgridId: MICROGRID,
      windowDate: "2026-11-10",
      windowTz: "Africa/Kampala",
      windowZone: "microgrid",
    });
    expect(result).toEqual({
      ok: true,
      data: expect.objectContaining({
        id: OP,
        microgridId: MICROGRID,
        organizationId: ORG,
        windowDate: "2026-11-10",
        windowTz: "Africa/Kampala",
        windowZone: "microgrid",
        status: "running",
        failureCode: null,
      }),
    });
  });

  it("returns no staff user id", async () => {
    const { capability } = make();
    const result = await capability.createInvestigation({ microgrid_id: MICROGRID, date: "2026-11-10" });
    if (!result.ok) throw new Error("expected ok");
    expect(JSON.stringify(result.data)).not.toContain(USER);
    expect(Object.keys(result.data)).not.toContain("created_by");
  });

  it.each([
    ["no stored zone", null],
    ["a zone validateTimezone refuses by shape", "UTC+3"],
    ["a zone Intl does not know", "Not/AZone"],
    ["an empty zone", ""],
  ])("falls back to UTC for %s, as openSiteQuery does", async (_name, stored) => {
    const { capability, repository } = make(repo({ getMicrogridTimezone: vi.fn(async () => stored) }));
    await capability.createInvestigation({ microgrid_id: MICROGRID, date: "2026-11-10" });
    expect(repository.createOperation).toHaveBeenCalledWith(
      expect.objectContaining({ windowTz: "UTC", windowZone: "fallback" })
    );
  });

  it("keeps a stored UTC zone as the microgrid's own", async () => {
    const { capability, repository } = make(repo({ getMicrogridTimezone: vi.fn(async () => "UTC") }));
    await capability.createInvestigation({ microgrid_id: MICROGRID, date: "2026-11-10" });
    expect(repository.createOperation).toHaveBeenCalledWith(
      expect.objectContaining({ windowTz: "UTC", windowZone: "microgrid" })
    );
  });

  it("judges the day in the microgrid's zone, not the server's", async () => {
    // 22:00 UTC on the 10th is already the 11th in Kampala (+3): the 10th has ended there.
    const lateEvening = Date.parse("2026-11-10T22:00:00Z");
    const kampala = make(repo(), metering(), { now: () => lateEvening });
    expect(await kampala.capability.createInvestigation({ microgrid_id: MICROGRID, date: "2026-11-10" })).toMatchObject({ ok: true });

    const utc = make(repo({ getMicrogridTimezone: vi.fn(async () => null) }), metering(), { now: () => lateEvening });
    expect(await utc.capability.createInvestigation({ microgrid_id: MICROGRID, date: "2026-11-10" })).toMatchObject({
      ok: false,
      status: 422,
      code: "window_not_closed",
      reason: "window_not_closed",
    });
    expect(utc.repository.createOperation).not.toHaveBeenCalled();
  });

  it.each(["2026-11-11", "2026-11-12", "2030-01-01"])("refuses %s, a day that has not ended, before the database is asked", async (date) => {
    const { capability, repository } = make();
    expect(await capability.createInvestigation({ microgrid_id: MICROGRID, date })).toMatchObject({
      ok: false,
      status: 422,
      code: "window_not_closed",
    });
    expect(repository.createOperation).not.toHaveBeenCalled();
  });

  it("refuses a failed zone read instead of falling back to UTC", async () => {
    const { capability, repository } = make(repo({ getMicrogridTimezone: vi.fn(async () => { throw new Error("db down"); }) }));
    expect(await capability.createInvestigation({ microgrid_id: MICROGRID, date: "2026-11-10" })).toMatchObject({
      ok: false,
      status: 503,
      code: "operations_timezone_unavailable",
      reason: "zone_unavailable",
    });
    expect(repository.createOperation).not.toHaveBeenCalled();
  });

  it("answers a failed microgrid lookup as unavailable, never as access refused or forbidden", async () => {
    const { capability } = make(repo({ getMicrogridOrganization: vi.fn(async () => { throw new Error("db down"); }) }));
    const result = await capability.createInvestigation({ microgrid_id: MICROGRID, date: "2026-11-10" });
    expect(result).toMatchObject({ ok: false, status: 503, code: "operations_unavailable" });
  });

  it.each([
    ["a microgrid the caller cannot see", null],
    ["another organization's microgrid", { microgridId: MICROGRID, orgId: OTHER_ORG }],
  ])("refuses %s as a scope mismatch, before reading its zone", async (_name, found) => {
    const { capability, repository } = make(repo({ getMicrogridOrganization: vi.fn(async () => found) }));
    expect(await capability.createInvestigation({ microgrid_id: MICROGRID, date: "2026-11-10" })).toMatchObject({
      ok: false,
      status: 403,
      code: "operations_scope_mismatch",
    });
    expect(repository.getMicrogridTimezone).not.toHaveBeenCalled();
    expect(repository.createOperation).not.toHaveBeenCalled();
  });

  it.each<[string, unknown, string, string | undefined]>([
    ["no query", undefined, "operations_invalid_query", undefined],
    ["an array", [], "operations_invalid_query", undefined],
    ["a malformed microgrid id", { microgrid_id: "x", date: "2026-11-10" }, "operations_invalid_microgrid_id", "microgrid_id"],
    ["no date", { microgrid_id: MICROGRID }, "operations_invalid_date", "date"],
    ["an impossible date", { microgrid_id: MICROGRID, date: "2026-02-30" }, "operations_invalid_date", "date"],
    ["a date with a time", { microgrid_id: MICROGRID, date: "2026-11-10T00:00" }, "operations_invalid_date", "date"],
  ])("refuses %s with 400", async (_name, query, code, field) => {
    const { capability, repository } = make();
    const result = await capability.createInvestigation(query);
    expect(result).toMatchObject({ ok: false, status: 400, code });
    if (field) expect(result).toMatchObject({ field });
    expect(repository.createOperation).not.toHaveBeenCalled();
  });

  it.each([
    ["operations_forbidden", "42501", 403],
    ["window_zone_stale", "22023", 409],
    ["window_too_early", "22023", 422],
    ["operation_running_limit", "55000", 409],
    ["operations_disabled", "55000", 409],
  ])("returns the database's %s refusal by its code", async (details, sqlstate, status) => {
    const { capability } = make(repo({ createOperation: vi.fn(async () => refused(details, sqlstate)) }));
    expect(await capability.createInvestigation({ microgrid_id: MICROGRID, date: "2026-11-10" })).toMatchObject({
      ok: false,
      status,
      code: details,
    });
  });
});

describe("the plugin gate", () => {
  const WRITES: [string, (c: OperationsCapability) => Promise<unknown>][] = [
    ["createInvestigation", (c) => c.createInvestigation({ microgrid_id: MICROGRID, date: "2026-11-10" })],
    ["captureEvidence", (c) => c.captureEvidence(OP)],
    ["writeResult", (c) => c.writeResult(OP, {})],
    ["cancelInvestigation", (c) => c.cancelInvestigation(OP)],
    ["reserveAssistantRun", (c) => c.reserveAssistantRun(OP, IDENTITY)],
    ["finishAssistantRun", (c) => c.finishAssistantRun(RUN, FIGURES)],
  ];

  it.each(WRITES)("%s refuses while the plugin is off, before reading or writing anything", async (_name, step) => {
    const { capability, repository, meter } = make(repo({ isPluginEnabled: vi.fn(async () => false) }));
    expect(await step(capability)).toEqual({
      ok: false,
      status: 409,
      code: "operations_disabled",
      message: OPERATIONS_DISABLED_MESSAGE,
    });
    expect(repository.isPluginEnabled).toHaveBeenCalledWith(ORG);
    for (const name of [
      "getOperation",
      "getMicrogridOrganization",
      "createOperation",
      "captureEvidence",
      "recordResult",
      "transition",
      "reserveAgentRun",
      "finishAgentRun",
    ] as const) {
      expect(repository[name], name).not.toHaveBeenCalled();
    }
    expect(meter.captureSiteDay).not.toHaveBeenCalled();
  });

  it.each(WRITES)("%s answers 503, never 409, when the plugin's state cannot be read", async (_name, step) => {
    const { capability, repository, meter } = make(repo({ isPluginEnabled: vi.fn(async () => { throw new Error("db down"); }) }));
    expect(await step(capability)).toMatchObject({ ok: false, status: 503, code: "operations_gate_unavailable" });
    expect(repository.transition).not.toHaveBeenCalled();
    expect(repository.createOperation).not.toHaveBeenCalled();
    expect(repository.reserveAgentRun).not.toHaveBeenCalled();
    expect(repository.finishAgentRun).not.toHaveBeenCalled();
    expect(meter.captureSiteDay).not.toHaveBeenCalled();
  });

  it("asks nothing of the plugin to read: stored investigations stay readable while it is off", async () => {
    const { capability, repository } = make(repo({ isPluginEnabled: vi.fn(async () => false) }));
    expect(await capability.getInvestigation(OP)).toMatchObject({ ok: true });
    expect(await capability.listInvestigations(MICROGRID)).toMatchObject({ ok: true });
    expect(repository.isPluginEnabled).not.toHaveBeenCalled();
  });

  it.each([
    ...WRITES,
    ["getInvestigation", (c: OperationsCapability) => c.getInvestigation(OP)] as const,
    ["listInvestigations", (c: OperationsCapability) => c.listInvestigations(MICROGRID)] as const,
  ])("%s refuses once the composition is disposed", async (_name, step) => {
    const { capability, repository } = make(repo(), metering(), { active: () => false });
    expect(await step(capability)).toMatchObject({ ok: false, status: 500, code: "operations_composition_disposed" });
    expect(repository.isPluginEnabled).not.toHaveBeenCalled();
  });
});

describe("the assistant's run record", () => {
  it("reserves a run for a running operation under the identity it is given", async () => {
    const { capability, repository } = make();
    expect(await capability.reserveAssistantRun(OP, IDENTITY)).toEqual({
      ok: true,
      data: { id: RUN, operationId: OP, status: "running", startedAt: "2026-11-11T08:30:00Z" },
    });
    expect(repository.reserveAgentRun).toHaveBeenCalledWith({ operationId: OP, ...IDENTITY });
  });

  it("does not reserve a run for an operation that is not running", async () => {
    const { capability, repository } = make(repo({ getOperation: vi.fn(async () => operation({ status: "completed" })) }));
    expect(await capability.reserveAssistantRun(OP, IDENTITY)).toMatchObject({ ok: false, status: 409, code: "operation_not_running" });
    expect(repository.reserveAgentRun).not.toHaveBeenCalled();
  });

  it("returns the database's refusal of a second run by its code", async () => {
    const { capability } = make(repo({ reserveAgentRun: vi.fn(async () => refused("agent_run_exists", "55000")) }));
    expect(await capability.reserveAssistantRun(OP, IDENTITY)).toMatchObject({ ok: false, status: 409, code: "agent_run_exists" });
  });

  it("finishes the run with the figures it is given", async () => {
    const { capability, repository } = make();
    expect(await capability.finishAssistantRun(RUN, { ...FIGURES, status: "stopped_budget" })).toMatchObject({
      ok: true,
      data: { id: RUN, status: "stopped_budget" },
    });
    expect(repository.finishAgentRun).toHaveBeenCalledWith({ runId: RUN, ...FIGURES, status: "stopped_budget" });
  });

  it("refuses a malformed run id before it asks the database", async () => {
    const { capability, repository } = make();
    expect(await capability.finishAssistantRun("nope", FIGURES)).toMatchObject({
      ok: false,
      status: 400,
      code: "operations_invalid_run_id",
      field: "run_id",
    });
    expect(repository.finishAgentRun).not.toHaveBeenCalled();
  });
});

describe("captureEvidence", () => {
  it("reads the operation's day in its window and stores the snapshot under the attempt key", async () => {
    const meter = metering();
    const { capability, repository } = make(repo(), meter);
    const result = await capability.captureEvidence(OP, { attemptKey: KEY });
    expect(meter.captureSiteDay).toHaveBeenCalledWith(
      { microgrid_id: MICROGRID, date: "2026-11-10" },
      { date: "2026-11-10", tz: "Africa/Kampala", zone: "microgrid" }
    );
    expect(repository.captureEvidence).toHaveBeenCalledWith({
      operationId: OP,
      attemptKey: KEY,
      outcome: "read",
      content: readCapture().snapshot,
    });
    expect(result).toEqual({
      ok: true,
      data: {
        disposition: "stored",
        evidence: { id: EVIDENCE, outcome: "read", size: 1000 },
        investigation: { status: "running", failureCode: null },
      },
    });
  });

  it("reads in the operation's fallback window, not the zone it would resolve now", async () => {
    const meter = metering();
    const { capability } = make(
      repo({ getOperation: vi.fn(async () => operation({ window_tz: "UTC", window_zone: "fallback" })) }),
      meter
    );
    await capability.captureEvidence(OP);
    expect(meter.captureSiteDay).toHaveBeenCalledWith(expect.anything(), { date: "2026-11-10", tz: "UTC", zone: "fallback" });
  });

  it("makes a new attempt key when none is passed, and lowercases one that is", async () => {
    const generated = make(repo(), metering(), { newAttemptKey: () => OTHER_KEY });
    await generated.capability.captureEvidence(OP);
    expect(generated.repository.captureEvidence).toHaveBeenCalledWith(expect.objectContaining({ attemptKey: OTHER_KEY }));

    const given = make();
    await given.capability.captureEvidence(OP, { attemptKey: KEY.toUpperCase() });
    expect(given.repository.captureEvidence).toHaveBeenCalledWith(expect.objectContaining({ attemptKey: KEY }));
  });

  it("refuses a malformed attempt key", async () => {
    const { capability, meter } = make();
    expect(await capability.captureEvidence(OP, { attemptKey: "x" })).toMatchObject({ ok: false, status: 400, code: "operations_invalid_attempt_key" });
    expect(meter.captureSiteDay).not.toHaveBeenCalled();
  });

  describe("a retry with a key that has a stored record (E4)", () => {
    const stored = { id: EVIDENCE, attempt_key: KEY, outcome: "refused" as const, size: 1100 };

    it.each([
      ["running", operation()],
      ["failed", operation({ status: "failed", failure_code: "no_successful_read" })],
      ["cancelled", operation({ status: "cancelled" })],
      ["completed", operation({ status: "completed" })],
    ])("returns the stored record without reading the provider, when the operation is %s", async (_name, op) => {
      const { capability, repository, meter } = make(
        repo({ getOperation: vi.fn(async () => op), getEvidenceSummaries: vi.fn(async () => [stored]) })
      );
      expect(await capability.captureEvidence(OP, { attemptKey: KEY })).toEqual({
        ok: true,
        data: {
          disposition: "repeated",
          evidence: { id: EVIDENCE, outcome: "refused", size: 1100 },
          investigation: { status: op.status, failureCode: op.failure_code },
        },
      });
      expect(meter.captureSiteDay).not.toHaveBeenCalled();
      expect(repository.captureEvidence).not.toHaveBeenCalled();
    });

    it("makes a new record under a different key", async () => {
      const { capability, repository } = make(repo({ getEvidenceSummaries: vi.fn(async () => [stored]) }));
      await capability.captureEvidence(OP, { attemptKey: OTHER_KEY });
      expect(repository.captureEvidence).toHaveBeenCalledWith(expect.objectContaining({ attemptKey: OTHER_KEY }));
    });
  });

  describe("what the database would refuse after the read, answered before it", () => {
    it.each([
      ["failed", operation({ status: "failed", failure_code: "expired" })],
      ["cancelled", operation({ status: "cancelled" })],
      ["completed", operation({ status: "completed" })],
    ])("refuses an operation that is %s without reading the provider", async (_name, op) => {
      const { capability, repository, meter } = make(repo({ getOperation: vi.fn(async () => op) }));
      expect(await capability.captureEvidence(OP)).toMatchObject({ ok: false, status: 409, code: "operation_not_running" });
      expect(meter.captureSiteDay).not.toHaveBeenCalled();
      expect(repository.captureEvidence).not.toHaveBeenCalled();
    });

    it("refuses once a successful read is stored", async () => {
      const { capability, meter } = make(
        repo({ getEvidenceSummaries: vi.fn(async () => [{ id: EVIDENCE, attempt_key: OTHER_KEY, outcome: "read" as const, size: 10 }]) })
      );
      expect(await capability.captureEvidence(OP)).toMatchObject({ ok: false, status: 409, code: "operation_read_captured" });
      expect(meter.captureSiteDay).not.toHaveBeenCalled();
    });

    it("refuses a fourth record", async () => {
      const three = ["a", "b", "c"].map((c, i) => ({ id: EVIDENCE, attempt_key: `550e8400-e29b-41d4-a716-4466554400b${i}`, outcome: "refused" as const, size: 10 + c.length }));
      const { capability, meter } = make(repo({ getEvidenceSummaries: vi.fn(async () => three) }));
      expect(await capability.captureEvidence(OP)).toMatchObject({ ok: false, status: 409, code: "operation_capture_limit" });
      expect(meter.captureSiteDay).not.toHaveBeenCalled();
    });
  });

  describe("every outcome of captureSiteDay (evidence § 6)", () => {
    it.each([
      [503, "METERING_UNAVAILABLE"],
      [502, "METERING_UNREADABLE_TIMESTAMPS"],
      [409, "metering_disabled"],
      [503, "metering_gate_unavailable"],
      [503, "metering_site_devices_unavailable"],
      [500, "metering_site_day_failed"],
      [500, "something_unknown"],
    ])("stores a refused read (%i %s) as evidence of outcome refused, and the operation stays as the database leaves it", async (status, code) => {
      const snapshot = refusedSnapshot(status, code);
      const { capability, repository } = make(
        repo({ captureEvidence: vi.fn(async () => ok(captured("stored", { evidence_outcome: "refused" }))) }),
        metering({ outcome: "refused", snapshot, zoneRead: null, refusal: { status, code } })
      );
      const result = await capability.captureEvidence(OP, { attemptKey: KEY });
      expect(repository.captureEvidence).toHaveBeenCalledWith({ operationId: OP, attemptKey: KEY, outcome: "refused", content: snapshot });
      expect(repository.transition).not.toHaveBeenCalled();
      expect(result).toMatchObject({ ok: true, data: { disposition: "stored", evidence: { outcome: "refused" } } });
    });

    it("reports the third refused record's no_successful_read as the stored answer's own status", async () => {
      const { capability } = make(
        repo({
          captureEvidence: vi.fn(async () =>
            ok(captured("stored", { evidence_outcome: "refused", operation_status: "failed", failure_code: "no_successful_read" }))
          ),
        }),
        metering({ outcome: "refused", snapshot: refusedSnapshot(), zoneRead: null, refusal: { status: 503, code: "METERING_UNAVAILABLE" } })
      );
      expect(await capability.captureEvidence(OP)).toMatchObject({
        ok: true,
        data: { disposition: "stored", investigation: { status: "failed", failureCode: "no_successful_read" } },
      });
    });

    it.each([
      [401, "metering_unauthenticated"],
      [403, "metering_forbidden"],
      [403, "metering_scope_mismatch"],
    ])("ends the operation failed with access_refused when metering refuses the person (%i %s), storing nothing (O4)", async (status, code) => {
      const { capability, repository } = make(repo(), metering({ outcome: "access_refused", status, code }));
      const result = await capability.captureEvidence(OP);
      expect(repository.transition).toHaveBeenCalledWith(OP, "failed", "access_refused");
      expect(repository.captureEvidence).not.toHaveBeenCalled();
      expect(result).toEqual({
        ok: true,
        data: { disposition: "operation_failed", investigation: { status: "failed", failureCode: "access_refused" } },
      });
    });

    it.each([
      [503, "metering_gate_unavailable"],
      [503, "metering_site_devices_unavailable"],
      [500, "metering_composition_failed"],
      [409, "metering_disabled"],
    ])("never records %i %s as access_refused, even if it arrived as that outcome", async (status, code) => {
      const { capability, repository } = make(repo(), metering({ outcome: "access_refused", status, code }));
      const result = await capability.captureEvidence(OP);
      expect(result).toMatchObject({ ok: false, code: "operations_unavailable" });
      expect(repository.transition).not.toHaveBeenCalled();
      expect(repository.captureEvidence).not.toHaveBeenCalled();
    });

    it("records nothing when the function refuses the person too, leaving the operation running", async () => {
      const { capability } = make(
        repo({ transition: vi.fn(async () => refused("operations_forbidden", "42501")) }),
        metering({ outcome: "access_refused", status: 403, code: "metering_forbidden" })
      );
      expect(await capability.captureEvidence(OP)).toMatchObject({ ok: false, status: 403, code: "operations_forbidden" });
    });

    it("stores nothing for a read that ended before the day did, and changes nothing (waiting)", async () => {
      const { capability, repository } = make(repo(), metering(readCapture({ endedBeforeDay: true })));
      expect(await capability.captureEvidence(OP)).toEqual({
        ok: true,
        data: { disposition: "waiting", investigation: { status: "running", failureCode: null } },
      });
      expect(repository.captureEvidence).not.toHaveBeenCalled();
      expect(repository.transition).not.toHaveBeenCalled();
    });

    it.each([
      ["window_changed"],
      ["evidence_too_large"],
      ["evidence_budget_full"],
    ] as const)("returns the function's own %s ending as a disposition, not a failure", async (failureCode) => {
      const { capability } = make(
        repo({
          captureEvidence: vi.fn(async () =>
            ok<OperationCaptureResult>({ disposition: "operation_failed", evidence_id: null, evidence_outcome: null, evidence_size: null, operation_status: "failed", failure_code: failureCode })
          ),
        })
      );
      expect(await capability.captureEvidence(OP)).toEqual({
        ok: true,
        data: { disposition: "operation_failed", investigation: { status: "failed", failureCode } },
      });
    });

    it("passes a read in another zone on as it is: the function compares zones and ends the operation (O2)", async () => {
      const other = readCapture({ zoneRead: { tz: "UTC", zone: "fallback" } });
      const { capability, repository } = make(repo(), metering(other));
      await capability.captureEvidence(OP);
      expect(repository.captureEvidence).toHaveBeenCalledWith(expect.objectContaining({ content: readCapture().snapshot }));
    });

    it.each([
      ["another zone", { tz: "America/New_York", zone: "microgrid" as const }],
      ["the other zone value", { tz: "Africa/Kampala", zone: "fallback" as const }],
    ])("does not wait on a read that ended before the day did in %s: it sends a refused snapshot in the zone read, for the function to end window_changed (O2)", async (_name, zoneRead) => {
      const partial = readCapture({ zoneRead, endedBeforeDay: true });
      const { capability, repository } = make(repo(), metering(partial));
      const result = await capability.captureEvidence(OP, { attemptKey: KEY });
      expect(result).not.toMatchObject({ ok: true, data: { disposition: "waiting" } });
      expect(repository.captureEvidence).toHaveBeenCalledTimes(1);
      const call = vi.mocked(repository.captureEvidence).mock.calls[0][0];
      expect(call).toMatchObject({ operationId: OP, attemptKey: KEY, outcome: "refused" });
      expect(call.content.window).toMatchObject({ date: "2026-11-10", tz: zoneRead.tz, zone: zoneRead.zone });
      expect(call.content.window).not.toHaveProperty("bins");
      expect(siteDayEvidenceSchema.safeParse(call.content).success).toBe(true);
    });

    it("still waits on a read that ended before the day did in the operation's own zone", async () => {
      const { capability, repository } = make(repo(), metering(readCapture({ endedBeforeDay: true })));
      expect(await capability.captureEvidence(OP)).toMatchObject({ ok: true, data: { disposition: "waiting" } });
      expect(repository.captureEvidence).not.toHaveBeenCalled();
    });

    it("answers a throw from captureSiteDay as a defect, storing nothing", async () => {
      const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
      try {
        const { capability, repository } = make(repo(), metering(async () => { throw new Error("a message that must not be logged"); }));
        expect(await capability.captureEvidence(OP)).toMatchObject({ ok: false, status: 500, code: "operations_capture_failed", reason: "internal_error" });
        expect(repository.captureEvidence).not.toHaveBeenCalled();
        expect(JSON.stringify(error.mock.calls)).not.toContain("a message that must not be logged");
      } finally {
        error.mockRestore();
      }
    });
  });

  describe("a second tab (E3): the function's refusal is the answer", () => {
    it.each([
      ["operation_not_running", "55000", 409],
      ["operation_read_captured", "55000", 409],
      ["operation_capture_limit", "55000", 409],
      ["operations_disabled", "55000", 409],
      ["operations_forbidden", "42501", 403],
    ])("returns %s", async (details, sqlstate, status) => {
      const { capability } = make(repo({ captureEvidence: vi.fn(async () => refused(details, sqlstate)) }));
      expect(await capability.captureEvidence(OP)).toMatchObject({ ok: false, status, code: details });
    });

    it("answers a lock that was held too long as busy (409), not as a fault", async () => {
      const { capability } = make(
        repo({ captureEvidence: vi.fn(async () => ({ data: null, error: { code: "55P03", message: "lock timeout" } })) })
      );
      expect(await capability.captureEvidence(OP)).toMatchObject({ ok: false, status: 409, code: "operation_busy" });
    });

    it("names the shape check the function failed, as MGM's defect with the operation unchanged", async () => {
      const { capability } = make(
        repo({ captureEvidence: vi.fn(async () => refused("evidence_shape_invalid", "22023", "evidence_shape_invalid: window_t0")) })
      );
      expect(await capability.captureEvidence(OP)).toMatchObject({ ok: false, status: 500, code: "evidence_shape_invalid", reason: "window_t0" });
    });

    it("answers an answer with a null where it must hold a value as unavailable", async () => {
      const { capability } = make(repo({ captureEvidence: vi.fn(async () => ok(captured("stored", { evidence_id: null }))) }));
      expect(await capability.captureEvidence(OP)).toMatchObject({ ok: false, code: "operations_unavailable" });
    });
  });

  describe("the operation it acts on", () => {
    it("is not found when the caller cannot see it", async () => {
      const { capability, meter } = make(repo({ getOperation: vi.fn(async () => null) }));
      expect(await capability.captureEvidence(OP)).toMatchObject({ ok: false, status: 404, code: "operations_not_found" });
      expect(meter.captureSiteDay).not.toHaveBeenCalled();
    });

    it("is refused as a scope mismatch when it belongs to another organization (a super admin sees it)", async () => {
      const { capability, repository, meter } = make(repo({ getOperation: vi.fn(async () => operation({ org_id: OTHER_ORG })) }));
      expect(await capability.captureEvidence(OP)).toMatchObject({ ok: false, status: 403, code: "operations_scope_mismatch" });
      expect(meter.captureSiteDay).not.toHaveBeenCalled();
      expect(repository.captureEvidence).not.toHaveBeenCalled();
    });

    it("is unavailable, not missing, when its read fails", async () => {
      const { capability } = make(repo({ getOperation: vi.fn(async () => { throw new Error("db down"); }) }));
      expect(await capability.captureEvidence(OP)).toMatchObject({ ok: false, status: 503, code: "operations_unavailable" });
    });

    it("is unavailable when the evidence read fails", async () => {
      const { capability, meter } = make(repo({ getEvidenceSummaries: vi.fn(async () => { throw new Error("db down"); }) }));
      expect(await capability.captureEvidence(OP)).toMatchObject({ ok: false, status: 503, code: "operations_unavailable" });
      expect(meter.captureSiteDay).not.toHaveBeenCalled();
    });

    it("must be a uuid", async () => {
      const { capability, repository } = make();
      expect(await capability.captureEvidence("nope")).toMatchObject({ ok: false, status: 400, code: "operations_invalid_operation_id", field: "operation_id" });
      expect(repository.getOperation).not.toHaveBeenCalled();
    });
  });
});

describe("writeResult", () => {
  const E = "550e8400-e29b-41d4-a716-4466554400e1";
  const RESULT = {
    schema: "site-day-result/1",
    outcome: "answered",
    escalateTo: null,
    findings: [{ cat: "dark_low_battery", cites: [`${E}#/items/dark_lowbat`] }],
    hypotheses: [],
    unavailable: [],
  };

  it("completes the operation with the result as given", async () => {
    const { capability, repository } = make();
    const result = await capability.writeResult(OP, RESULT);
    expect(repository.recordResult).toHaveBeenCalledWith(OP, RESULT);
    expect(result).toMatchObject({ ok: true, data: { id: OP, status: "completed", result: { schema: "site-day-result/1" } } });
  });

  it("refuses a result that fails the structural check, without a round trip and naming no value", async () => {
    const { capability, repository } = make();
    const bad = { ...RESULT, findings: [{ cat: "SECRET", cites: [] }] };
    const result = await capability.writeResult(OP, bad);
    expect(result).toMatchObject({ ok: false, status: 422, code: "result_shape_invalid" });
    expect(JSON.stringify(result)).not.toContain("SECRET");
    expect(repository.recordResult).not.toHaveBeenCalled();
  });

  it.each([
    ["result_evidence_missing", "55000", 409],
    ["result_too_large", "54000", 422],
    ["evidence_budget_full", "53400", 409],
    ["result_shape_invalid", "22023", 422],
    ["result_citation_invalid", "22023", 422],
    ["operation_not_running", "55000", 409],
    ["operations_disabled", "55000", 409],
  ])("returns the function's %s refusal as typed, with the operation unchanged", async (details, sqlstate, status) => {
    const { capability } = make(repo({ recordResult: vi.fn(async () => refused(details, sqlstate)) }));
    const result = await capability.writeResult(OP, RESULT);
    expect(result).toMatchObject({ ok: false, status, code: details });
    expect(status).toBeLessThan(500);
  });

  it("is refused for another organization's operation before the result is looked at", async () => {
    const { capability, repository } = make(repo({ getOperation: vi.fn(async () => operation({ org_id: OTHER_ORG })) }));
    expect(await capability.writeResult(OP, "not even a result")).toMatchObject({ ok: false, status: 403, code: "operations_scope_mismatch" });
    expect(repository.recordResult).not.toHaveBeenCalled();
  });
});

describe("cancelInvestigation", () => {
  it("cancels through the transition function", async () => {
    const { capability, repository } = make();
    expect(await capability.cancelInvestigation(OP)).toMatchObject({ ok: true, data: { id: OP, status: "cancelled", failureCode: null } });
    expect(repository.transition).toHaveBeenCalledWith(OP, "cancelled", null);
  });

  it.each([
    ["operation_not_running", "55000", 409],
    ["operations_forbidden", "42501", 403],
    ["operations_disabled", "55000", 409],
  ])("returns %s", async (details, sqlstate, status) => {
    const { capability } = make(repo({ transition: vi.fn(async () => refused(details, sqlstate)) }));
    expect(await capability.cancelInvestigation(OP)).toMatchObject({ ok: false, status, code: details });
  });

  it("is refused for another organization's operation", async () => {
    const { capability, repository } = make(repo({ getOperation: vi.fn(async () => operation({ org_id: OTHER_ORG })) }));
    expect(await capability.cancelInvestigation(OP)).toMatchObject({ ok: false, code: "operations_scope_mismatch" });
    expect(repository.transition).not.toHaveBeenCalled();
  });
});

describe("reads", () => {
  const evidenceRow = (over: Partial<OperationEvidence> = {}): OperationEvidence => ({
    id: EVIDENCE,
    operation_id: OP,
    microgrid_id: MICROGRID,
    org_id: ORG,
    attempt_key: KEY,
    schema_name: "site-day-evidence/1",
    outcome: "refused",
    content: refusedSnapshot() as never,
    size: 1100,
    captured_by: USER,
    captured_at: "2026-11-11T08:05:00Z",
    ...over,
  });

  it("returns the investigation with its evidence, the snapshot parsed and no capturer", async () => {
    const { capability } = make(repo({ getEvidence: vi.fn(async () => [evidenceRow()]) }));
    const result = await capability.getInvestigation(OP);
    if (!result.ok) throw new Error("expected ok");
    expect(result.data.investigation.id).toBe(OP);
    expect(result.data.evidence).toHaveLength(1);
    expect(result.data.evidence[0]).toMatchObject({ id: EVIDENCE, attemptKey: KEY, outcome: "refused", size: 1100, snapshot: { schema: "site-day-evidence/1" } });
    expect(JSON.stringify(result.data)).not.toContain(USER);
  });

  it("serves no snapshot for stored content that does not parse as site-day-evidence/1 (E7)", async () => {
    const { capability } = make(repo({ getEvidence: vi.fn(async () => [evidenceRow({ content: { schema: "site-day-evidence/1", items: {} } })]) }));
    const result = await capability.getInvestigation(OP);
    if (!result.ok) throw new Error("expected ok");
    expect(result.data.evidence[0].snapshot).toBeNull();
  });

  it("carries a completed investigation's result", async () => {
    const stored = { schema: "site-day-result/1" };
    const { capability } = make(repo({ getOperation: vi.fn(async () => operation({ status: "completed", result: stored, result_size: 30 })) }));
    const result = await capability.getInvestigation(OP);
    if (!result.ok) throw new Error("expected ok");
    expect(result.data.investigation).toMatchObject({ status: "completed", result: stored, resultSize: 30 });
  });

  it("is not found, a scope mismatch or unavailable as for a write", async () => {
    expect(await make(repo({ getOperation: vi.fn(async () => null) })).capability.getInvestigation(OP)).toMatchObject({ status: 404 });
    expect(await make(repo({ getOperation: vi.fn(async () => operation({ org_id: OTHER_ORG })) })).capability.getInvestigation(OP)).toMatchObject({ status: 403 });
    expect(await make(repo({ getEvidence: vi.fn(async () => { throw new Error("x"); }) })).capability.getInvestigation(OP)).toMatchObject({ status: 503 });
  });

  it("lists a microgrid's investigations, newest first as the repository returns them, 50 by default", async () => {
    const { capability, repository } = make(repo({ listOperations: vi.fn(async () => [operation({ id: OP }), operation({ id: KEY })]) }));
    const result = await capability.listInvestigations(MICROGRID);
    expect(repository.listOperations).toHaveBeenCalledWith(MICROGRID, 50);
    expect(result).toMatchObject({ ok: true, data: [{ id: OP }, { id: KEY }] });
  });

  it.each([0, 201, 1.5, Number.NaN])("refuses the limit %s", async (limit) => {
    const { capability, repository } = make();
    expect(await capability.listInvestigations(MICROGRID, { limit })).toMatchObject({ ok: false, status: 400, code: "operations_invalid_limit" });
    expect(repository.listOperations).not.toHaveBeenCalled();
  });

  it("refuses another organization's microgrid, a malformed id and a failed read", async () => {
    expect(await make(repo({ getMicrogridOrganization: vi.fn(async () => ({ microgridId: MICROGRID, orgId: OTHER_ORG })) })).capability.listInvestigations(MICROGRID)).toMatchObject({ status: 403 });
    expect(await make().capability.listInvestigations("x")).toMatchObject({ status: 400 });
    expect(await make(repo({ listOperations: vi.fn(async () => { throw new Error("x"); }) })).capability.listInvestigations(MICROGRID)).toMatchObject({ status: 503 });
  });
});

describe("getAssistantRunHistory (#133 A3-10)", () => {
  const RUN_ROW = {
    id: "550e8400-e29b-41d4-a716-4466554400f1",
    status: "stopped_budget",
    harness_id: "scripted",
    harness_version: "1",
    model_config_id: "scripted-echo",
    steps: 12,
    tool_calls: 3,
    input_tokens: 10,
    output_tokens: 4,
    cost_micro: 250,
    latency_ms: 1840,
    started_at: "2026-11-11T09:00:00Z",
    ended_at: "2026-11-11T09:00:02Z",
    trace: [{ kind: "step_start", step: 1 }, { kind: "budget_stop", step: 13, budget: "model_calls" }],
  };

  it("reads the operation's run and the organization's count from the last 24 hours, with the capability's clock", async () => {
    const { capability, repository } = make(repo({ getAgentRun: vi.fn(async () => RUN_ROW), countAgentRunsSince: vi.fn(async () => 7) } as never));
    const result = await capability.getAssistantRunHistory(OP);
    expect(repository.countAgentRunsSince).toHaveBeenCalledWith(ORG, "2026-11-10T12:00:00.000Z");
    expect(repository.getAgentRun).toHaveBeenCalledWith(OP);
    expect(result).toEqual({
      ok: true,
      data: {
        investigation: expect.objectContaining({ id: OP, status: "running" }),
        startedLast24h: 7,
        run: {
          id: RUN_ROW.id,
          status: "stopped_budget",
          harnessId: "scripted",
          harnessVersion: "1",
          modelConfigId: "scripted-echo",
          steps: 12,
          toolCalls: 3,
          inputTokens: 10,
          outputTokens: 4,
          costMicro: 250,
          latencyMs: 1840,
          startedAt: "2026-11-11T09:00:00Z",
          endedAt: "2026-11-11T09:00:02Z",
          // Read from the trace's last event: nothing of the trace is served.
          stop: "budget_model_calls",
        },
      },
    });
    expect(JSON.stringify(result)).not.toContain("step_start");
  });

  it("answers no run as null, and still counts", async () => {
    const { capability } = make(repo({ getAgentRun: vi.fn(async () => null), countAgentRunsSince: vi.fn(async () => 50) } as never));
    expect(await capability.getAssistantRunHistory(OP)).toMatchObject({ ok: true, data: { run: null, startedLast24h: 50 } });
  });

  it("is refused as for any read: not found, another organization's operation, a malformed id, a failed read, a disposed composition", async () => {
    const reads = { getAgentRun: vi.fn(async () => null), countAgentRunsSince: vi.fn(async () => 0) };
    expect(await make(repo({ ...reads, getOperation: vi.fn(async () => null) } as never)).capability.getAssistantRunHistory(OP)).toMatchObject({ status: 404 });
    expect(await make(repo({ ...reads, getOperation: vi.fn(async () => operation({ org_id: OTHER_ORG })) } as never)).capability.getAssistantRunHistory(OP)).toMatchObject({ status: 403 });
    expect(await make(repo(reads as never)).capability.getAssistantRunHistory("x")).toMatchObject({ status: 400 });
    expect(await make(repo({ ...reads, getAgentRun: vi.fn(async () => { throw new Error("x"); }) } as never)).capability.getAssistantRunHistory(OP)).toMatchObject({ status: 503 });
    expect(await make(repo({ ...reads, countAgentRunsSince: vi.fn(async () => { throw new Error("x"); }) } as never)).capability.getAssistantRunHistory(OP)).toMatchObject({ status: 503 });
    expect(await make(repo(reads as never), metering(), { active: () => false }).capability.getAssistantRunHistory(OP)).toMatchObject({ code: "operations_composition_disposed" });
  });

  it("asks no plugin gate: the history of a stored investigation stays readable while the plugin is off", async () => {
    const { capability, repository } = make(
      repo({ isPluginEnabled: vi.fn(async () => false), getAgentRun: vi.fn(async () => null), countAgentRunsSince: vi.fn(async () => 0) } as never)
    );
    expect(await capability.getAssistantRunHistory(OP)).toMatchObject({ ok: true });
    expect(repository.isPluginEnabled).not.toHaveBeenCalled();
  });
});
