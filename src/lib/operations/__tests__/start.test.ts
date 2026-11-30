/**
 * Starting an investigation (#133 A2-13): the steps in order through the
 * capability, and each failure recorded as the evidence document says. The
 * capability is a fake that records what it was asked, so the order and the
 * refusals are the subject here; the real steps against a database are in
 * start.db.test.ts.
 */
import { describe, expect, it, vi } from "vitest";
import { CASE_NOW } from "@/lib/metering/__tests__/investigation-cases.capture";
import { captureAllCases } from "../investigator/__tests__/case-evidence";
import { operationsFailure, type OperationsCapabilityContract } from "../repository";
import { failureAnswer, startedAnswer, cancelledAnswer, continuedAnswer } from "../responses";
import { continueAttemptKey, continueInvestigation, startInvestigation } from "../start";
import type { CaptureOutcome, Investigation, InvestigationDetail, InvestigationEvidence } from "../types";
import { FAILURE_WORDS } from "../copy";

const MICROGRID = "00000000-0000-4000-8000-0000000000a1";
const OP = "00000000-0000-4000-8000-0000000000c1";
const query = { microgrid_id: MICROGRID, date: "2026-09-04" };

const inv = (over: Partial<Investigation> = {}): Investigation => ({
  id: OP,
  microgridId: MICROGRID,
  organizationId: "00000000-0000-4000-8000-0000000000a0",
  windowDate: "2026-09-04",
  windowTz: "Africa/Kampala",
  windowZone: "microgrid",
  status: "running",
  failureCode: null,
  result: null,
  resultSize: null,
  createdAt: "2026-11-25T06:00:00Z",
  endedAt: null,
  ...over,
});
const ok = <T,>(data: T) => ({ ok: true as const, data });
const refuse = (status: 400 | 404 | 409 | 422 | 500 | 503, code: string) => operationsFailure({ status, code, message: `${code} message` });

const stored = (evidence: InvestigationEvidence[]): CaptureOutcome => ({
  disposition: "stored",
  evidence: { id: evidence[0]?.id ?? "x", outcome: "read", size: 10 },
  investigation: { status: "running", failureCode: null },
});

/** A capability whose steps answer as told; every call is kept, in order. */
function fake(over: Partial<Record<keyof OperationsCapabilityContract, unknown>> = {}) {
  const calls: string[] = [];
  const step = (name: string, answer: unknown) =>
    vi.fn(async (...args: unknown[]) => {
      calls.push(name);
      return typeof answer === "function" ? (answer as (...a: unknown[]) => unknown)(...args) : answer;
    });
  const capability = {
    createInvestigation: step("create", over.createInvestigation ?? ok(inv())),
    captureEvidence: step("capture", over.captureEvidence ?? ok(stored([]))),
    getInvestigation: step("get", over.getInvestigation ?? ok({ investigation: inv(), evidence: [] } satisfies InvestigationDetail)),
    writeResult: step("result", over.writeResult ?? ok(inv({ status: "completed" }))),
    cancelInvestigation: step("cancel", over.cancelInvestigation ?? ok(inv({ status: "cancelled" }))),
    listInvestigations: step("list", ok([])),
  } as unknown as OperationsCapabilityContract;
  return { capability, calls };
}

async function realEvidence(caseId: "C01" | "C14"): Promise<InvestigationEvidence[]> {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(CASE_NOW);
  try {
    const captured = (await captureAllCases())[caseId];
    return captured.records.map((r) => ({
      id: r.id,
      attemptKey: "00000000-0000-4000-8000-0000000000aa",
      schemaName: "site-day-evidence/1",
      outcome: "read" in r.snapshot.items ? "refused" : "read",
      size: 1,
      capturedAt: "2026-11-25T06:00:04Z",
      snapshot: r.snapshot,
    }));
  } finally {
    vi.useRealTimers();
  }
}

