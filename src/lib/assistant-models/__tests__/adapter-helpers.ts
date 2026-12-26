/* eslint-disable @typescript-eslint/no-explicit-any -- a recorded request or reply is read loosely: its shape is what the test is about */
/**
 * What the adapter's tests are built from (#133 A3-12): the recorded replies
 * under `fixtures/`, a fake `fetch` that is the only egress a test has, the
 * synthetic case the replies are about, and a run over all of it through the
 * real runner. A helper for tests, not production code.
 *
 * The fixtures are written in the Messages API's documented reply and error
 * shapes (`type`, `content` blocks, `stop_reason`, `usage`; the error
 * envelope). No model produced them: no call is made from this repository's
 * tests or CI, and the values in them are synthetic. A real reply's extra
 * fields are ignored by the parser (it reads only the ones it needs), so a
 * fixture holding fewer is not a weaker test of it. Re-record them from the
 * opt-in live script's counterpart, by hand, when the vendor's shapes change.
 */
import { readFileSync } from "node:fs";
import * as path from "node:path";
import { vi } from "vitest";
import { CALCULATIONS } from "@/lib/assistant/harness/calculations";
import type { Budgets } from "@/lib/assistant/harness/budgets";
import type { HarnessOutcome, ModelPort, ReadPort, ReadTarget, RunOptions, RunScope } from "@/lib/assistant/harness/ports";
import { PRODUCTION_TOOLS } from "@/lib/assistant/harness/production";
import { ToolRegistry, readableViewIds } from "@/lib/assistant/harness/registry";
import { createHarness } from "@/lib/assistant/harness/runner";
import { ModelCredential } from "@/lib/assistant/model/credential";
import { ASSISTANT_READS } from "@/lib/gui/assistant-reads";
import { CASE_NOW } from "@/lib/metering/__tests__/investigation-cases.capture";
import { investigate } from "@/lib/operations/investigator";
import { captureAllCases } from "@/lib/operations/investigator/__tests__/case-evidence";
import { createMessagesPort, type CallReport, type MessagesPortDeps } from "../anthropic-messages";

/** A synthetic stand-in for the installation's key that must never appear in anything but a request's one header. */
export const CANARY = "sk-ant-canary-0123456789abcdef";
export const MODEL = "claude-sonnet-5-5";

export const SCOPE: RunScope = {
  microgridId: "11111111-1111-4111-8111-111111111111",
  operationId: "22222222-2222-4222-8222-222222222222",
};

export const BUDGETS: Budgets = { modelCalls: 12, toolCalls: 8, wallClockMs: 120_000, tokens: 500_000, cost: 1 };

const DIR = path.resolve(__dirname, "fixtures");

/** A fixture as JSON, with each `__NAME__` placeholder replaced by the text given for it (JSON-escaped, since it sits in a string). */
export function fixture(name: string, substitutions: Record<string, string> = {}): Record<string, unknown> {
  let text = readFileSync(path.join(DIR, name), "utf8");
  for (const [key, value] of Object.entries(substitutions)) text = text.replaceAll(`__${key}__`, JSON.stringify(value).slice(1, -1));
  return JSON.parse(text) as Record<string, unknown>;
}

export const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });

export const failure = (status: number, name: string, headers: Record<string, string> = {}) => json(fixture(name), status, headers);

export type Recorded = { url: string; method: string | undefined; headers: Record<string, string>; body: Record<string, any>; signal: AbortSignal | undefined };
type Step = Response | Error | ((request: Recorded) => Response | Promise<Response>);

/**
 * A `fetch` that answers from `steps`, in order, and records each request. A request beyond the last step
 * is a failure of the test, so a retry or a loop the test did not expect shows.
 */
export function fakeFetch(steps: readonly Step[]) {
  const calls: Recorded[] = [];
  const fetch = vi.fn(async (url: string, init: RequestInit) => {
    const request: Recorded = {
      url,
      method: init.method,
      headers: { ...(init.headers as Record<string, string>) },
      body: JSON.parse(String(init.body)) as Record<string, any>,
      signal: init.signal ?? undefined,
    };
    // The body is copied so a later request's messages cannot change what an earlier one is recorded as.
    request.body = structuredClone(request.body);
    calls.push(request);
    const step = steps[calls.length - 1];
    if (step === undefined) throw new Error("a request the test did not expect");
    if (step instanceof Error) throw step;
    return typeof step === "function" ? step(request) : step.clone();
  });
  return { fetch, calls };
}

