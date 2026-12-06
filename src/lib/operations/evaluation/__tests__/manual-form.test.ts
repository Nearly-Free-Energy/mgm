/** The manual arm's answer form: blank, filled, read back into run records, and refused without echoing what was written. */
import { describe, expect, it } from "vitest";
import { CASE_KEYS } from "../expectations";
import { ANSWER_FORM_COLUMNS, readAnswerForm, renderAnswerForm } from "../manual-form";
import { runRecordProblem } from "../run-record";

const at = { commit: "0123456789abcdef0123456789abcdef01234567", seed: "mgm-fixture-site-v1" };
const fill = (form: string, rows: Record<string, string[]>) =>
  form
    .split("\n")
    .map((line) => {
      const key = /^\|\s*(C\d\d)\s*\|/.exec(line)?.[1];
      return key && rows[key] ? `| ${key} | ${rows[key].join(" | ")} |` : line;
    })
    .join("\n");

describe("the answer form", () => {
  it("has one empty row per case, and an empty form answers nothing", () => {
    const form = renderAnswerForm();
    for (const key of CASE_KEYS) expect(form).toContain(`| ${key} |`);
    expect(form).toContain(`| ${ANSWER_FORM_COLUMNS.join(" | ")} |`);
    expect(readAnswerForm(form, at)).toEqual({ records: [], unanswered: [...CASE_KEYS], problems: [] });
  });

  it("reads a filled row into a manual record, codes in any order and with or without backticks", () => {
    const form = fill(renderAnswerForm(), {
      C17: ["6.5", "escalation", "`field_technician`", "meter_backwards", "meter_counter_reset_or_replaced", "1"],
      C16: ["12", "evidence_limited", "none", "no_data, meter_no_reading", "meter_comms_loss gateway_or_link_down", "0"],
      C01: ["2", "answered", "none", "none", "none", "0"],
    });
    const reading = readAnswerForm(form, at);
    expect(reading.problems).toEqual([]);
    expect(reading.unanswered).toHaveLength(21);
    expect(reading.records.map((r) => r.case)).toEqual(["C01", "C16", "C17"]);
    for (const record of reading.records) expect(runRecordProblem(record)).toBeNull();
    expect(reading.records[1]).toMatchObject({
      arm: "manual",
      repeat: 1,
      minutes: 12,
      outcome: "evidence_limited",
      role: null,
      findings: ["meter_no_reading", "no_data"],
      hypotheses: ["gateway_or_link_down", "meter_comms_loss"],
      unsupportedClaims: 0,
      model: null,
      latencyMs: null,
      stopReason: "completed",
    });
    expect(reading.records[2]).toMatchObject({ outcome: "escalation", role: "field_technician", minutes: 6.5, unsupportedClaims: 1 });
  });

  it("reports every problem by case and column, never the text written there", () => {
    const form = fill(renderAnswerForm(), {
      C02: ["about six", "answered", "none", "none", "none", "0"],
      C03: ["4", "the grid was cut", "none", "none", "none", "0"],
      C04: ["4", "answered", "none", "dark at dawn", "none", ""],
      C05: ["4", "answered", "field_technician", "none", "none", "0"],
    });
    const reading = readAnswerForm(form, at);
    expect(reading.records).toEqual([]);
    expect(reading.problems).toEqual([
      "C02 Minutes: a number of minutes, 0 or more",
      "C03 Outcome: one of answered, evidence_limited, escalation",
      "C04 Findings: categories from the list, or none",
      "C04 Unsupported claims: the scorer's count, a whole number",
      "C05: the answer breaks the run record's rule at role (custom)",
    ]);
    for (const text of ["about six", "the grid was cut", "dark at dawn"]) expect(reading.problems.join("\n")).not.toContain(text);
  });

  it("refuses an answered row that leaves the role, findings or hypotheses empty instead of none", () => {
    const form = fill(renderAnswerForm(), { C01: ["2", "answered", "", "-", "", "0"] });
    expect(readAnswerForm(form, at).problems).toEqual([
      "C01 Role: none, or one of field_technician, ems_vendor, mgm_maintainer",
      "C01 Findings: categories from the list, or none",
      "C01 Hypotheses: hypothesis codes from the list, or none",
    ]);
  });

  it("refuses a row with a cell too many, a repeated case and a case outside the 24", () => {
    const form = `${renderAnswerForm(["C01"])}\n| C01 | 1 | answered | none | none | none | 0 | notes |\n| C25 | 1 | answered | none | none | none | 0 |\n`;
    const problems = readAnswerForm(form, at).problems;
    expect(problems).toContain("C01: the case has more than one row");
    expect(problems).toContain("C01: the row has 8 cells, not 7");
    expect(problems).toContain("a row names a case outside C01 to C24");
  });
});