describe("startInvestigation", () => {
  it("creates, captures, reads back, runs the investigator and writes its result, in that order", async () => {
    const evidence = await realEvidence("C01");
    const { capability, calls } = fake({
      captureEvidence: ok(stored(evidence)),
      getInvestigation: ok({ investigation: inv(), evidence }),
    });
    const started = await startInvestigation(capability, query);
    expect(started).toMatchObject({ ok: true, data: { outcome: "completed", investigation: { status: "completed" } } });
    expect(calls).toEqual(["create", "capture", "get", "result"]);
    expect(capability.createInvestigation).toHaveBeenCalledWith(query);
    expect(capability.captureEvidence).toHaveBeenCalledWith(OP, undefined);
    // The result is the investigator's, citing the stored record, as the function will check.
    const result = (capability.writeResult as ReturnType<typeof vi.fn>).mock.calls[0];
    expect(result[0]).toBe(OP);
    expect(result[1]).toMatchObject({ schema: "site-day-result/1", outcome: "answered", findings: [] });
  });

  it("answers from a refused read too, as the investigator does (C14)", async () => {
    const evidence = await realEvidence("C14");
    const { capability, calls } = fake({
      captureEvidence: ok(stored(evidence)),
      getInvestigation: ok({ investigation: inv(), evidence }),
    });
    expect(await startInvestigation(capability, query)).toMatchObject({ ok: true, data: { outcome: "completed" } });
    expect(calls).toEqual(["create", "capture", "get", "result"]);
    expect((capability.writeResult as ReturnType<typeof vi.fn>).mock.calls[0][1]).toMatchObject({
      outcome: "evidence_limited",
      findings: [{ cat: "refusal" }],
    });
  });

  it("returns a refused creation with no investigation id, and goes no further", async () => {
    const { capability, calls } = fake({ createInvestigation: refuse(422, "window_not_closed") });
    const started = await startInvestigation(capability, query);
    expect(started).toMatchObject({ ok: false, failure: { status: 422, code: "window_not_closed" }, investigationId: null });
    expect(calls).toEqual(["create"]);
  });

  it("records an access refusal as the ended investigation, not an error, and writes no result", async () => {
    const ended = inv({ status: "failed", failureCode: "access_refused", endedAt: "2026-11-25T06:00:02Z" });
    const { capability, calls } = fake({
      captureEvidence: ok({ disposition: "operation_failed", investigation: { status: "failed", failureCode: "access_refused" } }),
      getInvestigation: ok({ investigation: ended, evidence: [] }),
    });
    expect(await startInvestigation(capability, query)).toEqual({
      ok: true,
      data: { outcome: "failed", investigation: ended },
    });
    expect(calls).toEqual(["create", "capture", "get"]);
  });

  it("leaves a day that had only just ended running, with nothing stored, and writes no result", async () => {
    const { capability, calls } = fake({
      captureEvidence: ok({ disposition: "waiting", investigation: { status: "running", failureCode: null } }),
    });
    expect(await startInvestigation(capability, query)).toMatchObject({ ok: true, data: { outcome: "waiting", investigation: { status: "running" } } });
    expect(calls).toEqual(["create", "capture", "get"]);
  });

  it("returns a failed capture with the investigation's id, leaves it running, and does not cancel it", async () => {
    const { capability, calls } = fake({ captureEvidence: refuse(500, "operations_capture_failed") });
    expect(await startInvestigation(capability, query)).toMatchObject({
      ok: false,
      failure: { code: "operations_capture_failed" },
      investigationId: OP,
    });
    expect(calls).toEqual(["create", "capture"]);
  });

  it("returns evidence that does not parse as an unusable-evidence refusal with the id, and writes no result", async () => {
    const evidence = (await realEvidence("C01")).map((e) => ({ ...e, snapshot: null }));
    const { capability, calls } = fake({
      captureEvidence: ok(stored(evidence)),
      getInvestigation: ok({ investigation: inv(), evidence }),
    });
    expect(await startInvestigation(capability, query)).toMatchObject({
      ok: false,
      failure: { status: 500, code: "operations_evidence_unusable" },
      investigationId: OP,
    });
    expect(calls).toEqual(["create", "capture", "get"]);
  });

  it("returns a result the database refuses with the id, so the person can cancel the running investigation", async () => {
    const evidence = await realEvidence("C01");
    for (const [status, code] of [[409, "evidence_budget_full"], [422, "result_too_large"]] as const) {
      const { capability, calls } = fake({
        captureEvidence: ok(stored(evidence)),
        getInvestigation: ok({ investigation: inv(), evidence }),
        writeResult: refuse(status, code),
      });
      expect(await startInvestigation(capability, query)).toMatchObject({ ok: false, failure: { code }, investigationId: OP });
      expect(calls).toEqual(["create", "capture", "get", "result"]);
    }
  });

  it("returns a result refused because the investigation ended meanwhile with no id, so no answer says it is still running", async () => {
    const evidence = await realEvidence("C01");
    for (const run of [
      (c: OperationsCapabilityContract) => startInvestigation(c, query),
      (c: OperationsCapabilityContract) => continueInvestigation(c, OP),
    ]) {
      const { capability } = fake({
        captureEvidence: ok(stored(evidence)),
        getInvestigation: ok({ investigation: inv(), evidence }),
        writeResult: refuse(409, "operation_not_running"),
      });
      expect(await run(capability)).toMatchObject({ ok: false, failure: { status: 409, code: "operation_not_running" }, investigationId: null });
    }
  });

  it("returns a failed read-back with the id", async () => {
    const { capability } = fake({ getInvestigation: refuse(503, "operations_unavailable") });
    expect(await startInvestigation(capability, query)).toMatchObject({ ok: false, failure: { status: 503 }, investigationId: OP });
  });
});

