/**
 * The checklist import's parse and the run page's suggestion. The bounds
 * here are fn_site_checks_import's and the check_lines constraints'
 * (20261221100000); the last test reads the migration so the two sides do
 * not drift apart.
 */
import { readFileSync } from "node:fs";
import * as path from "node:path";
import { describe, expect, it } from "vitest";
import { CHECKLIST_MAX_LINES, REF_PATTERN, limitText, parseChecklist, suggestStatus } from "../checklist";

const FIXTURE = readFileSync(path.join(__dirname, "fixtures", "site-preparation-checklist.json"), "utf8");
const MIGRATION = readFileSync(path.resolve(__dirname, "../../../../supabase/migrations/20261221100000_site_checks_records.sql"), "utf8");

const line = (over: Record<string, unknown> = {}) => ({ ref: "1.01", section: "Installation", title: "Supply", what: "", look_for: "", ...over });
const file = (lines: unknown[], over: Record<string, unknown> = {}) => JSON.stringify({ name: "Checks", version: "1", lines, ...over });

describe("parseChecklist", () => {
  it("reads the sample checklist, keeping each line's reading and limits", () => {
    const parsed = parseChecklist(FIXTURE);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.checklist.name).toBe("Machine site preparation checks");
    expect(parsed.checklist.lines).toHaveLength(15);
    expect(parsed.checklist.lines[0].reading).toEqual({ unit: "V", min: 376, max: 424 });
    expect(parsed.checklist.lines[2].reading).toBeUndefined();
  });

  it("trims text and drops keys it does not know", () => {
    const parsed = parseChecklist(file([{ ...line({ title: "  Supply  " }), note: "mine" }], { owner: "x" }));
    expect(parsed).toEqual({
      ok: true,
      checklist: { name: "Checks", version: "1", lines: [{ ref: "1.01", section: "Installation", title: "Supply", what: "", look_for: "" }] },
    });
  });

  it("refuses text that is not JSON", () => {
    expect(parseChecklist("{")).toEqual({ ok: false, message: "The file is not JSON." });
  });

  it("names the line a problem is on, counted from 1", () => {
    const parsed = parseChecklist(file([line(), line({ ref: "1.02", title: "" })]));
    expect(parsed).toEqual({ ok: false, message: "Line 2: title is 1 to 300 characters." });
  });

  it("refuses a reference used twice, a bad reference and a minimum above the maximum", () => {
    expect(parseChecklist(file([line(), line()]))).toEqual({ ok: false, message: "Line 2: the reference 1.01 is used twice." });
    expect(parseChecklist(file([line({ ref: ".1" })])).ok).toBe(false);
    expect(parseChecklist(file([line({ ref: "a".repeat(21) })])).ok).toBe(false);
    expect(parseChecklist(file([line({ reading: { unit: "V", min: 5, max: 3 } })]))).toEqual({
      ok: false,
      message: "Line 1: the reading's minimum is above its maximum.",
    });
  });

  it("takes 1 to 500 lines", () => {
    expect(parseChecklist(file([])).ok).toBe(false);
    const many = Array.from({ length: CHECKLIST_MAX_LINES + 1 }, (_, i) => line({ ref: `L${i}` }));
    expect(parseChecklist(file(many)).ok).toBe(false);
    expect(parseChecklist(file(many.slice(0, CHECKLIST_MAX_LINES))).ok).toBe(true);
  });

  it("refuses a reading without a unit or with a limit that is not a number", () => {
    expect(parseChecklist(file([line({ reading: { unit: "" } })])).ok).toBe(false);
    expect(parseChecklist(file([line({ reading: { unit: "V", max: "3" } })])).ok).toBe(false);
  });

  it("holds the same bounds as the migration", () => {
    expect(MIGRATION).toContain(`ref ~ '${REF_PATTERN.source}'`);
    expect(MIGRATION).toContain(`line_count BETWEEN 1 AND ${CHECKLIST_MAX_LINES}`);
    expect(MIGRATION).toContain("char_length(name) BETWEEN 1 AND 200");
    expect(MIGRATION).toContain("char_length(version) BETWEEN 1 AND 40");
    expect(MIGRATION).toContain("char_length(section) BETWEEN 1 AND 200");
    expect(MIGRATION).toContain("char_length(title) BETWEEN 1 AND 300");
    expect(MIGRATION).toContain("char_length(what) <= 2000");
    expect(MIGRATION).toContain("char_length(look_for) <= 2000");
    expect(MIGRATION).toContain("char_length(reading_unit) BETWEEN 1 AND 16");
  });
});

describe("suggestStatus", () => {
  const range = { min: 376, max: 424 };
  it("suggests meets within the limits and fails outside them, limits included", () => {
    expect(suggestStatus(400, range)).toBe("meets");
    expect(suggestStatus(376, range)).toBe("meets");
    expect(suggestStatus(424, range)).toBe("meets");
    expect(suggestStatus(375.9, range)).toBe("fails");
    expect(suggestStatus(424.1, range)).toBe("fails");
  });
  it("reads a one-sided limit", () => {
    expect(suggestStatus(2.5, { min: null, max: 3 })).toBe("meets");
    expect(suggestStatus(3.5, { min: null, max: 3 })).toBe("fails");
    expect(suggestStatus(0.5, { min: 1, max: null })).toBe("fails");
  });
  it("suggests nothing without a reading, a finite reading or a limit", () => {
    expect(suggestStatus(null, range)).toBeNull();
    expect(suggestStatus(undefined, range)).toBeNull();
    expect(suggestStatus(Number.NaN, range)).toBeNull();
    expect(suggestStatus(16, { min: null, max: null })).toBeNull();
  });
});

describe("limitText", () => {
  it("writes the limit the way the run page and the print view show it", () => {
    expect(limitText("V", 376, 424)).toBe("376 to 424 V");
    expect(limitText("V", null, 3)).toBe("at most 3 V");
    expect(limitText("MΩ", 1, null)).toBe("at least 1 MΩ");
    expect(limitText("A", null, null)).toBe("A");
    expect(limitText(null, null, null)).toBeNull();
  });
});
