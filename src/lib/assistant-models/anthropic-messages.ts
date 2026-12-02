/**
 * The Claude Messages API as the harness's `ModelPort` (#133 A3-12, ADR-009
 * decisions 4 to 6): one hand-written tool loop over plain `fetch`, no
 * dependency, no vendor tool. This is the one file that reads the installation's
 * credential (`reveal()`) and the one file in `src/lib/assistant`,
 * `src/lib/operations` and `src/lib/assistant-models` that makes a network
 * call; `model-provider-boundary.test.ts` and `adapter-egress.test.ts` pin
 * both, and `fetch` is a parameter so that a test's fake is the only egress
 * a test has.
 *
 * What it owns, and what it leaves to the runner:
 *
 * - It owns the conversation of one run: the first message, each reply's
 *   content kept exactly as it came (the vendor requires thinking blocks to
 *   go back unchanged), and each tool's answer as the text of a delimited
 *   untrusted-data block (`@/lib/assistant/model/context`). The port is made
 *   for one run and holds that conversation for the length of it, in memory,
 *   and nowhere else.
 * - It owns the request (`messages-api.ts`) and the retry: at most three
 *   attempts, only for 429, 408, 5xx and a network error (a refused request, a
 *   refused key or a refusal by the model is never repeated), by the
 *   provider's `retry-after` when it gives one and a short backoff when not,
 *   and never past what is left of the run's wall clock: a wait that would
 *   not fit is not waited, and the call fails with the closed code it was
 *   failing with.
 * - It leaves every limit to the runner (`runner.ts`): the model-call, tool-
 *   call, wall-clock, token and cost caps, the abort signal, the gate and the
 *   registry. It reports each call's usage, which the runner counts, and its
 *   signal ends the in-flight request.
 * - Every failure is a `ModelCallError` with a closed code. Whatever the
 *   provider said (a message, a body, a header, a request id) and whatever
 *   the platform's `fetch` threw is discarded, so none can reach a trace, a
 *   log, an error or an answer. The runner reads any throw as
 *   `adapter_failed`, and an abort as the run's own.
 * - It logs one line per call of counts and a closed outcome, and nothing
 *   else: no key, no prompt, no tool answer, no model text.
 *
 * Pure of state across runs: nothing here is shared between two ports.
 *
 * If this file starts keeping the revealed key in an object that is logged or
 * thrown, or reading a reply's body for an error, the credential's and the
 * failures' guarantees stop holding: revisit `credential.ts`, the canary test
 * and `messages-api.ts` with it.
 */
import "server-only";

import type { ModelCredential } from "@/lib/assistant/model/credential";
import { renderToolResult } from "@/lib/assistant/model/context";
import { PROCEDURE_TEXT, KICKOFF_TEXT } from "@/lib/assistant/model/procedure";
import type { ModelProviderOptions } from "@/lib/assistant/model/providers";
import type { ModelInput, ModelPort, ModelStep, StepUsage } from "@/lib/assistant/harness/ports";
import { ANTHROPIC_HOST } from "@/lib/config/model-provider";
import {
  API_VERSION,
  MESSAGES_PATH,
  ModelCallError,
  RETRYABLE,
  buildRequestBody,
  codeForStatus,
  proposalOf,
  readReply,
  retryAfterMs,
  type ProviderErrorCode,
} from "./messages-api";

export type FetchLike = (url: string, init: RequestInit) => Promise<Response>;

/** What one call reports for the log: counts and a closed outcome. */
export type CallReport = {
  readonly model: string;
  readonly outcome: "ok" | ProviderErrorCode;
  readonly attempts: number;
  readonly latencyMs: number;
  readonly inputTokens: number;
  readonly outputTokens: number;
};

export const MAX_ATTEMPTS = 3;
/** The longest wait a `retry-after` is honoured for; a longer one is a reason to stop, not to sleep. */
export const MAX_RETRY_DELAY_MS = 30_000;
const BACKOFF_MS = [1_000, 2_000];

export type MessagesPortDeps = {
  readonly credential: ModelCredential;
  readonly options: ModelProviderOptions;
  /** The only way out of the process. The platform's `fetch` when omitted; a test passes a recorded fake. */
  readonly fetch?: FetchLike;
  /** Waits, ending early (by rejecting) when the signal aborts. A timer when omitted. */
  readonly sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
  /** Milliseconds since any fixed point, and wall-clock milliseconds for a `retry-after` date. */
  readonly now?: () => number;
  /** Chooses the marker of each tool answer's data block; random when omitted. */
  readonly randomId?: () => string;
  /** Receives each call's report. One structured log line when omitted. */
  readonly report?: (report: CallReport) => void;
};

const ENDPOINT = `https://${ANTHROPIC_HOST}${MESSAGES_PATH}`;