describe("continueInvestigation", () => {
  it("writes the result from the records already stored, with no capture, and makes no second record", async () => {
    const evidence = await realEvidence("C01");
    const { capability, calls } = fake({ getInvestigation: ok({ investigation: inv(), evidence }) });
    const continued = await continueInvestigation(capability, OP);
    expect(continued).toMatchObject({ ok: true, data: { outcome: "completed", investigation: { status: "completed" } } });
    expect(calls).toEqual(["get", "result"]);
    expect((capability.writeResult as ReturnType<typeof vi.fn>).mock.calls[0][1]).toMatchObject({ schema: "site-day-result/1" });
  });

  it("does not read again after a refused read: a refusal is a record, and answers as one (C14)", async () => {
    const evidence = await realEvidence("C14");
    const { capability, calls } = fake({ getInvestigation: ok({ investigation: inv(), evidence }) });
    expect(await continueInvestigation(capability, OP)).toMatchObject({ ok: true, data: { outcome: "completed" } });
    expect(calls).toEqual(["get", "result"]);
    expect((capability.writeResult as ReturnType<typeof vi.fn>).mock.calls[0][1]).toMatchObject({ outcome: "evidence_limited" });
  });

  it("captures first when nothing is stored, then reads back and writes the result, as a start does after creating", async () => {
    const evidence = await realEvidence("C01");
    let reads = 0;
    const { capability, calls } = fake({
      captureEvidence: ok(stored(evidence)),
      getInvestigation: () => ok({ investigation: inv(), evidence: ++reads === 1 ? [] : evidence }),
    });
    expect(await continueInvestigation(capability, OP)).toMatchObject({ ok: true, data: { outcome: "completed" } });
    expect(calls).toEqual(["get", "capture", "get", "result"]);
    // The key is the investigation's own, so two overlapping continues make one record (the capture function returns the first's).
    expect(capability.captureEvidence).toHaveBeenCalledWith(OP, { attemptKey: continueAttemptKey(OP) });
  });

  it("keys a capture by its investigation: stable, a uuid, and different for another investigation", () => {
    const key = continueAttemptKey(OP);
    expect(key).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(continueAttemptKey(OP)).toBe(key);
    expect(continueAttemptKey(OP.toUpperCase())).toBe(key);
    expect(continueAttemptKey("00000000-0000-4000-8000-0000000000c2")).not.toBe(key);
  });

  it("leaves a day that is still waiting running, with nothing stored and no result", async () => {
    const { capability, calls } = fake({
      captureEvidence: ok({ disposition: "waiting", investigation: { status: "running", failureCode: null } }),
    });
    expect(await continueInvestigation(capability, OP)).toMatchObject({ ok: true, data: { outcome: "waiting", investigation: { status: "running" } } });
    expect(calls).toEqual(["get", "capture", "get"]);
  });

  it("records an access refusal found on the capture as the ended investigation, not an error", async () => {
    const ended = inv({ status: "failed", failureCode: "access_refused", endedAt: "2026-11-25T06:00:02Z" });
    let reads = 0;
    const { capability, calls } = fake({
      captureEvidence: ok({ disposition: "operation_failed", investigation: { status: "failed", failureCode: "access_refused" } }),
      getInvestigation: () => ok({ investigation: ++reads === 1 ? inv() : ended, evidence: [] }),
    });
    expect(await continueInvestigation(capability, OP)).toEqual({ ok: true, data: { outcome: "failed", investigation: ended } });
    expect(calls).toEqual(["get", "capture", "get"]);
  });

  it("refuses an ended investigation with no id, and goes no further", async () => {
    for (const status of ["completed", "failed", "cancelled"] as const) {
      const { capability, calls } = fake({ getInvestigation: ok({ investigation: inv({ status }), evidence: [] }) });
      expect(await continueInvestigation(capability, OP)).toMatchObject({
        ok: false,
        failure: { status: 409, code: "operation_not_running" },
        investigationId: null,
      });
      expect(calls).toEqual(["get"]);
    }
  });

  it("refuses an investigation it cannot read with no id", async () => {
    const { capability, calls } = fake({ getInvestigation: refuse(404, "operations_not_found") });
    expect(await continueInvestigation(capability, OP)).toMatchObject({ ok: false, failure: { code: "operations_not_found" }, investigationId: null });
    expect(calls).toEqual(["get"]);
  });

  it("returns a failed capture, unusable evidence and a refused result with the id, and cancels nothing", async () => {
    const evidence = await realEvidence("C01");
    const failedCapture = fake({ captureEvidence: refuse(500, "operations_capture_failed") });
    expect(await continueInvestigation(failedCapture.capability, OP)).toMatchObject({
      ok: false,
      failure: { code: "operations_capture_failed" },
      investigationId: OP,
    });
    expect(failedCapture.calls).toEqual(["get", "capture"]);

    const unusable = fake({
      getInvestigation: ok({ investigation: inv(), evidence: evidence.map((e) => ({ ...e, snapshot: null })) }),
    });
    expect(await continueInvestigation(unusable.capability, OP)).toMatchObject({
      ok: false,
      failure: { code: "operations_evidence_unusable" },
      investigationId: OP,
    });
    expect(unusable.calls).toEqual(["get"]);

    const refused = fake({
      getInvestigation: ok({ investigation: inv(), evidence }),
      writeResult: refuse(422, "result_too_large"),
    });
    expect(await continueInvestigation(refused.capability, OP)).toMatchObject({ ok: false, failure: { code: "result_too_large" }, investigationId: OP });
    expect(refused.calls).toEqual(["get", "result"]);
    expect(refused.calls).not.toContain("cancel");
  });
});

