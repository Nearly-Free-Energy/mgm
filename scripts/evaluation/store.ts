/**
 * The evaluation runner's output directory. One directory is one evaluation:
 * a commit, a fixture seed and a number of repeats, fixed by the first
 * invocation and checked by every later one, so passes split over days (the
 * run cap, docs/agent-evaluation.md § 3) add to the same evaluation and
 * never mix two.
 *
 *   evaluation.json        the commit, seed, repeats and cases
 *   records/<arm>-<case>-r<n>.json   one run record each: public, the packet's source
 *   log.jsonl              settings changed, refusals before a run, cancels: public
 *   private/               arm 2's stored results, the reference for citation
 *                          support, and the arm 3 runs started and not yet
 *                          recorded. They hold evidence pointers and
 *                          investigation ids, so they stay on the
 *                          maintainer's machine with any trace (§ 9).
 *   packet.md              the rendered packet
 */
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import {
  CASE_KEYS,
  runRecordProblem,
  type CaseKey,
  type EvaluationArm,
  type RunRecord,
  type SettingChange,
  type SetupRefusal,
} from "../../src/lib/operations/evaluation/index.ts";
import { siteDayResultSchema, type SiteDayResult } from "../../src/lib/operations/site-day-result.ts";
import type { LogEvent, PendingRun, Store } from "./batch.ts";

export type Evaluation = { commit: string; seed: string; agentRepeats: number; cases: CaseKey[] };

const MANIFEST = "evaluation.json";

/** A file's text, or null when there is no such file: read once, with no separate check that it exists to race with. */
function readIfPresent(file: string): string | null {
  try {
    return readFileSync(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

/** Opens `dir`, creating it for `evaluation` if it is new, or refusing if it holds another evaluation. */
export function openStore(dir: string, evaluation: Evaluation): FileStore {
  const manifest = path.join(dir, MANIFEST);
  const text = readIfPresent(manifest);
  if (text !== null) {
    const held = JSON.parse(text) as Evaluation;
    for (const field of ["commit", "seed", "agentRepeats"] as const) {
      if (held[field] !== evaluation[field]) {
        throw new Error(`${dir} holds an evaluation with another ${field} (${String(held[field])}); use a new --out for this one`);
      }
    }
    const cases = [...new Set([...held.cases, ...evaluation.cases])];
    writeFileSync(manifest, `${JSON.stringify({ ...held, cases: CASE_KEYS.filter((k) => cases.includes(k)) }, null, 2)}\n`);
  } else {
    mkdirSync(dir, { recursive: true });
    if (readdirSync(dir).length > 0) throw new Error(`${dir} is not empty and holds no evaluation; use a new --out`);
    // `wx` creates the manifest only if no other invocation did in the meantime.
    writeFileSync(manifest, `${JSON.stringify(evaluation, null, 2)}\n`, { flag: "wx" });
  }
  return new FileStore(dir);
}

/** `dir`'s evaluation, or null when it holds none, without changing it. */
export function findEvaluation(dir: string): Evaluation | null {
  const text = readIfPresent(path.join(dir, MANIFEST));
  return text === null ? null : (JSON.parse(text) as Evaluation);
}

/** Reads `dir`'s evaluation without changing it, refusing a directory that holds none. */
export function readEvaluation(dir: string): Evaluation {
  const evaluation = findEvaluation(dir);
  if (!evaluation) throw new Error(`${dir} holds no evaluation (no ${MANIFEST})`);
  return evaluation;
}

export class FileStore implements Store {
  readonly dir: string;
  constructor(dir: string) {
    this.dir = dir;
    for (const sub of ["records", "private"]) mkdirSync(path.join(dir, sub), { recursive: true });
  }

  private recordPath(arm: EvaluationArm, key: CaseKey, repeat: number) {
    return path.join(this.dir, "records", `${arm}-${key}-r${repeat}.json`);
  }
  private referencePath(key: CaseKey, repeat: number) {
    return path.join(this.dir, "private", `deterministic-${key}-r${repeat}.result.json`);
  }
  private pendingPath(key: CaseKey, repeat: number) {
    return path.join(this.dir, "private", `pending-agent-${key}-r${repeat}.json`);
  }

  pending(): PendingRun[] {
    const dir = path.join(this.dir, "private");
    return readdirSync(dir)
      .filter((f) => /^pending-agent-C\d\d-r\d+\.json$/.test(f))
      .sort()
      .map((f) => JSON.parse(readFileSync(path.join(dir, f), "utf8")) as PendingRun);
  }

  setPending(run: PendingRun): void {
    writeFileSync(this.pendingPath(run.case, run.repeat), `${JSON.stringify(run, null, 2)}\n`);
  }

  clearPending(key: CaseKey, repeat: number): void {
    rmSync(this.pendingPath(key, repeat), { force: true });
  }

  has(arm: EvaluationArm, key: CaseKey, repeat: number): boolean {
    return existsSync(this.recordPath(arm, key, repeat));
  }

  write(record: RunRecord): void {
    writeFileSync(this.recordPath(record.arm, record.case, record.repeat), `${JSON.stringify(record, null, 2)}\n`);
  }

  reference(key: CaseKey, repeat: number): SiteDayResult | null {
    const text = readIfPresent(this.referencePath(key, repeat));
    if (text === null) return null;
    const parsed = siteDayResultSchema.safeParse(JSON.parse(text));
    return parsed.success ? parsed.data : null;
  }

  setReference(key: CaseKey, repeat: number, result: SiteDayResult): void {
    writeFileSync(this.referencePath(key, repeat), `${JSON.stringify(result, null, 2)}\n`);
  }

  log(event: LogEvent): void {
    appendFileSync(path.join(this.dir, "log.jsonl"), `${JSON.stringify({ at: new Date().toISOString(), ...event })}\n`);
  }

  /** Every record, each checked against the schema: a file someone edited into another shape is refused, not published. */
  records(): RunRecord[] {
    const dir = path.join(this.dir, "records");
    return readdirSync(dir)
      .filter((f) => f.endsWith(".json"))
      .sort()
      .map((f) => {
        const record = JSON.parse(readFileSync(path.join(dir, f), "utf8")) as unknown;
        const problem = runRecordProblem(record);
        if (problem) throw new Error(`records/${f} is not a run record: ${problem}`);
        return record as RunRecord;
      });
  }

  events(): LogEvent[] {
    return (readIfPresent(path.join(this.dir, "log.jsonl")) ?? "")
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line) as LogEvent);
  }

  /** When each invocation began, from the log. */
  passes(): string[] {
    return this.events().flatMap((e) => (e.event === "pass" && "at" in e ? [String((e as { at: unknown }).at)] : []));
  }

  setupRefusals(): SetupRefusal[] {
    return this.events().flatMap((e) => (e.event === "setup_refused" ? [{ arm: e.arm, case: e.case, repeat: e.repeat, code: e.code }] : []));
  }

  changes(): SettingChange[] {
    return this.events().flatMap((e) => (e.event === "setting" ? [{ organization: e.organization, plugin: e.plugin, enabled: e.enabled }] : []));
  }

  writePacket(markdown: string): string {
    const file = path.join(this.dir, "packet.md");
    writeFileSync(file, markdown);
    return file;
  }
}
