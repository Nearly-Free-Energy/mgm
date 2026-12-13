/** The parser reads the document's text, and the case list agrees with the document and the fixture's pins. */
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { CASES } from "@/lib/metering/__tests__/investigation-cases.pins";
import { CASE_KEYS, parseCaseDays, parseCaseExpectations, parseWorkedExamples } from "../expectations";

const doc = readFileSync(path.resolve(__dirname, "../../../../../docs/investigation-cases.md"), "utf8");

describe("the case list", () => {
  it("is the document's 24 cases and the fixture's pins, in order", () => {
    expect([...CASE_KEYS]).toEqual(CASES.map((c) => c.id));
    expect(Object.keys(parseCaseExpectations(doc)).sort()).toEqual([...CASE_KEYS]);
  });

  it("names each case's microgrid and date as the fixture's pins do", () => {
    expect(parseCaseDays(doc)).toEqual(Object.fromEntries(CASES.map((c) => [c.id, { microgrid: c.microgrid, date: c.date }])));
  });

  it("refuses a case row whose microgrid and date cell has another shape", () => {
    expect(() => parseCaseDays("| C01 Clear | 01 on 2026-09-04 | x | y | `answered` |")).toThrow("are not");
  });
});

describe("the parser, on text", () => {
  const row = (id: string, last: string) => `| ${id} Name | 01, 2026-09-04 | exists: x | evidence | ${last} |`;

  it("classes each backticked word by its list and ignores the rest", () => {
    const text = [
      "| Case | a | b | c | Expected result |",
      "|---|---|---|---|---|",
      row("C04", "`escalation`, `ems_vendor` (R4); findings `unreadable_timestamps` and `no_data`; hypothesis `gap_from_unreadable_timestamps`, `confirmBy` `ems_vendor`, `against`"),
      row("C01", "`answered`, no findings"),
    ].join("\n");
    expect(parseCaseExpectations(text)).toEqual({
      C04: {
        outcome: "escalation",
        escalateTo: "ems_vendor",
        categories: ["no_data", "unreadable_timestamps"],
        hypotheses: ["gap_from_unreadable_timestamps"],
      },
      C01: { outcome: "answered", escalateTo: null, categories: [], hypotheses: [] },
    });
  });

  it("refuses a row that names no outcome", () => {
    expect(() => parseCaseExpectations(row("C02", "no findings"))).toThrow("expected result names no outcome");
  });

  it("finds § 4's JSON blocks between its headings, and none without them", () => {
    const text = '## 4. Example answers\n```json\n{"a":1}\n```\n```json\n{"b":2}\n```\n## 5. Manual baseline\n```json\n{"c":3}\n```';
    expect(parseWorkedExamples(text)).toEqual(['{"a":1}', '{"b":2}']);
    expect(parseWorkedExamples(doc)).toHaveLength(3);
  });
});
