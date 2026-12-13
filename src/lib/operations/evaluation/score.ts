/**
 * The operator rubric of #133 A3 (docs/investigation-cases.md § 6 item 5, and
 * the scoring paragraph of § 5): per case, outcome and role exactly, findings
 * and hypotheses as sets, and correct abstention. The same function scores
 * all three arms, so a difference between them is a difference in answers and
 * not in how they were marked.
 *
 * What it scores. An answer is an outcome, a role, a set of finding
 * categories and a set of hypothesis codes: the whole of what
 * `site-day-result/1` says about a day apart from its citations, which this
 * does not judge (the database checks that each resolves; whether a citation
 * supports its claim is a reader's question, not this rubric's). A field is
 * right or wrong; a set is right only when it has no member missing and none
 * extra, and both differences are returned, so a report can say what was
 * missed and what was invented.
 *
 * Abstention. § 6 item 5: correct abstention is `evidence_limited` where § 2
 * expects it, without a guessed cause. It is returned beside the four fields
 * and not as a fifth, because it is a reading of them: an answer that
 * abstains where the case expects an answer is wrong in `outcome` and in
 * `abstention`, and counting both would count one mistake twice in
 * `fieldsCorrect`. A guessed cause is a role, or a hypothesis code, that § 2 does
 * not expect for the case. A case whose expected result is `evidence_limited`
 * with hypotheses (C16's contested one) still allows those hypotheses; only
 * another is a guess. If § 2 comes to expect an abstention that carries a
 * role, revisit this definition.
 *
 * Pure: no file, clock, network or model. The expectations are a parameter
 * (`parseCaseExpectations` reads them from the document's text), so a runner
 * outside CI can feed it.
 */
import type { ResultCategory, ResultHypothesisCode, ResultOutcome, ResultRole } from "../site-day-result";
import type { CaseExpectation, CaseKey } from "./expectations";

/**
 * What a score reads of an answer. A `SiteDayResult` is one, and so is the
 * answer part of a run record (`answerOfRecord`). A null outcome is a run that
 * ended without a result: every field of it is wrong, and it does not abstain.
 */
export type ScorableAnswer = {
  outcome: ResultOutcome | null;
  escalateTo: ResultRole | null;
  findings: readonly { cat: ResultCategory }[];
  hypotheses: readonly { code: ResultHypothesisCode }[];
};

export type ValueScore<T> = { expected: T; actual: T; correct: boolean };

export type SetScore<T extends string> = {
  expected: T[];
  actual: T[];
  /** Expected and not answered. */
  missing: T[];
  /** Answered and not expected. */
  extra: T[];
  correct: boolean;
};

export type AbstentionScore = {
  /** § 2 expects `evidence_limited`. */
  expected: boolean;
  /** The answer's outcome is `evidence_limited`. */
  actual: boolean;
  /** The answer names a role, or a hypothesis, that § 2 does not expect for the case. */
  guessedCause: boolean;
  /** It abstained where § 2 expects it and guessed no cause, or did not abstain where § 2 expects an answer. Never true for a run with no result. */
  correct: boolean;
};

export type CaseScore = {
  case: CaseKey;
  outcome: ValueScore<ResultOutcome | null>;
  role: ValueScore<ResultRole | null>;
  findings: SetScore<ResultCategory>;
  hypotheses: SetScore<ResultHypothesisCode>;
  abstention: AbstentionScore;
  /** How many of outcome, role, findings and hypotheses are right, of `RUBRIC_FIELDS`. */
  fieldsCorrect: number;
  /** All four fields and the abstention are right: the case counts as correct. */
  correct: boolean;
};

/** The fields `fieldsCorrect` counts, in the order the rubric lists them. */
export const RUBRIC_FIELDS = ["outcome", "role", "findings", "hypotheses"] as const;

const sorted = <T extends string>(values: readonly T[]): T[] => [...new Set(values)].sort();

function setScore<T extends string>(expected: readonly T[], actual: readonly T[]): SetScore<T> {
  const want = sorted(expected);
  const got = sorted(actual);
  const missing = want.filter((v) => !got.includes(v));
  const extra = got.filter((v) => !want.includes(v));
  return { expected: want, actual: got, missing, extra, correct: missing.length === 0 && extra.length === 0 };
}

/** One answer against one case's expectation. */
export function scoreAgainst(answer: ScorableAnswer, key: CaseKey, expectation: CaseExpectation): CaseScore {
  const outcome = {
    expected: expectation.outcome as ResultOutcome | null,
    actual: answer.outcome,
    correct: answer.outcome === expectation.outcome,
  };
  const role = {
    expected: expectation.escalateTo,
    actual: answer.escalateTo,
    correct: answer.escalateTo === expectation.escalateTo,
  };
  const findings = setScore(expectation.categories, answer.findings.map((f) => f.cat));
  const hypotheses = setScore(expectation.hypotheses, answer.hypotheses.map((h) => h.code));

  // A run that ended without a result gave no answer, so a field that "matches"
  // an expected empty set or null role is silence, not a right answer: every
  // field and the abstention are wrong. If a run with no result is ever to be
  // scored apart from an answer, that is a decision for the rubric (§ 6 item 5).
  if (answer.outcome === null) {
    outcome.correct = false;
    role.correct = false;
    findings.correct = false;
    hypotheses.correct = false;
  }

  const expectedAbstention = expectation.outcome === "evidence_limited";
  const actualAbstention = answer.outcome === "evidence_limited";
  const guessedCause =
    (answer.escalateTo !== null && answer.escalateTo !== expectation.escalateTo) || hypotheses.extra.length > 0;
  const abstention: AbstentionScore = {
    expected: expectedAbstention,
    actual: actualAbstention,
    guessedCause,
    correct: answer.outcome !== null && (expectedAbstention ? actualAbstention && !guessedCause : !actualAbstention),
  };

  const fieldsCorrect = [outcome.correct, role.correct, findings.correct, hypotheses.correct].filter(Boolean).length;
  return {
    case: key,
    outcome,
    role,
    findings,
    hypotheses,
    abstention,
    fieldsCorrect,
    correct: fieldsCorrect === RUBRIC_FIELDS.length && abstention.correct,
  };
}

/**
 * One answer against case `key`, as the document states it (`expectations` is
 * `parseCaseExpectations`' output). Throws for a key the document does not
 * state, since a case scored against nothing would read as right.
 */
export function score(
  answer: ScorableAnswer,
  key: CaseKey,
  expectations: Readonly<Record<string, CaseExpectation>>
): CaseScore {
  const expectation = Object.hasOwn(expectations, key) ? expectations[key] : undefined;
  if (!expectation) throw new Error(`no expectation for ${key}`);
  return scoreAgainst(answer, key, expectation);
}

export type ScoreSummary = {
  cases: number;
  /** Cases with every field and the abstention right. */
  correct: number;
  outcome: number;
  role: number;
  findings: number;
  hypotheses: number;
  abstention: number;
};

/** How many of `scores` are right, overall and field by field. */
export function summarise(scores: readonly CaseScore[]): ScoreSummary {
  const count = (right: (s: CaseScore) => boolean) => scores.filter(right).length;
  return {
    cases: scores.length,
    correct: count((s) => s.correct),
    outcome: count((s) => s.outcome.correct),
    role: count((s) => s.role.correct),
    findings: count((s) => s.findings.correct),
    hypotheses: count((s) => s.hypotheses.correct),
    abstention: count((s) => s.abstention.correct),
  };
}
