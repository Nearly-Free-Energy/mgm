/**
 * Citation support (docs/agent-evaluation.md § 5) against the deterministic
 * investigator's own results on the 24 cases: the investigator supports
 * itself under another evidence id, and each way of citing the wrong item is
 * caught while citing the right item more or less finely is not.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { CASE_NOW } from "@/lib/metering/__tests__/investigation-cases.capture";
import { CASES, type CaseId } from "@/lib/metering/__tests__/investigation-cases.pins";
import { investigate } from "../../investigator";
import { captureAllCases, type CapturedCase } from "../../investigator/__tests__/case-evidence";
import { siteDayResultSchema, type SiteDayResult } from "../../site-day-result";
import { DEVICE_KEYED } from "@/lib/metering/site-day-evidence";
import { CITED_DEVICE_KEYED, citationSupport } from "../citation-support";

let cases: Record<CaseId, CapturedCase>;
const OTHER = "00000000-0000-4000-8000-0000000ab001";

beforeAll(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(CASE_NOW);
  cases = await captureAllCases();
});
afterAll(() => {
  vi.useRealTimers();
});

const resultOf = (id: CaseId, evidenceId?: string): SiteDayResult =>
  investigate(evidenceId ? [{ id: evidenceId, snapshot: cases[id].snapshot }] : cases[id].records);
const clone = <T>(value: T): T => structuredClone(value);

describe("citation support", () => {
  it("finds the investigator's result supported by itself on every case, under another investigation's evidence id", () => {
    for (const c of CASES) {
      const reference = resultOf(c.id);
      const result = resultOf(c.id, OTHER);
      if (reference.findings.length) expect(JSON.stringify(result)).not.toEqual(JSON.stringify(reference));
      expect(citationSupport(result, reference), c.id).toEqual({
        claims: reference.findings.length + reference.hypotheses.length,
        unsupported: 0,
        unreferenced: 0,
      });
    }
  });

  it("counts a finding that cites another meter's outcome as unsupported (C15)", () => {
    const reference = resultOf("C15");
    const result = clone(reference);
    const finding = result.findings.find((f) => f.cat === "meter_no_reading")!;
    expect(finding.cites.some((c) => c.includes("/items/meter_outcomes/"))).toBe(true);
    finding.cites = finding.cites.map((c) => c.replace(/(\/items\/meter_outcomes\/).*$/, "$100000000-0000-4000-8000-0000000c0b12"));
    expect(citationSupport(result, reference).unsupported).toBe(1);
  });

  it("knows the same device-keyed items as the evidence schema", () => {
    expect([...CITED_DEVICE_KEYED].sort()).toEqual([...DEVICE_KEYED].sort());
  });

  it("does not let the whole of a device-keyed item cover one meter's outcome (C15)", () => {
    const reference = resultOf("C15");
    const result = clone(reference);
    const finding = result.findings.find((f) => f.cat === "meter_no_reading")!;
    finding.cites = finding.cites.map((c) => c.replace(/(\/items\/meter_outcomes)\/.*$/, "$1"));
    expect(finding.cites.some((c) => c.endsWith("#/items/meter_outcomes"))).toBe(true);
    expect(citationSupport(result, reference).unsupported).toBe(1);
    const member = clone(reference);
    const exact = member.findings.find((f) => f.cat === "meter_no_reading")!;
    exact.cites = exact.cites.map((c) => c.replace(/(\/items\/meter_outcomes\/[^/]+).*$/, "$1"));
    expect(citationSupport(member, reference).unsupported).toBe(0);
  });

  it("counts a hypothesis whose supports miss an item the reference cites as unsupported (C05)", () => {
    const reference = resultOf("C05");
    const result = clone(reference);
    result.hypotheses[0].supports = [result.findings[0].cites[0].replace(/#.*$/, "#/items/timestamps")];
    expect(reference.hypotheses[0].supports).not.toEqual(result.hypotheses[0].supports);
    expect(citationSupport(result, reference)).toMatchObject({ unsupported: 1, unreferenced: 0 });
  });

  it("accepts the right item cited more finely or more coarsely", () => {
    const reference = resultOf("C05");
    const coarse = clone(reference);
    coarse.hypotheses[0].supports = coarse.hypotheses[0].supports.map((c) => c.replace(/(\/items\/[^/]+).*$/, "$1"));
    expect(citationSupport(coarse, reference).unsupported).toBe(0);
    const fine = clone(reference);
    fine.findings[0].cites = fine.findings[0].cites.map((c) => `${c}/0`);
    expect(citationSupport(fine, reference).unsupported).toBe(0);
  });

  it("does not let a citation that names no item cover the reference's items", () => {
    const reference = resultOf("C05");
    const id = reference.findings[0].cites[0].split("#")[0];
    for (const pointer of ["", "/", "/items", "/items/"]) {
      const root = clone(reference);
      root.findings[0].cites = [`${id}#${pointer}`];
      expect(citationSupport(root, reference).unsupported, pointer).toBe(1);
      // The result schema refuses it too, so no stored result holds one.
      expect(siteDayResultSchema.safeParse(root).success, pointer).toBe(false);
    }
  });

  it("counts a claim the reference does not make apart, not as unsupported", () => {
    const reference = resultOf("C01");
    const result = clone(resultOf("C05"));
    expect(reference.findings).toEqual([]);
    expect(citationSupport(result, reference)).toEqual({ claims: 2, unsupported: 0, unreferenced: 2 });
  });

  it("reads a hypothesis's against with its supports (C16)", () => {
    const reference = resultOf("C16");
    const comms = reference.hypotheses.find((h) => h.code === "meter_comms_loss")!;
    expect(comms.against.length).toBeGreaterThan(0);
    const result = clone(reference);
    result.hypotheses.find((h) => h.code === "meter_comms_loss")!.against = [];
    expect(citationSupport(result, reference).unsupported).toBe(1);
  });
});
