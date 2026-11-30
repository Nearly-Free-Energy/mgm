/**
 * What docs/investigation-cases.md says each case's result is, read from the
 * document itself so the investigator's tests hold it to the text and not to
 * a copy: § 2's "Expected result" cell of each case, and § 4's three worked
 * answers. A helper for cases.test.ts, not production code.
 *
 * A cell names its outcome, its role, its finding categories and its
 * hypothesis codes in backticks, among other words (`against`, `confirmBy`,
 * rule names); each backticked word is classed by the closed list it belongs
 * to, and the rest is ignored. If a cell comes to name a code in a sentence
 * that is not an expectation ("R2 does not apply to `meter_comms_loss`"),
 * this reads it as one, and the case fails until the test says otherwise.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import {
  RESULT_CATEGORIES,
  RESULT_ESCALATE_TO,
  RESULT_HYPOTHESES,
  RESULT_OUTCOMES,
  type ResultCategory,
  type ResultHypothesisCode,
  type ResultOutcome,
  type ResultRole,
} from "../../site-day-result";

const DOC = path.resolve(__dirname, "../../../../../docs/investigation-cases.md");

export type DocExpectation = {
  outcome: ResultOutcome;
  escalateTo: ResultRole | null;
  categories: ResultCategory[];
  hypotheses: ResultHypothesisCode[];
};

const words = (cell: string): string[] => [...cell.matchAll(/`([a-z_]+)`/g)].map((m) => m[1]);
const among = <T extends string>(list: readonly T[], found: string[]): T[] =>
  [...new Set(found)].filter((w): w is T => (list as readonly string[]).includes(w)).sort();

/** § 2's rows: case id to the expectation its last cell states. */
export function docExpectations(): Record<string, DocExpectation> {
  const out: Record<string, DocExpectation> = {};
  for (const line of readFileSync(DOC, "utf8").split("\n")) {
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

/** § 4's JSON blocks, in order: examples 1 to 3 (C04, C08, C17). `<e1>` and `<meter>` are left for the caller to fill. */
export function docExamples(): string[] {
  const text = readFileSync(DOC, "utf8");
  const section = text.slice(text.indexOf("## 4. Example answers"), text.indexOf("## 5. Manual baseline"));
  return [...section.matchAll(/```json\n([\s\S]*?)\n```/g)].map((m) => m[1]);
}
