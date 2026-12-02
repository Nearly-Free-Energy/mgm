/**
 * The evaluation runner's batch (#133 A3-13): arms 2 and 3 of
 * docs/agent-evaluation.md on the cases given, through an installation's
 * routes, one run record per case, arm and repeat. What it talks to is the
 * `Installation` port, so a test drives it with a double and ./installation.ts
 * drives it over HTTP against a disposable seeded installation.
 *
 * Arm 2 (`deterministic`) is a plain start of an investigation, which stores
 * the investigator's result. It runs twice per case (§ 3): the first run is
 * scored and is the reference citation support compares arm 3 with; the
 * second is the check, and if its stored result differs from the first's, or
 * the first is not right on every field, the batch stops before arm 3. A
 * start that stores no result is a refusal, logged and tried again, as arm
 * 3's are below.
 *
 * Arm 3 (`agent`) is a start with `assist: true`, which captures the day and
 * stops, followed by the assist route, once per repeat, each a fresh
 * investigation (§ 3). Its organizations get the assistant turned on first
 * (§ 2), and the change is logged for the packet.
 *
 * What is a run (§ 3): a run exists when the investigation has a run record
 * (`operation_agent_runs`), which the assist route reserves before its first
 * model call. An assist answered without one, such as the run cap
 * (`agent_run_cap_reached`), the assistant switched off or a capture that
 * failed, is not a run: it is logged as a setup refusal, never scored and
 * never written as a record, and the next invocation with the same output
 * directory tries it again. A run that ends without a result is a record
 * with its stop reason (§ 4), and its investigation, left running, is
 * cancelled after its state is logged, so repeats do not pile up against the
 * 10 running investigations a microgrid may hold. A run cap refusal stops arm
 * 3 in that organization for this invocation: the cap counts runs over 24
 * hours, so the rest wait for a later one (§ 3, as amended by this PR).
 *
 * Nothing here holds a token, a cookie, an operation id or any text an
 * installation answered with: records hold codes and numbers
 * (src/lib/operations/evaluation/run-record.ts), and the log holds codes,
 * case keys and the seeded organizations' ids.
 */
import {
  citationSupport,
  RUN_RECORD_SCHEMA,
  runRecordProblem,
  score,
  STOP_REASONS,
  type CaseExpectation,
  type CaseKey,
  type EvaluationArm,
  type RunRecord,
  type StopReason,
} from "../../src/lib/operations/evaluation/index.ts";
import { siteDayResultSchema, type SiteDayResult } from "../../src/lib/operations/site-day-result.ts";

/** A route's answer: its status and JSON body. A request that got no answer is status 0 with code `network_error`. */
export type RouteAnswer = { status: number; body: Record<string, unknown> };

/** One case on the installation: the case, its microgrid and organization ids, and its pinned date. */
export type CaseTarget = { key: CaseKey; microgridId: string; organizationId: string; date: string };

/** What the runner reads of an investigation's run record. Figures are null while the record is unfinished. */
export type RunRow = {
  harnessId: string;
  harnessVersion: string;
  modelConfigId: string;
  status: string;
  toolCalls: number | null;
  inputTokens: number | null;
  outputTokens: number | null;
  costMicro: number | null;
};

/** The installation, as the runner drives it: the operator's own routes and reads, signed in as the seeded manager. */
export interface Installation {
  pluginEnabled(organizationId: string, plugin: string): Promise<boolean>;
  setPlugin(organizationId: string, plugin: string, enabled: boolean): Promise<RouteAnswer>;
  start(target: CaseTarget, assist: boolean): Promise<RouteAnswer>;
  assist(target: CaseTarget, investigationId: string): Promise<RouteAnswer>;
  cancel(target: CaseTarget, investigationId: string): Promise<RouteAnswer>;
  /** The investigation's status and stored result, read through the operator's own access. */
  readInvestigation(investigationId: string): Promise<{ status: string; result: unknown } | null>;
  readRun(investigationId: string): Promise<RunRow | null>;
  /** When the organization's oldest assisted run in the last 24 hours leaves the cap's window, if it can tell. */
  capFreesAt(organizationId: string): Promise<string | null>;
  /** Milliseconds, for latency. */
  now(): number;
}

/** What the runner logs that is not a run record: closed codes and seeded ids only. */
export type LogEvent =
  | { event: "setting"; organization: string; plugin: string; enabled: boolean }
  | { event: "setup_refused"; arm: EvaluationArm; case: CaseKey; repeat: number; code: string }
  | { event: "cancelled"; arm: EvaluationArm; case: CaseKey; repeat: number; status: string };

/** Where the batch keeps what it writes. The reference results are the maintainer's, never published. */
export interface Store {
  has(arm: EvaluationArm, key: CaseKey, repeat: number): boolean;
  write(record: RunRecord): void;
  reference(key: CaseKey, repeat: number): SiteDayResult | null;
  setReference(key: CaseKey, repeat: number, result: SiteDayResult): void;
  log(event: LogEvent): void;
}

