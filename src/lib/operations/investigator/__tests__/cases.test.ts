/**
 * The deterministic investigator against every case of #133
 * (docs/investigation-cases.md § 2): each case is rebuilt as the regeneration
 * test rebuilds it, its evidence is captured, and the investigator's result is
 * held to what the document says the answer is (outcome, role, finding
 * categories and hypothesis codes, read from the document's own cells) and to
 * § 4's three worked answers, exactly. Then the properties a result must have
 * whatever the evidence: it does not depend on key or record order, does not
 * change its input, passes the result schema, and every citation resolves in
 * the stored snapshot by the database's own pointer rules.
 *
 * Rules the 24 cases do not reach (R6 and R3's edge, the caps, a read beside
 * refused records) are tested on snapshots edited from a case's.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { CASE_NOW } from "@/lib/metering/__tests__/investigation-cases.capture";
import { CASES, type CaseId } from "@/lib/metering/__tests__/investigation-cases.pins";
import { caseDeviceId } from "@/lib/metering/fixture/case-ids";
import {
  SITE_DAY_REFUSAL_CODES,
  SITE_DAY_REFUSAL_REASONS,
  siteDayRefusal,
  type SiteDayEvidenceRead,
  type SiteDayEvidenceRefused,
  type SiteDayRefusalReason,
} from "@/lib/metering/site-day-evidence";
import {
  RESULT_CATEGORIES,
  RESULT_HYPOTHESES,
  RESULT_MAX_CITATIONS,
  RESULT_MAX_LIST,
  siteDayResultProblem,
  type SiteDayResult,
} from "../../site-day-result";
import { InvalidEvidenceError, investigate, type EvidenceRecord } from "../index";
import { captureAllCases, evidenceIdOf, type CapturedCase } from "./case-evidence";
import { docExamples, docExpectations } from "./doc-expectations";
import { citationsOf, unresolved } from "./pointers";

let cases: Record<CaseId, CapturedCase>;

beforeAll(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(CASE_NOW);
  cases = await captureAllCases();
});

afterAll(() => {
  vi.useRealTimers();
});

const resultOf = (id: CaseId) => investigate(cases[id].records);
const evidenceOf = (records: readonly EvidenceRecord[]) => Object.fromEntries(records.map((r) => [r.id, r.snapshot]));

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const inner of Object.values(value)) deepFreeze(inner);
  }
  return value;
}

/** The same value with every object's keys in the opposite order. */
function reverseKeys<T>(value: T): T {
  if (Array.isArray(value)) return value.map(reverseKeys) as T;
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).reverse().map(([k, v]) => [k, reverseKeys(v)])
    ) as T;
  }
  return value;
}

const clone = <T>(value: T): T => structuredClone(value);

describe("the document's expected result of each case", () => {
  const expected = docExpectations();

  it("covers all 24 cases", () => {
    expect(Object.keys(expected).sort()).toEqual(CASES.map((c) => c.id).sort());
  });

  it.each(CASES.map((c) => c.id))("%s: the outcome, role, findings and hypotheses it states", (id) => {
    const result = resultOf(id);
    const want = expected[id];
    expect({
      outcome: result.outcome,
      escalateTo: result.escalateTo,
      categories: result.findings.map((f) => f.cat).sort(),
      hypotheses: result.hypotheses.map((h) => h.code).sort(),
    }).toEqual(want);
    expect(siteDayResultProblem(result), `${id} against the result schema`).toBeNull();
  });

  it("is a hypothesis for the finding of its own category, and every finding has one at most", () => {
    for (const { c } of Object.values(cases)) {
      const result = resultOf(c.id);
      for (const h of result.hypotheses) expect(result.findings[h.finding]).toBeDefined();
      expect(new Set(result.findings.map((f) => f.cat)).size).toBe(result.findings.length);
    }
  });
});

describe("§ 4's worked answers, exactly", () => {
  const [one, two, three] = docExamples();
  const fill = (json: string, id: CaseId, meter?: string) => {
    let text = json.replaceAll("<e1>", evidenceIdOf(id));
    if (meter) text = text.replaceAll("<meter>", meter);
    return JSON.parse(text) as SiteDayResult;
  };

  it("finds the three examples", () => {
    expect([one, two, three].every(Boolean)).toBe(true);
  });
  it("example 1 is C04", () => expect(resultOf("C04")).toEqual(fill(one, "C04")));
  it("example 2 is C08", () => expect(resultOf("C08")).toEqual(fill(two, "C08")));
  it("example 3 is C17", () =>
    expect(resultOf("C17")).toEqual(fill(three, "C17", caseDeviceId("0d", "12"))));
});

