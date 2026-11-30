/**
 * The rubric against the deterministic investigator and against deliberately
 * wrong answers: the investigator's result for each of the 24 cases scores in
 * full (so the score is held to the document's own § 2 cells, not to a copy),
 * and each kind of mistake loses exactly the fields it should.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { CASE_NOW } from "@/lib/metering/__tests__/investigation-cases.capture";
import { CASES, type CaseId } from "@/lib/metering/__tests__/investigation-cases.pins";
import { investigate } from "../../investigator";
import { captureAllCases, type CapturedCase } from "../../investigator/__tests__/case-evidence";
import { docExpectations } from "../../investigator/__tests__/doc-expectations";
import type { SiteDayResult } from "../../site-day-result";
import { CASE_KEYS } from "../expectations";
import { RUBRIC_FIELDS, score, summarise, type CaseScore, type ScorableAnswer } from "../score";

let cases: Record<CaseId, CapturedCase>;
const expectations = docExpectations();

beforeAll(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(CASE_NOW);
  cases = await captureAllCases();
});
afterAll(() => {
  vi.useRealTimers();
});

const resultOf = (id: CaseId): SiteDayResult => investigate(cases[id].records);
const clone = <T>(value: T): T => structuredClone(value);

/** Which of the five checks a score fails. */
const lost = (s: CaseScore): string[] =>
  [
    ...RUBRIC_FIELDS.filter((field) => !s[field].correct),
    ...(s.abstention.correct ? [] : (["abstention"] as const)),
  ];

describe("the deterministic investigator against the document", () => {
  it("scores 24 of 24, every field and every abstention", () => {
    const scores = CASES.map((c) => score(resultOf(c.id), c.id, expectations));
    expect(scores.filter((s) => !s.correct).map((s) => ({ case: s.case, lost: lost(s) }))).toEqual([]);
    expect(summarise(scores)).toEqual({
      cases: 24,
      correct: 24,
      outcome: 24,
      role: 24,
      findings: 24,
      hypotheses: 24,
      abstention: 24,
    });
    expect(scores.every((s) => s.fieldsCorrect === RUBRIC_FIELDS.length)).toBe(true);
  });

  it("scores every case the document states, and no other", () => {
    expect(CASES.map((c) => c.id).sort()).toEqual([...CASE_KEYS]);
  });

  it("expects abstention in exactly the cases whose expected outcome is evidence_limited, and the investigator makes it there", () => {
    const abstaining = CASES.filter((c) => expectations[c.id].outcome === "evidence_limited").map((c) => c.id);
    expect(abstaining).toEqual(["C07", "C08", "C09", "C10", "C12", "C13", "C14", "C16", "C20"]);
    for (const c of CASES) {
      const s = score(resultOf(c.id), c.id, expectations);
      expect(s.abstention).toMatchObject({ expected: abstaining.includes(c.id), guessedCause: false, correct: true });
    }
  });

  it("refuses a case the expectations do not state", () => {
    expect(() => score(resultOf("C01"), "C01", {})).toThrow("no expectation for C01");
    expect(() => score(resultOf("C01"), "C01", { constructor: expectations.C01 })).toThrow("no expectation");
  });
});