export type BatchOptions = {
  installation: Installation;
  store: Store;
  targets: readonly CaseTarget[];
  expectations: Readonly<Record<string, CaseExpectation>>;
  arms: readonly ("deterministic" | "agent")[];
  agentRepeats: number;
  commit: string;
  seed: string;
  say?: (line: string) => void;
};

export type BatchOutcome = {
  /** Why the batch stopped before arm 3, if it did. */
  stopped: null | { reason: "deterministic_differs" | "deterministic_wrong" | "no_reference"; cases: CaseKey[] };
  /** Organizations whose run cap refused arm 3 in this invocation, with when a slot frees, if known. */
  capped: { organization: string; freesAt: string | null }[];
  /** Arm 3 runs still without a record. */
  remaining: number;
};

/** The deterministic arm runs twice per case: the scored run and its check (§ 3). */
export const DETERMINISTIC_RUNS = 2;

const ASSISTANT = "assistant";
const CAP_REACHED = "agent_run_cap_reached";
const TOKEN = /^[a-z0-9_]{1,64}$/;

/** A refusal's code as the log keeps it: the route's code if it is a token, else its outcome, else the status. */
function codeOf(answer: RouteAnswer): string {
  for (const value of [answer.body.code, answer.body.outcome]) {
    if (typeof value === "string" && TOKEN.test(value)) return value;
  }
  return answer.status === 0 ? "network_error" : `http_${answer.status}`;
}

const idOf = (answer: RouteAnswer): string | null =>
  typeof answer.body.investigation_id === "string" && /^[0-9a-f-]{36}$/.test(answer.body.investigation_id) ? answer.body.investigation_id : null;

/** The result with every citation's evidence id replaced, so two investigations of one day compare equal. */
const withoutEvidenceIds = (result: SiteDayResult): string => JSON.stringify(result).replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}#/g, "<e>#");

/** An identifier token as the run record takes it, or a thrown error naming the field: the runner never writes a model's words. */
function token(value: string, field: string, shape: RegExp): string {
  if (!shape.test(value)) throw new Error(`the run record's ${field} is not an identifier token; the runner writes none it cannot vouch for`);
  return value;
}
const MODEL_ID = /^[a-z0-9][a-z0-9._:/-]{0,63}$/;
const CONFIG_VERSION = /^(?=.*[0-9])[a-z0-9]+(?:[._-][a-z0-9]+){0,4}$/;

