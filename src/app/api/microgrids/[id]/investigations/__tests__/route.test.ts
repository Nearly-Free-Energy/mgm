/**
 * POST /api/microgrids/[id]/investigations (start) and
 * POST /api/microgrids/[id]/investigations/[operationId]/cancel (#133 A2-13)
 * and …/continue (#133 A2-15),
 * with the session, the composer and the capability replaced. The routes'
 * own work is what is tested: the ids and body checked first, the session
 * asked before anything is read, the microgrid's organization read through
 * the caller's client, the writing composer composed for it, its refusals
 * answered as { error, code }, and the composition disposed in every
 * outcome. The steps themselves are start.test.ts's, and the real routes
 * against a database are start.db.test.ts.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const mocks = vi.hoisted(() => ({
  compose: vi.fn(),
  dispose: vi.fn(async () => {}),
  start: vi.fn(),
  continueOn: vi.fn(),
  assistantGate: vi.fn(),
  getUser: vi.fn(),
  from: vi.fn(),
  ops: {
    getInvestigation: vi.fn(),
    cancelInvestigation: vi.fn(),
  },
}));

vi.mock("@/lib/operations/compose", () => ({
  composeOperations: (...args: unknown[]) => mocks.compose(...args),
}));
vi.mock("@/lib/operations/assist-gate", () => ({
  assistantGateDecision: (...args: unknown[]) => mocks.assistantGate(...args),
}));
vi.mock("@/lib/operations/start", () => ({
  startInvestigation: (...args: unknown[]) => mocks.start(...args),
  continueInvestigation: (...args: unknown[]) => mocks.continueOn(...args),
}));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({ from: mocks.from, auth: { getUser: mocks.getUser } }),
}));

import { POST as start } from "../route";
import { POST as cancel } from "../[operationId]/cancel/route";
import { POST as continueRoute } from "../[operationId]/continue/route";

const MG = "660e8400-e29b-41d4-a716-446655440000";
const ORG = "660e8400-e29b-41d4-a716-446655440099";
const OP = "660e8400-e29b-41d4-a716-446655440010";

const post = (path: string, body: unknown) =>
  new NextRequest(`http://localhost${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
const startRequest = (body: unknown = { date: "2026-09-04" }) => post(`/api/microgrids/${MG}/investigations`, body);
const cancelRequest = (body: unknown = {}) => post(`/api/microgrids/${MG}/investigations/${OP}/cancel`, body);
const continueRequest = (body: unknown = {}) => post(`/api/microgrids/${MG}/investigations/${OP}/continue`, body);
const continueWith = (id = MG, operationId = OP, body?: unknown) =>
  continueRoute(continueRequest(body), { params: Promise.resolve({ id, operationId }) });
const startWith = (id = MG, body?: unknown) => start(startRequest(body), { params: Promise.resolve({ id }) });
const cancelWith = (id = MG, operationId = OP, body?: unknown) =>
  cancel(cancelRequest(body), { params: Promise.resolve({ id, operationId }) });

const investigation = (over: Record<string, unknown> = {}) => ({
  id: OP,
  microgridId: MG,
  organizationId: ORG,
  status: "running",
  failureCode: null,
  ...over,
});

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getUser.mockResolvedValue({ data: { user: { id: "u1" } } });
  mocks.from.mockImplementation(() => ({
    select: () => ({
      eq: () => ({ maybeSingle: async () => ({ data: { id: MG, communities: { org_id: ORG } }, error: null }) }),
    }),
  }));
  mocks.compose.mockResolvedValue({
    ok: true,
    data: { operations: mocks.ops, dispose: mocks.dispose },
  });
  mocks.assistantGate.mockResolvedValue({ ok: true, organizationId: ORG });
  mocks.start.mockResolvedValue({ ok: true, data: { outcome: "completed", investigation: investigation({ status: "completed" }) } });
  mocks.ops.getInvestigation.mockResolvedValue({ ok: true, data: { investigation: investigation(), evidence: [] } });
  mocks.ops.cancelInvestigation.mockResolvedValue({ ok: true, data: investigation({ status: "cancelled" }) });
  mocks.continueOn.mockResolvedValue({
    ok: true,
    data: { outcome: "completed", investigation: investigation({ status: "completed" }) },
  });
});

describe.each([
  ["start", (id?: string) => startWith(id)],
  ["cancel", (id?: string) => cancelWith(id)],
  ["continue", (id?: string) => continueWith(id)],
])("POST %s, before any write", (_name, send) => {
  it("answers 400 for a microgrid id that is not a UUID, reading nothing", async () => {
    const res = await send("nope");
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ code: "operations_invalid_microgrid_id" });
    expect(mocks.from).not.toHaveBeenCalled();
  });

  it("answers 401 with no session, before the microgrid is read", async () => {
    mocks.getUser.mockResolvedValue({ data: { user: null } });
    const res = await send();
    expect(res.status).toBe(401);
    expect(mocks.from).not.toHaveBeenCalled();
    expect(mocks.compose).not.toHaveBeenCalled();
  });

  it("answers 404 for a microgrid the caller's client cannot see, and 503 when it cannot be read", async () => {
    const answer = (data: unknown, error: unknown) =>
      mocks.from.mockImplementation(() => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data, error }) }) }) }));
    answer(null, null);
    expect((await send()).status).toBe(404);
    answer(null, { message: "RAW" });
    const res = await send();
    expect(res.status).toBe(503);
    expect(JSON.stringify(await res.json())).not.toContain("RAW");
    expect(mocks.compose).not.toHaveBeenCalled();
  });

  it("composes the writing composer for the microgrid's organization, and answers its refusal as { error, code }", async () => {
    mocks.compose.mockResolvedValue({ ok: false, status: 409, code: "operations_disabled", message: "Investigations are turned off." });
    const res = await send();
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: "Investigations are turned off.", code: "operations_disabled" });
    expect(mocks.compose).toHaveBeenCalledWith({ supabase: expect.anything(), organizationId: ORG });
    // A refused composition has nothing to dispose, and nothing was written.
    expect(mocks.dispose).not.toHaveBeenCalled();
    expect(mocks.start).not.toHaveBeenCalled();
    expect(mocks.continueOn).not.toHaveBeenCalled();
    expect(mocks.ops.cancelInvestigation).not.toHaveBeenCalled();
  });
});

describe("POST /api/microgrids/[id]/investigations", () => {
  it("answers 400 invalid_body for a body of another shape, before the session is asked", async () => {
    for (const body of [{}, { date: "not a day" }, { date: "2026-02-30" }, { date: "2026-09-04", extra: 1 }, []]) {
      const res = await startWith(MG, body);
      expect(res.status, JSON.stringify(body)).toBe(400);
      expect(await res.json()).toMatchObject({ code: "invalid_body" });
    }
    expect(mocks.getUser).not.toHaveBeenCalled();
  });

  it("starts the investigation of the day for the microgrid, answers 201 with the page, and disposes", async () => {
    const res = await startWith();
    expect(res.status).toBe(201);
    expect(await res.json()).toMatchObject({
      investigation_id: OP,
      status: "completed",
      outcome: "completed",
      href: `/microgrids/${MG}/investigations/${OP}`,
    });
    expect(mocks.start).toHaveBeenCalledWith(mocks.ops, { microgrid_id: MG, date: "2026-09-04" });
    expect(mocks.dispose).toHaveBeenCalledTimes(1);
  });

  it("takes the choice to ask the assistant: the gate first, then a start that stops after its capture, answered as captured", async () => {
    mocks.start.mockResolvedValue({ ok: true, data: { outcome: "captured", investigation: investigation() } });
    const res = await startWith(MG, { date: "2026-09-04", assist: true });
    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({
      investigation_id: OP,
      status: "running",
      failure_code: null,
      outcome: "captured",
      message: expect.stringContaining("ask the assistant on its page"),
      href: `/microgrids/${MG}/investigations/${OP}`,
    });
    expect(mocks.assistantGate).toHaveBeenCalledWith(expect.anything(), ORG);
    expect(mocks.start).toHaveBeenCalledWith(mocks.ops, { microgrid_id: MG, date: "2026-09-04" }, { stopAfterCapture: true });
    expect(mocks.dispose).toHaveBeenCalledTimes(1);
  });

  it("refuses the choice with the gate's own code while the assistant is off, creating nothing", async () => {
    mocks.assistantGate.mockResolvedValue({ ok: false, status: 409, code: "assistant_disabled", message: "Assistant is disabled for this organization." });
    const res = await startWith(MG, { date: "2026-09-04", assist: true });
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: "Assistant is disabled for this organization.", code: "assistant_disabled" });
    expect(mocks.start).not.toHaveBeenCalled();
    expect(mocks.dispose).toHaveBeenCalledTimes(1);
    mocks.assistantGate.mockResolvedValue({ ok: false, status: 503, code: "assistant_gate_unavailable", message: "Retry." });
    expect((await startWith(MG, { date: "2026-09-04", assist: true })).status).toBe(503);
    expect(mocks.start).not.toHaveBeenCalled();
  });

  it("is a plain start without the choice, or with it false: the assistant's gate is not asked, and no option is passed", async () => {
    mocks.assistantGate.mockResolvedValue({ ok: false, status: 409, code: "assistant_disabled", message: "off" });
    for (const body of [{ date: "2026-09-04" }, { date: "2026-09-04", assist: false }]) {
      const res = await startWith(MG, body);
      expect(res.status).toBe(201);
      expect(mocks.start).toHaveBeenLastCalledWith(mocks.ops, { microgrid_id: MG, date: "2026-09-04" });
    }
    expect(mocks.assistantGate).not.toHaveBeenCalled();
  });

  it("refuses a choice that is not a boolean", async () => {
    for (const assist of ["true", 1, null]) expect((await startWith(MG, { date: "2026-09-04", assist })).status).toBe(400);
    expect(mocks.start).not.toHaveBeenCalled();
  });

  it("answers a refused step with its status and code, naming the investigation when one was created", async () => {
    const failure = { ok: false as const, status: 503 as const, code: "operations_unavailable", message: "Retry." };
    mocks.start.mockResolvedValue({ ok: false, failure, investigationId: null });
    let res = await startWith();
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: "Retry.", code: "operations_unavailable" });
    mocks.start.mockResolvedValue({ ok: false, failure, investigationId: OP });
    res = await startWith();
    expect(await res.json()).toMatchObject({ investigation_id: OP, href: `/microgrids/${MG}/investigations/${OP}` });
    expect(mocks.dispose).toHaveBeenCalledTimes(2);
  });

  it("disposes when a step throws", async () => {
    mocks.start.mockRejectedValue(new Error("boom"));
    await expect(startWith()).rejects.toThrow("boom");
    expect(mocks.dispose).toHaveBeenCalledTimes(1);
  });
});

describe("POST /api/microgrids/[id]/investigations/[operationId]/cancel", () => {
  it("answers 400 for an investigation id that is not a UUID", async () => {
    const res = await cancelWith(MG, "nope");
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ code: "operations_invalid_operation_id" });
    expect(mocks.from).not.toHaveBeenCalled();
  });

  it("answers 400 invalid_body for a body of another shape", async () => {
    for (const body of [{ confirmation: { acknowledged: [] } }, [], "x"]) {
      expect((await cancelWith(MG, OP, body)).status, JSON.stringify(body)).toBe(400);
    }
    expect(mocks.ops.cancelInvestigation).not.toHaveBeenCalled();
  });

  it("cancels the running investigation of the microgrid, answers 200 with the page, and disposes", async () => {
    const res = await cancelWith();
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ investigation_id: OP, status: "cancelled", href: `/microgrids/${MG}/investigations/${OP}` });
    expect(mocks.ops.cancelInvestigation).toHaveBeenCalledWith(OP);
    expect(mocks.dispose).toHaveBeenCalledTimes(1);
  });

  it("does not cancel an investigation that belongs to another microgrid, and answers 404", async () => {
    mocks.ops.getInvestigation.mockResolvedValue({
      ok: true,
      data: { investigation: investigation({ microgridId: "660e8400-e29b-41d4-a716-4466554400aa" }), evidence: [] },
    });
    const res = await cancelWith();
    expect(res.status).toBe(404);
    expect(await res.json()).toMatchObject({ code: "operations_not_found" });
    expect(mocks.ops.cancelInvestigation).not.toHaveBeenCalled();
    expect(mocks.dispose).toHaveBeenCalledTimes(1);
  });

  it("answers an investigation it cannot read, or one already ended, with the capability's status and code", async () => {
    mocks.ops.getInvestigation.mockResolvedValue({ ok: false, status: 404, code: "operations_not_found", message: "No such investigation." });
    expect((await cancelWith()).status).toBe(404);
    expect(mocks.ops.cancelInvestigation).not.toHaveBeenCalled();
    mocks.ops.getInvestigation.mockResolvedValue({ ok: true, data: { investigation: investigation(), evidence: [] } });
    mocks.ops.cancelInvestigation.mockResolvedValue({ ok: false, status: 409, code: "operation_not_running", message: "The investigation has ended." });
    const res = await cancelWith();
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: "The investigation has ended.", code: "operation_not_running" });
  });
});

describe("POST /api/microgrids/[id]/investigations/[operationId]/continue", () => {
  it("answers 400 for an investigation id that is not a UUID", async () => {
    const res = await continueWith(MG, "nope");
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ code: "operations_invalid_operation_id" });
    expect(mocks.from).not.toHaveBeenCalled();
  });

  it("answers 400 invalid_body for a body of another shape, before the session is asked", async () => {
    for (const body of [{ date: "2026-09-04" }, [], "x"]) {
      expect((await continueWith(MG, OP, body)).status, JSON.stringify(body)).toBe(400);
    }
    expect(mocks.getUser).not.toHaveBeenCalled();
    expect(mocks.continueOn).not.toHaveBeenCalled();
  });

  it("continues the running investigation of the microgrid, answers 200 with the page, and disposes", async () => {
    const res = await continueWith();
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      investigation_id: OP,
      status: "completed",
      outcome: "completed",
      message: "Investigation finished.",
      href: `/microgrids/${MG}/investigations/${OP}`,
    });
    expect(mocks.continueOn).toHaveBeenCalledWith(mocks.ops, OP);
    expect(mocks.dispose).toHaveBeenCalledTimes(1);
  });

  it("does not continue an investigation that belongs to another microgrid, and answers 404", async () => {
    mocks.ops.getInvestigation.mockResolvedValue({
      ok: true,
      data: { investigation: investigation({ microgridId: "660e8400-e29b-41d4-a716-4466554400aa" }), evidence: [] },
    });
    const res = await continueWith();
    expect(res.status).toBe(404);
    expect(await res.json()).toMatchObject({ code: "operations_not_found" });
    expect(mocks.continueOn).not.toHaveBeenCalled();
    expect(mocks.dispose).toHaveBeenCalledTimes(1);
  });

  it("answers an investigation it cannot read, or one already ended, with the capability's status and code and no id", async () => {
    mocks.ops.getInvestigation.mockResolvedValue({ ok: false, status: 404, code: "operations_not_found", message: "No such investigation." });
    expect((await continueWith()).status).toBe(404);
    expect(mocks.continueOn).not.toHaveBeenCalled();
    mocks.ops.getInvestigation.mockResolvedValue({ ok: true, data: { investigation: investigation(), evidence: [] } });
    mocks.continueOn.mockResolvedValue({
      ok: false,
      failure: { ok: false, status: 409, code: "operation_not_running", message: "The investigation has ended." },
      investigationId: null,
    });
    const res = await continueWith();
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: "The investigation has ended.", code: "operation_not_running" });
  });

  it("answers a refused step with its code, naming the investigation, which is still running", async () => {
    mocks.continueOn.mockResolvedValue({
      ok: false,
      failure: { ok: false, status: 500, code: "operations_capture_failed", message: "The day could not be read." },
      investigationId: OP,
    });
    const res = await continueWith();
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({
      error: "The day could not be read. The investigation is still running; open it to continue or cancel it.",
      code: "operations_capture_failed",
      investigation_id: OP,
      href: `/microgrids/${MG}/investigations/${OP}`,
    });
  });

  it("disposes when a step throws", async () => {
    mocks.continueOn.mockRejectedValue(new Error("boom"));
    await expect(continueWith()).rejects.toThrow("boom");
    expect(mocks.dispose).toHaveBeenCalledTimes(1);
  });
});