function sleepFor(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    if (signal.aborted) return reject(signal.reason);
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

function logCall(report: CallReport): void {
  console.info(JSON.stringify({ event: "assistant.model_call", ...report }));
}

type Pending = { readonly ids: readonly string[] };

type Attempt =
  | { readonly ok: true; readonly json: unknown }
  | { readonly ok: false; readonly code: ProviderErrorCode; readonly headers: Headers | null; readonly final: boolean };

export function createMessagesPort(deps: MessagesPortDeps): ModelPort {
  const { credential, options } = deps;
  const send = deps.fetch ?? ((url, init) => globalThis.fetch(url, init));
  const sleep = deps.sleep ?? sleepFor;
  const clock = deps.now ?? Date.now;
  const report = deps.report ?? logCall;

  // The conversation of this run, and how much of the runner's observations it has taken in.
  const messages: unknown[] = [{ role: "user", content: KICKOFF_TEXT }];
  let delivered = 0;
  let pending: Pending | null = null;

  /** One request, read for its status and nothing else when it fails. An abort is rethrown as it came. */
  async function attemptOnce(body: string, signal: AbortSignal): Promise<Attempt> {
    let response: Response;
    try {
      // The key is revealed here, for this request's header, and held in no object that outlives it.
      response = await send(ENDPOINT, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "anthropic-version": API_VERSION,
          "x-api-key": credential.reveal(),
        },
        body,
        signal,
        redirect: "error",
        cache: "no-store",
      });
    } catch (error) {
      if (signal.aborted) throw error;
      // Whatever the platform's fetch threw says nothing MGM keeps.
      return { ok: false, code: "network", headers: null, final: false };
    }
    if (response.ok) {
      try {
        return { ok: true, json: await response.json() };
      } catch (error) {
        if (signal.aborted) throw error;
        return { ok: false, code: "malformed", headers: null, final: true };
      }
    }
    // The body of an error is never read: only its status and two headers decide anything.
    void response.body?.cancel().catch(() => {});
    return {
      ok: false,
      code: codeForStatus(response.status),
      headers: response.headers,
      final: response.headers.get("x-should-retry") === "false",
    };
  }

  /** The request with its retries: the reply's JSON, or a `ModelCallError` with the attempts made. */
  async function call(body: string, signal: AbortSignal, remainingMs: number | undefined): Promise<{ json: unknown; attempts: number }> {
    const started = clock();
    for (let attempt = 1; ; attempt++) {
      const result = await attemptOnce(body, signal);
      if (result.ok) return { json: result.json, attempts: attempt };
      if (result.final || !RETRYABLE.has(result.code) || attempt >= MAX_ATTEMPTS) throw new ModelCallError(result.code, attempt);
      const asked = result.headers ? retryAfterMs(result.headers.get("retry-after"), clock()) : null;
      const delay = asked ?? BACKOFF_MS[Math.min(attempt - 1, BACKOFF_MS.length - 1)];
      const left = (remainingMs ?? Number.POSITIVE_INFINITY) - (clock() - started);
      if (delay > MAX_RETRY_DELAY_MS || delay >= left) throw new ModelCallError(result.code, attempt);
      await sleep(delay, signal);
    }
  }

  return {
    async next(input: ModelInput, signal: AbortSignal): Promise<ModelStep> {
      const callStarted = clock();

      // What the previous reply asked for is answered by what the runner observed since, in order.
      if (pending !== null) {
        const fresh = input.observations.slice(delivered);
        if (fresh.length !== pending.ids.length) throw new ModelCallError("inconsistent");
        messages.push({
          role: "user",
          content: pending.ids.map((id, index) => ({
            type: "tool_result",
            tool_use_id: id,
            content: renderToolResult(fresh[index], deps.randomId),
          })),
        });
        delivered = input.observations.length;
        pending = null;
      } else if (messages.length !== 1) {
        throw new ModelCallError("inconsistent");
      }

      const body = JSON.stringify(
        buildRequestBody({
          model: options.model,
          system: PROCEDURE_TEXT,
          messages,
          tools: input.tools,
        }),
      );

      let attempts = 1;
      try {
        const answered = await call(body, signal, input.remainingMs);
        attempts = answered.attempts;
        const reply = readReply(options.model, answered.json);
        report({
          model: options.model,
          outcome: "ok",
          attempts,
          latencyMs: Math.max(0, Math.round(clock() - callStarted)),
          inputTokens: reply.usage.tokens - (reply.usage.outputTokens ?? 0),
          outputTokens: reply.usage.outputTokens ?? 0,
        });
        const usage: StepUsage = reply.usage;
        if (reply.kind === "tool_calls") {
          // The reply goes back as it came, so the next request extends this one and edits nothing in it.
          messages.push({ role: "assistant", content: reply.content });
          pending = { ids: reply.calls.map((use) => use.id) };
          return { kind: "tool_calls", calls: reply.calls.map((use) => ({ tool: use.name, args: use.input })), usage };
        }
        return { kind: "proposal", result: proposalOf(reply.text), usage };
      } catch (error) {
        if (signal.aborted) throw error;
        const code = error instanceof ModelCallError ? error.code : "malformed";
        const billed = error instanceof ModelCallError ? error.usage : undefined;
        report({
          model: options.model,
          outcome: code,
          attempts: Math.max(attempts, error instanceof ModelCallError ? error.attempts : 0),
          latencyMs: Math.max(0, Math.round(clock() - callStarted)),
          inputTokens: billed ? billed.tokens - (billed.outputTokens ?? 0) : 0,
          outputTokens: billed?.outputTokens ?? 0,
        });
        throw error instanceof ModelCallError ? error : new ModelCallError(code);
      }
    },
  };
}