/** A fetch that never answers, and fails the way the platform's does when its signal aborts. */
export function hangingFetch() {
  const calls: Recorded[] = [];
  const fetch = vi.fn((url: string, init: RequestInit) => {
    calls.push({ url, method: init.method, headers: {}, body: JSON.parse(String(init.body)), signal: init.signal ?? undefined });
    return new Promise<Response>((_resolve, reject) => {
      init.signal?.addEventListener("abort", () => reject(init.signal?.reason), { once: true });
    });
  });
  return { fetch, calls };
}

export type Case = {
  evidenceId: string;
  rows: { kind: string; evidence: string; snapshot: unknown; records: number }[];
  result: ReturnType<typeof investigate>;
};

let cached: Promise<Case> | null = null;

/** The synthetic case C17 (a meter whose counter went backwards: a finding, a hypothesis and an escalation) as the investigation view's projection serves it, and the result the deterministic investigator gives it. */
export function syntheticCase(): Promise<Case> {
  cached ??= (async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(CASE_NOW);
    try {
      const captured = await captureAllCases();
      const [record] = captured.C17.records;
      return {
        evidenceId: record.id,
        rows: [{ kind: "evidence_record", evidence: record.id, snapshot: record.snapshot, records: 1 }],
        result: investigate(captured.C17.records),
      };
    } finally {
      vi.useRealTimers();
    }
  })();
  return cached;
}

/** A reader that serves the case's rows for the one registered view, and records every target it was asked for. */
export function caseReads(synthetic: Case, rows: readonly Record<string, unknown>[] = synthetic.rows): ReadPort & { targets: ReadTarget[] } {
  const targets: ReadTarget[] = [];
  return {
    targets,
    async read(target) {
      targets.push(target);
      return { ok: true as const, rows: rows as never, evidenceIds: [synthetic.evidenceId] };
    },
  };
}

export const registry = () => ToolRegistry.define(PRODUCTION_TOOLS, readableViewIds(ASSISTANT_READS));

export type Harnessed = {
  port: ModelPort;
  reports: CallReport[];
  sleeps: number[];
  run(options?: Partial<RunOptions> & { budgets?: Budgets }): Promise<HarnessOutcome>;
};

/**
 * The adapter's port over a fake fetch, run through the real runner, the real registry and the real
 * `investigate_stored` calculation. Markers are sequential, so a request's text can be compared.
 */
export function harnessed(
  fetch: MessagesPortDeps["fetch"],
  synthetic: Case,
  extra: Partial<MessagesPortDeps> & { reads?: ReadPort; tools?: ToolRegistry } = {},
): Harnessed & { reads: ReadPort & { targets?: ReadTarget[] } } {
  const reports: CallReport[] = [];
  const sleeps: number[] = [];
  let marker = 0;
  const { reads = caseReads(synthetic), tools = registry(), ...deps } = extra;
  const port = createMessagesPort({
    credential: new ModelCredential(CANARY),
    options: { model: MODEL },
    fetch,
    sleep: async (ms) => {
      sleeps.push(ms);
    },
    randomId: () => `m${(marker += 1)}`,
    report: (report) => reports.push(report),
    ...deps,
  });
  const harness = createHarness({ registry: tools, reads, model: port });
  return {
    port,
    reports,
    sleeps,
    reads,
    run: (options = {}) =>
      harness.run(
        { scope: SCOPE },
        { budgets: BUDGETS, signal: new AbortController().signal, gate: () => "allow", ...options },
      ),
  };
}

/** The real calculation's own function, to compare what a run computed with what the case computes. */
export const calculate = CALCULATIONS.investigate_stored;

/** The text a final reply carries for `result`, as the model is asked to write it. */
export const resultText = (result: unknown) => JSON.stringify(result);