describe("what the document says in prose about particular cases", () => {
  const device = (nn: string, dd: string) => caseDeviceId(nn, dd);

  it("C05: the gap's hypothesis is the gateway, to be confirmed in the provider's history (R3 does not fire at 45 minutes)", () => {
    const result = resultOf("C05");
    expect(result.hypotheses).toEqual([
      {
        code: "gateway_or_link_down",
        finding: 0,
        supports: [`${evidenceIdOf("C05")}#/items/no_data/ruledOut/0`],
        against: [],
        confirmBy: "provider_history",
      },
    ]);
    expect(result.escalateTo).toBeNull();
  });

  it("C15: comms loss is supported by the other meters' readings in the same bins", () => {
    const e = evidenceIdOf("C15");
    const [h] = resultOf("C15").hypotheses;
    expect(h).toMatchObject({ code: "meter_comms_loss", against: [], confirmBy: "field_check" });
    expect(h.supports).toEqual([
      `${e}#/items/meter_readings/${device("0b", "12")}/start`,
      `${e}#/items/meter_readings/${device("0b", "13")}/start`,
    ]);
    expect(resultOf("C15").findings[0].cites).toEqual([`${e}#/items/meter_outcomes/${device("0b", "11")}`]);
  });

  it("C16: the finding cites the three meters, and the no_data range contradicts comms loss, so R2 does not fire", () => {
    const e = evidenceIdOf("C16");
    const result = resultOf("C16");
    expect(result.findings.find((f) => f.cat === "meter_no_reading")?.cites).toEqual(
      ["11", "12", "13"].map((dd) => `${e}#/items/meter_outcomes/${device("0c", dd)}`)
    );
    const comms = result.hypotheses.find((h) => h.code === "meter_comms_loss");
    expect(comms?.against).toEqual([`${e}#/items/no_data/ranges/0`]);
    // In the order of the findings they explain: no_data's, then meter_no_reading's.
    expect(result.hypotheses.map((h) => h.code)).toEqual(["gateway_or_link_down", "meter_comms_loss"]);
    expect(result).toMatchObject({ outcome: "evidence_limited", escalateTo: null });
  });

  it("C18: R3 and R4 both apply and the order picks R4's role; the timestamps hypothesis cites the count", () => {
    const e = evidenceIdOf("C18");
    const result = resultOf("C18");
    expect(result.escalateTo).toBe("ems_vendor");
    expect(cases.C18.snapshot.items).toHaveProperty("summary.noDataMin", 150);
    expect(result.hypotheses).toEqual([
      {
        code: "gap_from_unreadable_timestamps",
        finding: 0,
        supports: [`${e}#/items/timestamps`],
        against: [],
        confirmBy: "ems_vendor",
      },
    ]);
  });

  it("C21: R3 alone, at 180 minutes", () => {
    expect(resultOf("C21")).toMatchObject({ outcome: "escalation", escalateTo: "field_technician" });
  });

  it("C23: both meter problems are findings, and R1 names the role", () => {
    expect(resultOf("C23").findings.map((f) => f.cat)).toEqual(["meter_backwards", "meter_unreadable"]);
  });

  it("C07 and C08: an unreadable source limits only a day with a gap, and each stored unavailable item is listed", () => {
    for (const id of ["C07", "C08"] as const) {
      const result = resultOf(id);
      expect(result.findings.map((f) => f.cat)).toEqual(["source_unreadable"]);
      expect(result.unavailable.map((u) => u.cites[0])).toEqual(result.findings[0].cites);
    }
  });

  it("C11: an unreadable solar meter is neither a finding nor listed", () => {
    expect(resultOf("C11")).toMatchObject({ outcome: "answered", findings: [], unavailable: [] });
  });

  it("C10: the fallback zone alone limits the answer", () => {
    expect(resultOf("C10")).toMatchObject({ outcome: "evidence_limited", findings: [], unavailable: [] });
  });
});

