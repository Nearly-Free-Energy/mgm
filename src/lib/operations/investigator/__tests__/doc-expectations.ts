/**
 * What docs/investigation-cases.md says each case's result is, for the
 * investigator's tests: the document is read here and parsed by the
 * evaluation library's own parser (`../../evaluation/expectations`), so the
 * tests and a score are held to the same reading of the same text. A helper
 * for cases.test.ts, not production code.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import {
  parseCaseExpectations,
  parseWorkedExamples,
  type CaseExpectation,
} from "../../evaluation/expectations";

const DOC = path.resolve(__dirname, "../../../../../docs/investigation-cases.md");

export type DocExpectation = CaseExpectation;

/** § 2's rows: case id to the expectation its last cell states. */
export function docExpectations(): Record<string, DocExpectation> {
  return parseCaseExpectations(readFileSync(DOC, "utf8"));
}

/** § 4's JSON blocks, in order: examples 1 to 3 (C04, C08, C17). `<e1>` and `<meter>` are left for the caller to fill. */
export function docExamples(): string[] {
  return parseWorkedExamples(readFileSync(DOC, "utf8"));
}
