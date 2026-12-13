/**
 * The answer form of the manual arm (docs/investigation-cases.md § 5,
 * docs/agent-evaluation.md § 6): a Markdown table, one row per case, that the
 * operator fills in the result's vocabulary as they answer and the scorer
 * completes with the count of unsupported claims, and the reader that turns
 * a filled form into the arm's run records.
 *
 * The form has no column for notes. The claims the operator writes down, and
 * the figure each rests on, stay with the scorer, who counts the unsupported
 * ones into the last column: a run record holds no free text
 * (./run-record.ts), and the packet publishes the records.
 *
 * Pure: no file, clock, network or model.
 */
import { RESULT_CATEGORIES, RESULT_ESCALATE_TO, RESULT_HYPOTHESES, RESULT_OUTCOMES } from "../site-day-result";
import { CASE_KEYS, type CaseKey } from "./expectations";
import { RUN_RECORD_SCHEMA, runRecordProblem, type RunRecord } from "./run-record";

export const ANSWER_FORM_COLUMNS = ["Case", "Minutes", "Outcome", "Role", "Findings", "Hypotheses", "Unsupported claims"] as const;

const list = (codes: readonly string[]) => codes.map((c) => `\`${c}\``).join(", ");

/** The blank form for `cases`, with the codes each column takes. */
export function renderAnswerForm(cases: readonly CaseKey[] = CASE_KEYS): string {
  return [
    "# A3 manual arm: answer form",
    "",
    "One row per case, filled as `docs/investigation-cases.md` § 5 says. Leave a case's row empty if it was not answered.",
    "",
    "- **Minutes:** the time on the timer, as a number (`6.5`).",
    `- **Outcome:** one of ${list(RESULT_OUTCOMES)}.`,
    `- **Role:** when escalating, one of ${list(RESULT_ESCALATE_TO)}; otherwise \`none\`.`,
    `- **Findings:** the categories, separated by commas, from ${list(RESULT_CATEGORIES)}; \`none\` for none.`,
    `- **Hypotheses:** the codes, separated by commas, from ${list(RESULT_HYPOTHESES)}; \`none\` for none.`,
    "- **Unsupported claims:** filled by the scorer, not the operator: the number of claims with no figure behind them.",
    "",
    "Write no notes in this file. The claims and the figure each rests on stay with the scorer.",
    "",
    `| ${ANSWER_FORM_COLUMNS.join(" | ")} |`,
    `|${ANSWER_FORM_COLUMNS.map(() => "---").join("|")}|`,
    ...cases.map((key) => `| ${key} |${" |".repeat(ANSWER_FORM_COLUMNS.length - 1)}`),
    "",
  ].join("\n");
}

export type AnswerFormReading = {
  /** One manual record per answered case, in case order. */
  records: RunRecord[];
  /** Cases whose row is empty. */
  unanswered: CaseKey[];
  /** What is wrong, as `<case> <column>: <rule>`, never the text written there. */
  problems: string[];
};

const blank = (cell: string) => cell === "" || cell === "-" || cell === "–";
const bare = (cell: string) => cell.replace(/^`|`$/g, "");
const codesIn = (cell: string): string[] =>
  blank(cell) || cell === "none" ? [] : cell.split(/[\s,]+/).map((w) => w.replace(/^`|`$/g, "")).filter(Boolean);

/**
 * The records of a filled form, made on `commit` with `seed` (the fixture
 * seed the installation ran). A row with a problem gives no record; every
 * problem is reported, so the scorer fixes the form once.
 */
export function readAnswerForm(markdown: string, { commit, seed }: { commit: string; seed: string }): AnswerFormReading {
  const rows = new Map<string, string[]>();
  const problems: string[] = [];
  for (const line of markdown.split("\n")) {
    if (!/^\|\s*C\d\d\s*\|/.test(line)) continue;
    const cells = line.split("|").slice(1, -1).map((c) => c.trim());
    const key = cells[0];
    if (!(CASE_KEYS as readonly string[]).includes(key)) {
      problems.push(`a row names a case outside C01 to C24`);
      continue;
    }
    if (rows.has(key)) problems.push(`${key}: the case has more than one row`);
    if (cells.length !== ANSWER_FORM_COLUMNS.length) {
      problems.push(`${key}: the row has ${cells.length} cells, not ${ANSWER_FORM_COLUMNS.length}`);
      continue;
    }
    rows.set(key, cells);
  }

  const records: RunRecord[] = [];
  const unanswered: CaseKey[] = [];
  for (const key of CASE_KEYS) {
    const cells = rows.get(key);
    if (!cells || cells.slice(1).every(blank)) {
      unanswered.push(key);
      continue;
    }
    const [, minutesCell, outcomeCell, roleCell, findingsCell, hypothesesCell, unsupportedCell] = cells.map(bare);
    const before = problems.length;
    const problem = (column: string, rule: string) => problems.push(`${key} ${column}: ${rule}`);

    const minutes = Number(minutesCell);
    if (blank(minutesCell) || !Number.isFinite(minutes) || minutes < 0) problem("Minutes", "a number of minutes, 0 or more");
    const outcome = (RESULT_OUTCOMES as readonly string[]).includes(outcomeCell) ? outcomeCell : null;
    if (!outcome) problem("Outcome", `one of ${RESULT_OUTCOMES.join(", ")}`);
    // An answered row says `none` where it means none: an empty cell is a cell forgotten, not an answer.
    const role = roleCell === "none" ? null : roleCell;
    if (blank(roleCell) || (role !== null && !(RESULT_ESCALATE_TO as readonly string[]).includes(role))) problem("Role", `none, or one of ${RESULT_ESCALATE_TO.join(", ")}`);
    const findings = codesIn(findingsCell);
    if (blank(findingsCell) || findings.some((c) => !(RESULT_CATEGORIES as readonly string[]).includes(c))) problem("Findings", "categories from the list, or none");
    const hypotheses = codesIn(hypothesesCell);
    if (blank(hypothesesCell) || hypotheses.some((c) => !(RESULT_HYPOTHESES as readonly string[]).includes(c))) problem("Hypotheses", "hypothesis codes from the list, or none");
    const unsupported = Number(unsupportedCell);
    if (blank(unsupportedCell) || !Number.isInteger(unsupported) || unsupported < 0) problem("Unsupported claims", "the scorer's count, a whole number");
    if (problems.length > before) continue;

    const record = {
      schema: RUN_RECORD_SCHEMA,
      arm: "manual",
      case: key,
      repeat: 1,
      commit,
      seed,
      model: null,
      configVersion: null,
      outcome,
      role,
      findings: [...new Set(findings)].sort(),
      hypotheses: [...new Set(hypotheses)].sort(),
      unsupportedClaims: unsupported,
      minutes,
      toolCalls: null,
      latencyMs: null,
      costMicroUsd: null,
      tokensIn: null,
      tokensOut: null,
      stopReason: "completed",
    };
    const invalid = runRecordProblem(record);
    if (invalid) {
      problems.push(`${key}: the answer breaks the run record's rule at ${invalid}`);
      continue;
    }
    records.push(record as RunRecord);
  }
  return { records, unanswered, problems };
}