describe("determinism", () => {
  it.each(CASES.map((c) => c.id))("%s: the same bytes for a repeat, for reversed keys and for reversed records", (id) => {
    const records = cases[id].records;
    const first = JSON.stringify(investigate(records));
    expect(JSON.stringify(investigate(records))).toBe(first);
    const reversed = records.map((r) => ({ id: r.id, snapshot: reverseKeys(r.snapshot) }));
    expect(JSON.stringify(investigate(reversed))).toBe(first);
    expect(JSON.stringify(investigate([...reversed].reverse()))).toBe(first);
  });

  it.each(CASES.map((c) => c.id))("%s: never changes its input", (id) => {
    const records = clone(cases[id].records);
    const before = JSON.stringify(records);
    investigate(deepFreeze(records));
    expect(JSON.stringify(records)).toBe(before);
  });

  it("never changes its input records either: several, out of id order, frozen", () => {
    const records = clone([
      { id: evidenceIdOf("C20"), snapshot: cases.C20.snapshot },
      { id: evidenceIdOf("C12"), snapshot: cases.C12.snapshot },
    ]);
    const before = JSON.stringify(records);
    expect(() => investigate(deepFreeze(records))).not.toThrow();
    expect(JSON.stringify(records)).toBe(before);
  });

  it("writes findings in § 7's order and hypotheses in the order of their findings", () => {
    for (const c of CASES) {
      const result = resultOf(c.id);
      const order = result.findings.map((f) => RESULT_CATEGORIES.indexOf(f.cat));
      expect(order, c.id).toEqual([...order].sort((a, b) => a - b));
      const explained = result.hypotheses.map((h) => h.finding);
      expect(explained, c.id).toEqual([...explained].sort((a, b) => a - b));
    }
  });
});

describe("citations", () => {
  it.each(CASES.map((c) => c.id))("%s: every citation resolves in the stored snapshot, by the database's rules", (id) => {
    const result = resultOf(id);
    expect(unresolved(citationsOf(result), evidenceOf(cases[id].records))).toEqual([]);
  });

  it("the case set cites something in most cases, so the check above is not vacuous", () => {
    const cited = CASES.filter((c) => citationsOf(resultOf(c.id)).length > 0).length;
    expect(cited).toBeGreaterThanOrEqual(18);
  });

  it("the resolver itself refuses what the database refuses", () => {
    const e = evidenceIdOf("C17");
    const evidence = evidenceOf(cases.C17.records);
    const device = caseDeviceId("0d", "12");
    const bad = [
      `${e}#/items/nope`, // no such key
      `${e}#/items/series/gridV/288`, // past the array's end
      `${e}#/items/series/gridV/00`, // leading zero
      `${e}#/items/series/gridV/-1`, // jsonb's own last element, not RFC 6901's
      `${e}#/items/meter_outcomes/${device}/x`, // through a string
      `${e}#/window/date`, // outside the items
      `${evidenceIdOf("C01")}#/items/series`, // another record
    ];
    expect(unresolved(bad, evidence)).toHaveLength(bad.length);
    expect(unresolved([`${e}#/items/series/gridV/0`, `${e}#/items/meter_outcomes/${device}`], evidence)).toEqual([]);
  });
});

// ── Rules and bounds the cases do not reach ──────────────────────────────

type Meters = Record<string, unknown>;

/** `no_data` as one range, with the `min` the schema holds it to. */
function setGap(snapshot: SiteDayEvidenceRead, range: [number, number]): void {
  if (snapshot.items.no_data?.c !== "calculated") throw new Error("this case has a no_data range");
  snapshot.items.no_data.ranges = [range];
  snapshot.items.no_data.min = range[1] - range[0];
}
const E = evidenceIdOf("C17");

/** C17's read with `n` more meters, each with `outcome` and a start and end reading. */
function withMeters(base: CapturedCase, outcomes: Record<string, "no_start" | "no_end" | "backwards">): EvidenceRecord {
  const snapshot = clone(base.snapshot) as SiteDayEvidenceRead;
  const readings = snapshot.items.meter_readings as unknown as Meters;
  const out = snapshot.items.meter_outcomes as unknown as Meters;
  for (const [device, outcome] of Object.entries(outcomes)) {
    readings[device] = {
      component: "meter9",
      start: outcome === "no_start" ? null : [215, 1000],
      end: outcome === "no_end" || outcome === "no_start" ? null : outcome === "backwards" ? [287, 10] : [287, 2000],
    };
    out[device] = outcome;
  }
  return { id: E, snapshot };
}

const deviceN = (n: number) => `00000000-0000-4000-8000-0000000d${String(n).padStart(4, "0")}`;

