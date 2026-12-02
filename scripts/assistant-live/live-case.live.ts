/**
 * One synthetic investigation case through MGM's real assistant harness and the real Messages
 * API adapter, with a maintainer's own key from the environment (#133 A3-12). Run it with
 * `scripts/assistant-live/run.sh`; it is not a test of the repository and nothing runs it.
 *
 * What it does. It rebuilds the case's stored evidence the way the investigator's own tests do
 * (synthetic readings from the fixture generator; no database, no installation, no real data),
 * serves it to the run through a reader that offers only the one registered view, and runs the
 * production tool registry, runner, limits (`PROVIDER_BUDGETS`) and adapter against the provider.
 * The model is `MGM_ANTHROPIC_MODEL`, or the default. The proposal is parsed through the result
 * schema and scored with the evaluation library against `docs/investigation-cases.md`.
 *
 * What it prints, and only this: the closed codes of the outcome and the stop reason, counts (model
 * calls, tool calls, tokens, cost in US dollars, milliseconds), one closed outcome per provider
 * call, and for each rubric field whether it was right. It never prints the key, the instructions,
 * a tool's answer, the model's text or the proposal. Everything below is wrapped so that a failure
 * prints a closed code (`script_error`) and not an error message, which could hold any of them.
 *
 * It does not need a disposable installation: the case is synthetic and in-process. To try the route
 * (the confirm step and the digest it requires) against a seeded disposable installation, follow
 * docs/agent-evaluation.md instead, which is the evaluation's own procedure.
 */
import { readFileSync } from "node:fs";
import * as path from "node:path";
import { it, vi } from "vitest";
import { createHarness } from "@/lib/assistant/harness/runner";
import { PRODUCTION_TOOLS } from "@/lib/assistant/harness/production";
import { ToolRegistry, readableViewIds } from "@/lib/assistant/harness/registry";
import type { ReadPort } from "@/lib/assistant/harness/ports";
import { PROCEDURE_VERSION } from "@/lib/assistant/model/procedure";
import { createMessagesPort, type CallReport } from "@/lib/assistant-models/anthropic-messages";
import { MODEL_CONFIG_VERSION } from "@/lib/assistant-models/messages-api";
import { DEFAULT_MODEL, readModelCredential, readModelName } from "@/lib/config/model-provider";
import { ASSISTANT_READS } from "@/lib/gui/assistant-reads";
import { CASE_NOW } from "@/lib/metering/__tests__/investigation-cases.capture";
import { PROVIDER_BUDGETS } from "@/lib/operations/assisted-wiring";
import { CASE_KEYS, parseCaseExpectations, scoreAgainst, type CaseKey } from "@/lib/operations/evaluation";
import { captureAllCases } from "@/lib/operations/investigator/__tests__/case-evidence";

const out = (line: string) => process.stdout.write(`assistant-live: ${line}\n`);

/** Anything a closed code is not. */
const closed = (value: string) => (/^[a-z0-9_.:-]{1,64}$/.test(value) ? value : "other");

it("runs one synthetic case against the provider", async () => {
  try {
    // The same refusals as run.sh, here too, so that running vitest on this file directly
    // meets them: this file is what spends money, run.sh is only one way to reach it.
    if (process.env.CI) return out("refused: in_ci");
    const requested = process.env.MGM_LIVE_CASE ?? "";
    if (!(CASE_KEYS as readonly string[]).includes(requested)) return out("refused: unknown_case");
    const read = readModelCredential();
    if (read.state !== "set") return out(`refused: ${read.state === "unset" ? "no_key" : "bad_key"}`);
    if (process.env.MGM_LIVE_CONFIRM !== "send-synthetic-case") return out("refused: not_confirmed");
    const name = readModelName();
    if (name.state === "invalid") return out("refused: bad_model");
    const model = name.state === "set" ? name.model : DEFAULT_MODEL;

    const caseKey = requested as CaseKey;

    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(CASE_NOW);
    const captured = await captureAllCases().finally(() => vi.useRealTimers());
    const subject = captured[caseKey];
    const [record] = subject.records;
    const rows = [{ kind: "evidence_record", evidence: record.id, snapshot: record.snapshot, records: 1 }];
    const reads: ReadPort = { read: async () => ({ ok: true as const, rows: rows as never, evidenceIds: [record.id] }) };

    const reports: CallReport[] = [];
    const port = createMessagesPort({ credential: read.credential, options: { model }, report: (report) => reports.push(report) });
    const harness = createHarness({ registry: ToolRegistry.define(PRODUCTION_TOOLS, readableViewIds(ASSISTANT_READS)), reads, model: port });
    const started = Date.now();
    const outcome = await harness.run(
      { scope: { microgridId: "11111111-1111-4111-8111-111111111111", operationId: "22222222-2222-4222-8222-222222222222" } },
      { budgets: PROVIDER_BUDGETS, signal: new AbortController().signal, gate: () => "allow" },
    );
    const latency = Date.now() - started;

    out(`case=${caseKey} model=${closed(model)} config=${MODEL_CONFIG_VERSION} procedure=${PROCEDURE_VERSION}`);
    out(`status=${outcome.status} reason=${outcome.status === "stopped" ? outcome.reason : "none"}`);
    const u = outcome.usage;
    out(
      `model_calls=${u.modelCalls} tool_calls=${u.toolCalls} tokens=${u.tokens} output_tokens=${u.outputTokens ?? 0} cost_usd=${u.cost.toFixed(4)} latency_ms=${latency}`,
    );
    out(`provider_calls=${reports.length} outcomes=${reports.map((report) => `${closed(report.outcome)}x${report.attempts}`).join(",") || "none"}`);

    const expectations = parseCaseExpectations(readFileSync(path.resolve(process.cwd(), "docs/investigation-cases.md"), "utf8"));
    const answer =
      outcome.status === "proposed"
        ? outcome.proposal
        : { outcome: null, escalateTo: null, findings: [], hypotheses: [] };
    const scored = scoreAgainst(answer, caseKey, expectations[caseKey]);
    const right = (value: boolean) => (value ? "right" : "wrong");
    out(
      `rubric outcome=${right(scored.outcome.correct)} role=${right(scored.role.correct)} findings=${right(scored.findings.correct)} hypotheses=${right(scored.hypotheses.correct)} abstention=${right(scored.abstention.correct)} fields_correct=${scored.fieldsCorrect}/4`,
    );
  } catch {
    // An error's message can hold anything, a key or a reply included; only the code is printed.
    out("failed: script_error");
  }
});