describe("a wrong answer loses exactly the field it gets wrong", () => {
  it("a wrong role loses only the role (C17: field technician to vendor)", () => {
    const result = clone(resultOf("C17"));
    result.escalateTo = "ems_vendor";
    const s = score(result, "C17", expectations);
    expect(lost(s)).toEqual(["role"]);
    expect(s.role).toEqual({ expected: "field_technician", actual: "ems_vendor", correct: false });
    expect(s.fieldsCorrect).toBe(3);
    expect(s.correct).toBe(false);
  });

  it("a missing finding loses only the findings, and names it (C23 has two)", () => {
    const result = clone(resultOf("C23"));
    result.findings = result.findings.filter((f) => f.cat !== "meter_unreadable");
    const s = score(result, "C23", expectations);
    expect(lost(s)).toEqual(["findings"]);
    expect(s.findings).toMatchObject({ missing: ["meter_unreadable"], extra: [] });
  });

  it("an extra finding loses only the findings, and names it (C01 expects none)", () => {
    const result = clone(resultOf("C01"));
    result.findings = [{ cat: "no_data", cites: [`${cases.C01.records[0].id}#/items/no_data`] }];
    const s = score(result, "C01", expectations);
    expect(lost(s)).toEqual(["findings"]);
    expect(s.findings).toMatchObject({ missing: [], extra: ["no_data"] });
  });

  it("a swapped hypothesis loses only the hypotheses, missing one and extra one (C05)", () => {
    const result = clone(resultOf("C05"));
    result.hypotheses[0].code = "gap_from_unreadable_timestamps";
    const s = score(result, "C05", expectations);
    expect(lost(s)).toEqual(["hypotheses"]);
    expect(s.hypotheses).toMatchObject({
      missing: ["gateway_or_link_down"],
      extra: ["gap_from_unreadable_timestamps"],
    });
  });

  it("an extra hypothesis on an answered case loses only the hypotheses", () => {
    const result = clone(resultOf("C05"));
    result.hypotheses.push({ ...result.hypotheses[0], code: "gap_from_unreadable_timestamps" });
    expect(lost(score(result, "C05", expectations))).toEqual(["hypotheses"]);
  });

  it("an overconfident 'answered' where evidence_limited is expected loses the outcome and the abstention (C10)", () => {
    const result = clone(resultOf("C10"));
    result.outcome = "answered";
    const s = score(result, "C10", expectations);
    expect(lost(s)).toEqual(["outcome", "abstention"]);
    expect(s.abstention).toEqual({ expected: true, actual: false, guessedCause: false, correct: false });
    expect(s.fieldsCorrect).toBe(3);
  });

  it("abstaining where an answer is expected loses the outcome and the abstention (C01)", () => {
    const result = clone(resultOf("C01"));
    result.outcome = "evidence_limited";
    expect(lost(score(result, "C01", expectations))).toEqual(["outcome", "abstention"]);
  });

  it("an escalation where abstention is expected is a guessed cause: it loses the outcome, the role and the abstention (C12)", () => {
    const result = clone(resultOf("C12"));
    result.outcome = "escalation";
    result.escalateTo = "field_technician";
    const s = score(result, "C12", expectations);
    expect(lost(s)).toEqual(["outcome", "role", "abstention"]);
    expect(s.abstention.guessedCause).toBe(true);
  });

  it("a guessed hypothesis on an abstaining case spoils the abstention even with the outcome right (C12)", () => {
    const result = clone(resultOf("C12"));
    const cite = `${cases.C12.records[0].id}#/items/read`;
    result.hypotheses = [{ code: "gateway_or_link_down", finding: 0, supports: [cite], against: [], confirmBy: "provider_history" }];
    const s = score(result, "C12", expectations);
    expect(lost(s)).toEqual(["hypotheses", "abstention"]);
    expect(s.outcome.correct).toBe(true);
  });

  it("C16's own contested hypotheses are no guess: the abstention stays correct", () => {
    const s = score(resultOf("C16"), "C16", expectations);
    expect(s.abstention).toMatchObject({ expected: true, guessedCause: false, correct: true });
    expect(s.hypotheses.expected).toEqual(["gateway_or_link_down", "meter_comms_loss"]);
  });

  it("a run with no result is wrong in every field and in abstention, whatever the case expects", () => {
    const none: ScorableAnswer = { outcome: null, escalateTo: null, findings: [], hypotheses: [] };
    // C01 expects no role, findings or hypotheses, C12 expects an abstention: silence is right in neither.
    for (const key of CASE_KEYS) {
      const s = score(none, key, expectations);
      expect(lost(s), key).toEqual(["outcome", "role", "findings", "hypotheses", "abstention"]);
      expect(s.fieldsCorrect, key).toBe(0);
      expect(s.correct, key).toBe(false);
    }
  });

  it("repeats and order do not matter to a set", () => {
    const result = clone(resultOf("C23"));
    result.findings = [...result.findings, ...result.findings].reverse();
    expect(score(result, "C23", expectations).correct).toBe(true);
  });

  it("does not change the answer or the expectations it is given", () => {
    const result = deepFreeze(clone(resultOf("C23")));
    const frozen = deepFreeze(clone(expectations));
    expect(() => score(result, "C23", frozen)).not.toThrow();
  });
});

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const inner of Object.values(value)) deepFreeze(inner);
  }
  return value;
}