describe("caps on citations", () => {
  const many = (count: number, outcome: "no_end" | "backwards") =>
    Object.fromEntries(Array.from({ length: count }, (_, i) => [deviceN(i + 1), outcome]));

  it("cites the first 19 meters in device-id order and the whole item, 20 in all, so every meter stays reachable", () => {
    const record = withMeters(cases.C17, many(45, "backwards"));
    const result = investigate([record]);
    const finding = result.findings.find((f) => f.cat === "meter_backwards")!;
    expect(finding.cites).toHaveLength(RESULT_MAX_LIST);
    expect(finding.cites.at(-1)).toBe(`${E}#/items/meter_outcomes`);
    // C17's own meter (…c0d12) sorts before the added ones, which come in order.
    expect(finding.cites.slice(0, 3)).toEqual([
      `${E}#/items/meter_outcomes/${caseDeviceId("0d", "12")}`,
      `${E}#/items/meter_outcomes/${deviceN(1)}`,
      `${E}#/items/meter_outcomes/${deviceN(2)}`,
    ]);
    expect(unresolved(citationsOf(result), evidenceOf([record]))).toEqual([]);
    expect(siteDayResultProblem(result)).toBeNull();
  });

  it("holds a result of the worst shape to 120 citations and passes the schema", () => {
    // 45 meters that never reported an end and 45 whose counters went back, a no_data gap beside them.
    const base = withMeters(cases.C16, { ...many(45, "no_end") });
    const record = withMeters(
      { ...cases.C16, snapshot: base.snapshot } as CapturedCase,
      Object.fromEntries(Array.from({ length: 45 }, (_, i) => [deviceN(100 + i), "backwards" as const]))
    );
    const result = investigate([{ id: E, snapshot: record.snapshot }]);
    const total = citationsOf(result).length;
    expect(total).toBeLessThanOrEqual(RESULT_MAX_CITATIONS);
    expect(total).toBeGreaterThan(60);
    for (const list of [
      ...result.findings.map((f) => f.cites),
      ...result.hypotheses.flatMap((h) => [h.supports, h.against]),
    ]) {
      expect(list.length).toBeLessThanOrEqual(RESULT_MAX_LIST);
    }
    expect(siteDayResultProblem(result)).toBeNull();
    expect(unresolved(citationsOf(result), evidenceOf([{ id: E, snapshot: record.snapshot }]))).toEqual([]);
  });
});

/** A `from` the schema accepts for each refusal reason, found by asking § 6's own mapping. */
function refusalFrom(reason: SiteDayRefusalReason): { status: number; code?: string } {
  if (reason === "mixed_edges") return { status: 409, code: "METERING_CONFIGURATION" };
  if (reason === "unknown_refusal") return { status: 500 };
  for (const code of SITE_DAY_REFUSAL_CODES) {
    const mapped = siteDayRefusal(500, code);
    if (mapped.kind === "evidence" && mapped.reason === reason) return { status: 500, code };
  }
  throw new Error(`no refusal code maps to ${reason}`);
}

