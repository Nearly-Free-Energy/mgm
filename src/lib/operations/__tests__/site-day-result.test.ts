import { describe, expect, it } from "vitest";
import { siteDayResultProblem, siteDayResultSchema } from "../site-day-result";

const E1 = "0c5f0000-0000-4000-8000-0000000000e1";
const cite = (path: string) => `${E1}#/items/${path}`;

const ESCALATION = {
  schema: "site-day-result/1",
  outcome: "escalation",
  escalateTo: "field_technician",
  findings: [
    { cat: "dark_low_battery", cites: [cite("dark_lowbat")] },
    { cat: "dark_known_cut", cites: [cite("dark_cut")] },
    { cat: "no_data", cites: [cite("no_data")] },
    { cat: "meter_backwards", cites: [cite("meter_outcomes/00000000-0000-4000-8000-0000000000d2")] },
    { cat: "meter_unreadable", cites: [cite("m_unreadable")] },
  ],
  hypotheses: [
    { code: "gateway_or_link_down", finding: 2, supports: [cite("no_data/ruledOut/0")], against: [], confirmBy: "provider_history" },
    { code: "meter_counter_reset_or_replaced", finding: 3, supports: [cite("meter_readings/00000000-0000-4000-8000-0000000000d2")], against: [], confirmBy: "field_check" },
  ],
  unavailable: [{ cites: [cite("m_unreadable")] }],
};

const ANSWERED = {
  schema: "site-day-result/1",
  outcome: "answered",
  escalateTo: null,
  findings: [{ cat: "dark_low_battery", cites: [cite("dark_lowbat")] }],
  hypotheses: [],
  unavailable: [],
};

/** A copy of `base` with `edit` applied. */
type Doc = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any -- a document edited as plain JSON
function edited(base: unknown, edit: (copy: Doc) => void): unknown {
  const copy = JSON.parse(JSON.stringify(base));
  edit(copy);
  return copy;
}

describe("the structural check of a site-day-result/1 document", () => {
  it("accepts the evidence document's two examples (§ 5)", () => {
    expect(siteDayResultProblem(ESCALATION)).toBeNull();
    expect(siteDayResultProblem(ANSWERED)).toBeNull();
    expect(siteDayResultSchema.safeParse({ ...ANSWERED, findings: [], unavailable: [] }).success).toBe(true);
  });

  it.each<[string, (copy: Doc) => void]>([
    ["an unknown top-level key", (r) => { r.note = "x"; }],
    ["a wrong schema name", (r) => { r.schema = "site-day-result/2"; }],
    ["an outcome outside the list", (r) => { r.outcome = "fine"; }],
    ["an escalation role outside the list", (r) => { r.escalateTo = "plumber"; }],
    ["a category outside the list", (r) => { r.findings[0].cat = "weather"; }],
    ["a finding that cites nothing", (r) => { r.findings[0].cites = []; }],
    ["a finding with a free-text key", (r) => { r.findings[0].text = "the battery died"; }],
    ["a citation into the window", (r) => { r.findings[0].cites = [`${E1}#/window/date`]; }],
    ["a citation without an evidence id", (r) => { r.findings[0].cites = ["#/items/series"]; }],
    ["a citation with an upper-case id", (r) => { r.findings[0].cites = [`${E1.toUpperCase()}#/items/series`]; }],
    ["a pointer of six tokens", (r) => { r.findings[0].cites = [cite("a/b/c/d/e/f")]; }],
    ["a hypothesis code outside the list", (r) => { r.hypotheses[0].code = "ghosts"; }],
    ["a hypothesis explaining no finding", (r) => { r.hypotheses[0].finding = 7; }],
    ["a fractional finding index", (r) => { r.hypotheses[0].finding = 1.5; }],
    ["a hypothesis with no support", (r) => { r.hypotheses[0].supports = []; }],
    ["a confirmation role outside the list", (r) => { r.hypotheses[0].confirmBy = "prayer"; }],
    ["an unavailable entry that cites nothing", (r) => { r.unavailable[0].cites = []; }],
    ["a category twice", (r) => { r.findings.push({ ...r.findings[0] }); }],
    ["a hypothesis code twice", (r) => { r.hypotheses.push({ ...r.hypotheses[0] }); }],
    ["a hypothesis explaining a finding of another category", (r) => { r.hypotheses[0].finding = 0; }],
    ["an escalation naming no role", (r) => { r.escalateTo = null; }],
    ["a role on a result that is not an escalation", (r) => { r.outcome = "evidence_limited"; }],
    ["a list of 21 citations", (r) => { r.findings[0].cites = Array.from({ length: 21 }, (_, i) => cite(`m${i}`)); }],
  ])("refuses %s", (_name, edit) => {
    expect(siteDayResultProblem(edited(ESCALATION, edit))).not.toBeNull();
  });

  it("refuses more than 120 citations in all", () => {
    const twenty = Array.from({ length: 20 }, (_, i) => cite(`m${i}`));
    const cats = ["dark_known_cut", "dark_low_battery", "no_data", "meter_no_reading", "meter_backwards", "unreadable_timestamps"];
    const big = {
      ...ANSWERED,
      findings: cats.map((cat) => ({ cat, cites: twenty })),
      unavailable: [{ cites: twenty }],
    };
    expect(siteDayResultProblem(big)).toMatch(/custom/);
    // Six lists of 20 are 120 exactly, within the cap.
    expect(siteDayResultProblem({ ...big, unavailable: [] })).toBeNull();
  });

  it("refuses an answer that has something unavailable or a contested hypothesis, as the outcome rule does", () => {
    const unavailable = edited(ANSWERED, (r) => { r.unavailable = [{ cites: [cite("m_unreadable")] }]; });
    expect(siteDayResultProblem(unavailable)).toMatch(/custom/);
    const contested = edited(ESCALATION, (r) => {
      r.outcome = "answered";
      r.escalateTo = null;
      r.unavailable = [];
      r.hypotheses[0].against = [cite("no_data")];
    });
    expect(siteDayResultProblem(contested)).toMatch(/custom/);
    // The same facts are an evidence-limited result, which the schema accepts.
    expect(siteDayResultProblem({ ...(unavailable as Doc), outcome: "evidence_limited" })).toBeNull();
  });

  it("refuses what is not an object", () => {
    for (const value of [null, undefined, 4, "x", []]) expect(siteDayResultProblem(value)).not.toBeNull();
  });

  it("names a path and an issue code, never a value", () => {
    const problem = siteDayResultProblem(edited(ANSWERED, (r) => { r.findings[0].cat = "SECRET-VALUE"; }));
    expect(problem).toBe("findings/[]/cat (invalid_value)");
    expect(String(problem)).not.toContain("SECRET");
  });
});
