/**
 * What docs/investigation-cases.md says each case's result is, read from the
 * document's own text so a score is held to the document and not to a copy:
 * § 2's "Expected result" cell of each case, and § 4's three worked answers.
 *
 * Pure: the text arrives as a parameter and nothing here reads a file, the
 * clock or the network, so the scoring library can run outside CI. The
 * investigator's tests feed it the document through
 * `investigator/__tests__/doc-expectations.ts`; a runner outside CI reads the
 * document itself and passes the text in.
 *
 * A cell names its outcome, its role, its finding categories and its
 * hypothesis codes in backticks, among other words (`against`, `confirmBy`,
 * rule names); each backticked word is classed by the closed list it belongs
 * to, and the rest is ignored. If a cell comes to name a code in a sentence
 * that is not an expectation ("R2 does not apply to `meter_comms_loss`"),
 * this reads it as one, and the case fails until the test says otherwise.
 */
import {
  RESULT_CATEGORIES,
  RESULT_ESCALATE_TO,
  RESULT_HYPOTHESES,
  RESULT_OUTCOMES,
  type ResultCategory,
  type ResultHypothesisCode,
  type ResultOutcome,
  type ResultRole,
} from "../site-day-result";

/** The 24 cases of docs/investigation-cases.md § 2, C01 to C24; a test holds this list to the document and to the fixture's pins. */
export const CASE_KEYS = [
  "C01",
  "C02",
  "C03",
  "C04",
  "C05",
  "C06",
  "C07",
  "C08",
  "C09",
  "C10",
  "C11",
  "C12",
  "C13",
  "C14",
  "C15",
  "C16",
  "C17",
  "C18",
  "C19",
  "C20",
  "C21",
  "C22",
  "C23",
  "C24",
] as const;
export type CaseKey = (typeof CASE_KEYS)[number];

/** The answer § 2 expects of one case, in the result's own vocabulary. */
export type CaseExpectation = {
  outcome: ResultOutcome;
  escalateTo: ResultRole | null;
  categories: ResultCategory[];
  hypotheses: ResultHypothesisCode[];
};

const words = (cell: string): string[] => [...cell.matchAll(/`([a-z_]+)`/g)].map((m) => m[1]);
const among = <T extends string>(list: readonly T[], found: string[]): T[] =>
  [...new Set(found)].filter((w): w is T => (list as readonly string[]).includes(w)).sort();

/** § 2's rows: case id to the expectation its last cell states. Throws when a row names no outcome. */
export function parseCaseExpectations(markdown: string): Record<string, CaseExpectation> {
  const out: Record<string, CaseExpectation> = {};
  for (const line of markdown.split("\n")) {
    if (!/^\|\s*C\d\d\b/.test(line)) continue;
    const cells = line.split("|").slice(1, -1).map((c) => c.trim());
    if (cells.length < 5) continue;
    const found = words(cells[4]);
    const outcome = found.find((w): w is ResultOutcome => (RESULT_OUTCOMES as readonly string[]).includes(w));
    if (!outcome) throw new Error(`${cells[0]}'s expected result names no outcome`);
    out[/^(C\d\d)/.exec(cells[0])![1]] = {
      outcome,
      escalateTo: among(RESULT_ESCALATE_TO, found)[0] ?? null,
      categories: among(RESULT_CATEGORIES, found),
      hypotheses: among(RESULT_HYPOTHESES, found),
    };
  }
  return out;
}

/** Where a case runs: § 2's "Microgrid, date" cell, the microgrid's two hexadecimal digits and the pinned date. */
export type CaseDay = { microgrid: string; date: string };

/**
 * § 2's rows: case id to the microgrid and date its second cell names
 * (`01, 2026-09-04`). Throws when a case row's cell has another shape, so a
 * reworded table fails here rather than running a case on the wrong day.
 */
export function parseCaseDays(markdown: string): Record<string, CaseDay> {
  const out: Record<string, CaseDay> = {};
  for (const line of markdown.split("\n")) {
    if (!/^\|\s*C\d\d\b/.test(line)) continue;
    const cells = line.split("|").slice(1, -1).map((c) => c.trim());
    if (cells.length < 5) continue;
    const day = /^([0-9a-f]{2}), (\d{4}-\d{2}-\d{2})$/.exec(cells[1]);
    if (!day) throw new Error(`${cells[0]}'s microgrid and date are not "nn, YYYY-MM-DD"`);
    out[/^(C\d\d)/.exec(cells[0])![1]] = { microgrid: day[1], date: day[2] };
  }
  return out;
}

/**
 * § 4's JSON blocks, in order: examples 1 to 3 (C04, C08, C17). `<e1>` and
 * `<meter>` are left for the caller to fill. If the document renames its
 * "Example answers" or "Manual baseline" headings, this finds no blocks.
 */
export function parseWorkedExamples(markdown: string): string[] {
  const section = markdown.slice(markdown.indexOf("## 4. Example answers"), markdown.indexOf("## 5. Manual baseline"));
  return [...section.matchAll(/```json\n([\s\S]*?)\n```/g)].map((m) => m[1]);
}