export async function runBatch(options: BatchOptions): Promise<BatchOutcome> {
  const { installation, store, targets, expectations, commit, seed } = options;
  const say = options.say ?? (() => {});
  const outcome: BatchOutcome = { stopped: null, capped: [], remaining: 0 };

  const write = (record: RunRecord) => {
    const problem = runRecordProblem(record);
    if (problem) throw new Error(`the runner made an invalid run record for ${record.arm} ${record.case} repeat ${record.repeat}: ${problem}`);
    store.write(record);
  };
  const base = (arm: EvaluationArm, key: CaseKey, repeat: number) =>
    ({ schema: RUN_RECORD_SCHEMA, arm, case: key, repeat, commit, seed, minutes: null }) as const;
  const noAnswer = { outcome: null, role: null, findings: [], hypotheses: [] };
  const answerOf = (result: SiteDayResult) => ({
    outcome: result.outcome,
    role: result.escalateTo,
    findings: result.findings.map((f) => f.cat).sort(),
    hypotheses: result.hypotheses.map((h) => h.code).sort(),
  });
  const call = async (step: () => Promise<RouteAnswer>): Promise<RouteAnswer> => {
    try {
      return await step();
    } catch {
      return { status: 0, body: { code: "network_error" } };
    }
  };
  const storedResult = async (id: string): Promise<SiteDayResult | null> => {
    const read = await installation.readInvestigation(id).catch(() => null);
    const parsed = siteDayResultSchema.safeParse(read?.result);
    return read?.status === "completed" && parsed.success ? parsed.data : null;
  };
  /** Cancels an investigation the run left running, after logging its state. */
  const settle = async (arm: EvaluationArm, target: CaseTarget, repeat: number, id: string | null) => {
    if (!id) return;
    const read = await installation.readInvestigation(id).catch(() => null);
    if (read?.status !== "running") return;
    store.log({ event: "cancelled", arm, case: target.key, repeat, status: read.status });
    await call(() => installation.cancel(target, id));
  };

  // Arm 2.
  if (options.arms.includes("deterministic")) {
    for (let repeat = 1; repeat <= DETERMINISTIC_RUNS; repeat += 1) {
      for (const target of targets) {
        if (store.has("deterministic", target.key, repeat)) continue;
        const started = options.installation.now();
        const answer = await call(() => installation.start(target, false));
        const latencyMs = Math.max(0, Math.round(installation.now() - started));
        const id = idOf(answer);
        const result = answer.status === 201 && answer.body.outcome === "completed" && id ? await storedResult(id) : null;
        if (!result) {
          // The investigator always answers once it has evidence, so a start
          // without a stored result is the installation's refusal (the running
          // bound, a capture that failed), not the arm's answer: logged and
          // tried again by the next invocation, and arm 3 waits for it.
          store.log({ event: "setup_refused", arm: "deterministic", case: target.key, repeat, code: codeOf(answer) });
          await settle("deterministic", target, repeat, id);
          say(`deterministic ${target.key} run ${repeat}: refused (${codeOf(answer)})`);
          continue;
        }
        store.setReference(target.key, repeat, result);
        write({
          ...base("deterministic", target.key, repeat),
          model: null,
          configVersion: null,
          toolCalls: null,
          latencyMs,
          costMicroUsd: null,
          tokensIn: null,
          tokensOut: null,
          unsupportedClaims: 0,
          ...answerOf(result),
          stopReason: "completed",
        });
        say(`deterministic ${target.key} run ${repeat}: ${result.outcome}`);
      }
    }
  }

  if (!options.arms.includes("agent")) return outcome;

  // Arm 2 must be right and repeatable before any arm 3 result is read (§ 3).
  const missing = targets.filter((t) => !store.reference(t.key, 1) || !store.reference(t.key, 2)).map((t) => t.key);
  if (missing.length) return { ...outcome, stopped: { reason: "no_reference", cases: missing } };
  const differs = targets
    .filter((t) => withoutEvidenceIds(store.reference(t.key, 1)!) !== withoutEvidenceIds(store.reference(t.key, 2)!))
    .map((t) => t.key);
  if (differs.length) return { ...outcome, stopped: { reason: "deterministic_differs", cases: differs } };
  const wrong = targets.filter((t) => !score(store.reference(t.key, 1)!, t.key, expectations).correct).map((t) => t.key);
  if (wrong.length) return { ...outcome, stopped: { reason: "deterministic_wrong", cases: wrong } };

  // Arm 3: the assistant on in each organization it runs in (§ 2).
  for (const organization of [...new Set(targets.map((t) => t.organizationId))]) {
    if (await installation.pluginEnabled(organization, ASSISTANT)) continue;
    const answer = await call(() => installation.setPlugin(organization, ASSISTANT, true));
    if (answer.status !== 200) throw new Error(`the assistant could not be turned on in organization ${organization}: ${codeOf(answer)}`);
    store.log({ event: "setting", organization, plugin: ASSISTANT, enabled: true });
    say(`assistant turned on in organization ${organization}`);
  }

  const capped = new Set<string>();
  for (let repeat = 1; repeat <= options.agentRepeats; repeat += 1) {
    for (const target of targets) {
      if (store.has("agent", target.key, repeat)) continue;
      if (capped.has(target.organizationId)) {
        outcome.remaining += 1;
        continue;
      }
      const refused = async (code: string, id: string | null) => {
        store.log({ event: "setup_refused", arm: "agent", case: target.key, repeat, code });
        say(`agent ${target.key} repeat ${repeat}: refused before a run (${code})`);
        await settle("agent", target, repeat, id);
        outcome.remaining += 1;
      };

      const started = installation.now();
      const start = await call(() => installation.start(target, true));
      const id = idOf(start);
      if (!(start.status === 201 && start.body.outcome === "captured" && id)) {
        await refused(codeOf(start), id);
        continue;
      }
      const answer = await call(() => installation.assist(target, id));
      const latencyMs = Math.max(0, Math.round(installation.now() - started));
      const run = await installation.readRun(id).catch(() => null);
      if (!run) {
        const code = codeOf(answer);
        await refused(code, id);
        if (code === CAP_REACHED) {
          capped.add(target.organizationId);
          outcome.capped.push({ organization: target.organizationId, freesAt: await installation.capFreesAt(target.organizationId).catch(() => null) });
        }
        continue;
      }

      const identity = {
        model: token(run.modelConfigId, "model", MODEL_ID),
        configVersion: token(`${run.harnessId}-${run.harnessVersion}`, "configuration version", CONFIG_VERSION),
        toolCalls: run.toolCalls,
        latencyMs,
        costMicroUsd: run.costMicro,
        tokensIn: run.inputTokens,
        tokensOut: run.outputTokens,
      };
      const result = answer.status === 200 && answer.body.outcome === "completed" ? await storedResult(id) : null;
      if (result) {
        const support = citationSupport(result, store.reference(target.key, 1)!);
        write({ ...base("agent", target.key, repeat), ...identity, ...answerOf(result), unsupportedClaims: support.unsupported, stopReason: "completed" });
        say(`agent ${target.key} repeat ${repeat}: ${result.outcome}`);
        continue;
      }
      const reason = answer.body.stop_reason;
      const stopReason: StopReason =
        typeof reason === "string" && reason !== "completed" && (STOP_REASONS as readonly string[]).includes(reason) ? (reason as StopReason) : "unexpected_answer";
      write({ ...base("agent", target.key, repeat), ...identity, ...noAnswer, unsupportedClaims: 0, stopReason });
      say(`agent ${target.key} repeat ${repeat}: no result (${stopReason})`);
      await settle("agent", target, repeat, id);
    }
  }
  outcome.capped = outcome.capped.filter((c, i, all) => all.findIndex((o) => o.organization === c.organization) === i);
  return outcome;
}
