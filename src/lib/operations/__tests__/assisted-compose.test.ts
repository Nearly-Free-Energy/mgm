/**
 * The assisted step's entry point (#133 A3-8, A3-12, #411): the assistant's gate
 * first, then the confirmation the request carries, then the step. A request
 * that does not carry the digest of the step as it now is starts nothing: the
 * harness is not built, the investigation is not read and nothing is sent.
 * The gate and the step itself are replaced here (assist-gate.test.ts and
 * assisted-step.test.ts are theirs); the real route against a database is
 * assist.db.test.ts.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";

const mocks = vi.hoisted(() => ({
  decision: vi.fn(),
  step: vi.fn(),
  current: vi.fn(),
  gate: vi.fn(() => async () => "allow" as const),
}));
vi.mock("../assist-gate", () => ({
  assistantGateDecision: (...args: unknown[]) => mocks.decision(...args),
  assistantStepGate: (...args: unknown[]) => mocks.gate(...(args as [])),
}));
vi.mock("../assisted-step", () => ({ runAssistedStep: (...args: unknown[]) => mocks.step(...args) }));
vi.mock("../assisted-model", () => ({ currentAssistedRun: () => mocks.current() }));

import type { AssistedRun } from "../assisted-model";
import { assistedStep } from "../assisted-compose";
import { operationsFailure } from "../repository";
import { assistStepDigest } from "../surface/assist-notice";

const ORG = "00000000-0000-4000-8000-0000000000a0";
const MG = "00000000-0000-4000-8000-0000000000b1";
const OP = "00000000-0000-4000-8000-0000000000c1";

const harness = vi.fn(() => ({ run: vi.fn() }));
const RUN: AssistedRun = {
  provider: { name: "anthropic", host: "api.anthropic.com", model: "claude-sonnet-5-5" },
  destination: "provider",
  harness: harness as never,
  identity: { harnessId: "messages-loop", harnessVersion: "1.p1", modelConfigId: "claude-sonnet-5-5:c1" },
  budgets: { modelCalls: 12, toolCalls: 8, wallClockMs: 120_000, tokens: 500_000, cost: 1 },
};
const READS = { read: vi.fn() };
const options = (over: Record<string, unknown> = {}) => ({
  supabase: {} as SupabaseClient,
  organizationId: ORG,
  operations: { id: "capability" } as never,
  operationId: OP,
  microgridId: MG,
  reads: READS,
  ...over,
});
const current = () => ({ digest: assistStepDigest({ run: RUN, organizationId: ORG, operationId: OP }) });

beforeEach(() => {
  vi.clearAllMocks();
  mocks.decision.mockResolvedValue({ ok: true });
  mocks.current.mockResolvedValue(RUN);
  mocks.step.mockResolvedValue({ ok: true, data: { outcome: "completed" } });
});

describe("assistedStep", () => {
  it("starts nothing for a request with no confirmation: 428, the harness not built, the step not run", async () => {
    for (const confirmation of [undefined, {}, { digest: "" }]) {
      const answer = await assistedStep(options({ confirmation }));
      expect(answer).toMatchObject({ ok: false, failure: { status: 428, code: "operations_assist_confirmation_required" }, investigationId: null });
    }
    expect(mocks.step).not.toHaveBeenCalled();
    expect(harness).not.toHaveBeenCalled();
    expect(READS.read).not.toHaveBeenCalled();
  });

  it("starts nothing for the digest of another step: 409 on the code the host prepares again on", async () => {
    const stale = assistStepDigest({ run: { ...RUN, provider: { ...RUN.provider!, model: "claude-opus-5-5" } }, organizationId: ORG, operationId: OP });
    expect(await assistedStep(options({ confirmation: { digest: stale } }))).toMatchObject({
      ok: false,
      failure: { status: 409, code: "operations_assist_step_changed" },
    });
    expect(mocks.step).not.toHaveBeenCalled();
    expect(harness).not.toHaveBeenCalled();
  });

  it("starts nothing with the digest of the same step for another investigation", async () => {
    const other = assistStepDigest({ run: RUN, organizationId: ORG, operationId: "00000000-0000-4000-8000-0000000000c9" });
    expect(await assistedStep(options({ confirmation: { digest: other } }))).toMatchObject({ ok: false, failure: { status: 409 } });
    expect(mocks.step).not.toHaveBeenCalled();
  });

  it("asks the assistant's gate first, so an organization with it off is told that and not that a confirmation is missing", async () => {
    mocks.decision.mockResolvedValue({ ok: false, status: 409, code: "assistant_disabled", message: "The assistant is off." });
    const answer = await assistedStep(options());
    expect(answer).toMatchObject({ ok: false, failure: { status: 409, code: "assistant_disabled" } });
    expect(mocks.current).not.toHaveBeenCalled();
    expect(mocks.step).not.toHaveBeenCalled();
  });

  it("runs the step for the digest of the step as it now is, with the run's harness, identity and limits, and the request's own reads", async () => {
    const confirmation = current();
    const answer = await assistedStep(options({ confirmation }));
    expect(answer).toEqual({ ok: true, data: { outcome: "completed" } });
    expect(mocks.step).toHaveBeenCalledTimes(1);
    const [deps, operationId] = mocks.step.mock.calls[0];
    expect(operationId).toBe(OP);
    expect(deps).toMatchObject({ identity: RUN.identity, budgets: RUN.budgets, microgridId: MG });
    expect(harness).toHaveBeenCalledWith({ operations: { id: "capability" }, reads: READS });
  });

  it("takes only the digest from the confirmation, so what else a client sends in it changes nothing", async () => {
    await assistedStep(options({ confirmation: { ...current(), acknowledged: ["x"], typed: "anything" } }));
    expect(mocks.step).toHaveBeenCalledTimes(1);
  });

  it("checks against the run it is given, and runs the harness, identity and limits a caller passes", async () => {
    const mine = { harness: vi.fn(() => ({ run: vi.fn() })), identity: { harnessId: "x", harnessVersion: "1", modelConfigId: "x:c1" }, budgets: { ...RUN.budgets, cost: 2 } };
    const run: AssistedRun = { ...RUN, provider: null, destination: "none" };
    const digest = assistStepDigest({ run, organizationId: ORG, operationId: OP });
    await assistedStep(options({ run, confirmation: { digest }, ...mine }));
    expect(mocks.current).not.toHaveBeenCalled();
    expect(mocks.step.mock.calls[0][0]).toMatchObject({ identity: mine.identity, budgets: mine.budgets });
    expect(mine.harness).toHaveBeenCalled();
  });

  it("answers the gate's refusal in the gate's own code and words", async () => {
    mocks.decision.mockResolvedValue({ ok: false, status: 503, code: "assistant_gate_unavailable", message: "Could not check." });
    expect(await assistedStep(options({ confirmation: current() }))).toEqual({
      ok: false,
      failure: operationsFailure({ status: 503, code: "assistant_gate_unavailable", message: "Could not check." }),
      investigationId: null,
    });
  });
});