describe("the routes' answers", () => {
  it("says what happened to a started investigation, with the page it opens", () => {
    const base = inv({ status: "completed" });
    expect(startedAnswer({ investigation: base, outcome: "completed" })).toEqual({
      status: 201,
      body: {
        investigation_id: OP,
        status: "completed",
        failure_code: null,
        outcome: "completed",
        message: "Investigation finished.",
        href: `/microgrids/${MICROGRID}/investigations/${OP}`,
      },
    });
    const failed = startedAnswer({ investigation: inv({ status: "failed", failureCode: "window_changed" }), outcome: "failed" });
    expect(failed.body).toMatchObject({ failure_code: "window_changed", message: FAILURE_WORDS.window_changed });
    expect(startedAnswer({ investigation: inv(), outcome: "waiting" }).body.message).toContain("only just ended");
    expect(cancelledAnswer(inv({ status: "cancelled" }))).toMatchObject({ status: 200, body: { status: "cancelled", message: "Investigation cancelled." } });
  });

  it("answers a continue in a start's words with 200, as nothing is created, and tells a waiting day to be continued later", () => {
    const done = continuedAnswer({ investigation: inv({ status: "completed" }), outcome: "completed" });
    expect(done).toEqual({
      status: 200,
      body: {
        investigation_id: OP,
        status: "completed",
        failure_code: null,
        outcome: "completed",
        message: "Investigation finished.",
        href: `/microgrids/${MICROGRID}/investigations/${OP}`,
      },
    });
    const failed = continuedAnswer({ investigation: inv({ status: "failed", failureCode: "access_refused" }), outcome: "failed" });
    expect(failed.body).toMatchObject({ failure_code: "access_refused", message: FAILURE_WORDS.access_refused });
    for (const answer of [continuedAnswer({ investigation: inv(), outcome: "waiting" }), startedAnswer({ investigation: inv(), outcome: "waiting" })]) {
      expect(answer.body.message).toContain("only just ended");
      expect(answer.body.message).toContain("continue it a little later");
    }
  });

  it("words a refusal after a continue as a running investigation, not a start", () => {
    const failure = operationsFailure({ status: 500, code: "operations_capture_failed", message: "The day could not be read." });
    const after = failureAnswer(failure, { investigationId: OP, microgridId: MICROGRID, continued: true });
    expect(after.body.error).toBe("The day could not be read. The investigation is still running; open it to continue or cancel it.");
    expect(after.body).toMatchObject({ investigation_id: OP, href: `/microgrids/${MICROGRID}/investigations/${OP}` });
  });

  it("answers a refusal as { error, code, field?, reason? }, and names the investigation when one exists", () => {
    const failure = operationsFailure({ status: 422, code: "window_not_closed", message: "That day has not ended.", reason: "window_not_closed" });
    expect(failureAnswer(failure)).toEqual({
      status: 422,
      body: { error: "That day has not ended.", code: "window_not_closed", reason: "window_not_closed" },
    });
    const after = failureAnswer(failure, { investigationId: OP, microgridId: MICROGRID });
    expect(after.body.error).toBe("That day has not ended. The investigation was started and is still running; open it to continue or cancel it.");
    expect(after.body).toMatchObject({ investigation_id: OP, href: `/microgrids/${MICROGRID}/investigations/${OP}` });
    expect(failureAnswer(operationsFailure({ status: 400, code: "operations_invalid_date", message: "m", field: "date" })).body).toMatchObject({ field: "date" });
  });
});