describe("the escalation rules the cases leave out", () => {
  const refusal = (reason: SiteDayRefusalReason, id: CaseId = "C12"): EvidenceRecord => {
    const snapshot = clone(cases.C12.snapshot) as SiteDayEvidenceRefused;
    snapshot.items.read = { ...snapshot.items.read, reason, from: refusalFrom(reason) };
    return { id: evidenceIdOf(id), snapshot };
  };
  const roleOf = (reason: SiteDayRefusalReason) => investigate([refusal(reason)]).escalateTo;

  it("R6: a defect in MGM or a provider code it does not know goes to the maintainer", () => {
    for (const reason of ["calculation_failed", "internal_error", "request_invalid", "unknown_refusal"] as const) {
      expect(roleOf(reason), reason).toBe("mgm_maintainer");
    }
  });

  it("R5 and R4: invalid data and unreadable timestamps go to the vendor; R4's refusal is the other category", () => {
    expect(roleOf("provider_invalid_data")).toBe("ems_vendor");
    expect(roleOf("provider_unreadable_timestamps")).toBe("ems_vendor");
    expect(investigate([refusal("provider_unreadable_timestamps")]).findings.map((f) => f.cat)).toEqual([
      "unreadable_timestamps",
    ]);
  });

  it("nothing else escalates: every other refusal is evidence_limited", () => {
    const escalating = new Set([
      "calculation_failed", "internal_error", "request_invalid", "unknown_refusal",
      "provider_invalid_data", "provider_unreadable_timestamps",
    ]);
    for (const reason of SITE_DAY_REFUSAL_REASONS.filter((r) => !escalating.has(r))) {
      expect(investigate([refusal(reason)]), reason).toMatchObject({ outcome: "evidence_limited", escalateTo: null });
    }
  });

  it("R6 outranks R5", () => {
    const maintainer = refusal("internal_error");
    const vendor = refusal("provider_invalid_data", "C13");
    expect(investigate([vendor, maintainer]).escalateTo).toBe("mgm_maintainer");
  });

  it("R6 outranks R4: two refused records, unreadable timestamps and a defect, go to the maintainer", () => {
    const result = investigate([refusal("provider_unreadable_timestamps"), refusal("internal_error", "C13")]);
    expect(result.findings.map((f) => f.cat).sort()).toEqual(["refusal", "unreadable_timestamps"]);
    expect(result.escalateTo).toBe("mgm_maintainer");
  });

  it("R4 outranks R1 and R2: dropped timestamps beside a backwards or a missing meter go to the vendor, not the technician", () => {
    for (const id of ["C17", "C15"] as const) {
      const plain = resultOf(id);
      expect(plain.escalateTo, `${id} without dropped timestamps`).toBe("field_technician");
      const snapshot = clone(cases[id].snapshot) as SiteDayEvidenceRead;
      snapshot.items.timestamps = { c: "fact", k: "timestamps", dropped: 3 };
      const result = investigate([{ id: evidenceIdOf(id), snapshot }]);
      expect(result.findings.map((f) => f.cat), id).toContain("unreadable_timestamps");
      expect(result.escalateTo, id).toBe("ems_vendor");
    }
  });

  it("R3's threshold is 120 minutes: 119 answers, 120 escalates", () => {
    const at = (minutes: number): EvidenceRecord => {
      const snapshot = clone(cases.C21.snapshot) as SiteDayEvidenceRead;
      snapshot.items.summary.noDataMin = minutes;
      return { id: evidenceIdOf("C21"), snapshot };
    };
    expect(investigate([at(119)])).toMatchObject({ outcome: "answered", escalateTo: null });
    expect(investigate([at(120)])).toMatchObject({ outcome: "escalation", escalateTo: "field_technician" });
  });

  it("R2 fires unless a gap covers the whole end window: a gap over only part of it leaves comms loss uncontradicted", () => {
    const record = (range: [number, number]): EvidenceRecord => {
      const snapshot = clone(cases.C16.snapshot) as SiteDayEvidenceRead;
      if (snapshot.items.no_data?.c !== "calculated") throw new Error("C16 has a no_data range");
      setGap(snapshot, range);
      return { id: evidenceIdOf("C16"), snapshot };
    };
    // The end window is bins 281 to 287, minutes 1405 to 1440.
    expect(investigate([record([1400, 1440])])).toMatchObject({ outcome: "evidence_limited", escalateTo: null });
    expect(investigate([record([1400, 1435])])).toMatchObject({ outcome: "escalation", escalateTo: "field_technician" });
  });
});

describe("what limits an answer", () => {
  it("an unreadable grid meter or battery limits nothing on a day with no gap", () => {
    for (const source of ["src_grid", "src_battery"] as const) {
      const snapshot = clone(cases.C01.snapshot) as SiteDayEvidenceRead;
      snapshot.items[source] = { c: "unavailable", k: "source", type: snapshot.items[source].type, reason: "source_not_readable" };
      expect(investigate([{ id: evidenceIdOf("C01"), snapshot }]), source).toMatchObject({
        outcome: "answered",
        findings: [],
        unavailable: [],
      });
    }
  });
});

describe("a meter's end window is searched from the bin after its own start reading", () => {
  const record = (gap: [number, number]): EvidenceRecord => {
    const snapshot = clone(cases.C16.snapshot) as SiteDayEvidenceRead;
    if (snapshot.items.no_data?.c !== "calculated") throw new Error("C16 has a no_data range");
    setGap(snapshot, gap);
    const readings = snapshot.items.meter_readings as unknown as Record<string, { start: [number, number] | null }>;
    readings[caseDeviceId("0c", "11")].start = [285, 1000];
    return { id: evidenceIdOf("C16"), snapshot };
  };

  it("so a gap over bins 286 and 287 contradicts the meter that started at bin 285, though the window opens at 281", () => {
    const [comms] = investigate([record([1430, 1440])]).hypotheses.filter((h) => h.code === "meter_comms_loss");
    expect(comms.against).toEqual([`${evidenceIdOf("C16")}#/items/no_data/ranges/0`]);
    // Without that start reading, the same gap covers no meter's whole window.
    const plain = clone(cases.C16.snapshot) as SiteDayEvidenceRead;
    if (plain.items.no_data?.c !== "calculated") throw new Error("C16 has a no_data range");
    setGap(plain, [1430, 1440]);
    const [uncontested] = investigate([{ id: evidenceIdOf("C16"), snapshot: plain }]).hypotheses.filter(
      (h) => h.code === "meter_comms_loss"
    );
    expect(uncontested.against).toEqual([]);
  });
});

describe("which evidence it reads", () => {
  it("refuses to answer from no evidence, with the error a step catches for any unusable evidence", () => {
    expect(() => investigate([])).toThrow(InvalidEvidenceError);
    expect(() => investigate([])).not.toThrow(RangeError);
    try {
      investigate([]);
      expect.unreachable();
    } catch (error) {
      expect(error).toMatchObject({ name: "InvalidEvidenceError", evidenceId: null, path: "records" });
    }
  });

  it("answers from the read and ignores refused records stored before it", () => {
    const refused = { id: evidenceIdOf("C01").replace(/01$/, "00"), snapshot: cases.C20.snapshot };
    const result = investigate([cases.C17.records[0], refused]);
    expect(result).toEqual(investigate(cases.C17.records));
  });

  it("cites every refused record when there is no read, in evidence-id order", () => {
    const a = { id: evidenceIdOf("C20"), snapshot: cases.C20.snapshot };
    const b = { id: evidenceIdOf("C12"), snapshot: cases.C12.snapshot };
    const result = investigate([a, b]);
    expect(result.findings).toEqual([
      { cat: "refusal", cites: [`${b.id}#/items/read`, `${a.id}#/items/read`] },
    ]);
    expect(result.unavailable).toEqual([{ cites: [`${b.id}#/items/read`] }, { cites: [`${a.id}#/items/read`] }]);
    expect(siteDayResultProblem(result)).toBeNull();
  });

  it("keeps a gap with no reading before it supported by its range", () => {
    const snapshot = clone(cases.C21.snapshot) as SiteDayEvidenceRead;
    if (snapshot.items.no_data?.c !== "calculated") throw new Error("C21 has a no_data range");
    snapshot.items.no_data.ruledOut = [{ grid: null, soc: null }];
    const [h] = investigate([{ id: evidenceIdOf("C21"), snapshot }]).hypotheses;
    expect(h.supports).toEqual([`${evidenceIdOf("C21")}#/items/no_data/ranges/0`]);
  });
});

describe("the lists and codes the investigator writes are the schema's", () => {
  it("only closed categories and hypothesis codes, whatever the case", () => {
    for (const c of CASES) {
      const result = resultOf(c.id);
      for (const f of result.findings) expect(RESULT_CATEGORIES).toContain(f.cat);
      for (const h of result.hypotheses) expect(RESULT_HYPOTHESES).toContain(h.code);
    }
  });
});


describe("the documents state the outcome rule the investigator applies", () => {
  const doc = (name: string) => readFileSync(path.resolve(__dirname, "../../../../../docs", name), "utf8");
  const casesDoc = doc("investigation-cases.md");
  const evidenceDoc = doc("investigation-evidence.md");

  it("both say what limits an answer in terms of `against`, and that R2 takes precedence", () => {
    // index.ts: `hypotheses.some((h) => h.against.length > 0)` limits the answer; R2 escalates before that.
    expect(casesDoc).toContain("a hypothesis has an `against` citation or the zone fell back");
    expect(evidenceDoc).toContain("a hypothesis has an `against` citation, or `window` has the `zone_fallback` caveat");
    expect(casesDoc).toContain("R2 takes precedence");
    expect(evidenceDoc).toContain("which takes precedence over `evidence_limited`");
  });

  it("the R2 row and its decision paragraph speak of covering a side, with no edit history", () => {
    const row = casesDoc.split("\n").find((line) => line.startsWith("| R2 |")) ?? "";
    expect(row).toContain("covers every bin of that side's narrowed search window");
    const paragraph = casesDoc.split("\n").find((line) => line.startsWith("Decided by tushabe on 30 November 2026")) ?? "";
    expect(paragraph).toContain("R2 is judged for each missing meter side, as its row says");
    expect(paragraph).not.toMatch(/it said|before\)/);
  });
});
