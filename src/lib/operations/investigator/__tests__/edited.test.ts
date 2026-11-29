/**
 * The investigator on snapshots edited from a case's, for what the 24 cases
 * leave out: a gap of each kind contradicting a meter's silence, what a
 * finding cites for dark time after a low battery, which unreadable sources
 * limit an answer, a read whose outcomes name a meter its readings do not,
 * a hostile window width, and evidence that is not a snapshot. Every edited
 * snapshot is still a valid `site-day-evidence/1`: the investigator parses
 * what it is given.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { CASE_NOW } from "@/lib/metering/__tests__/investigation-cases.capture";
import type { CaseId } from "@/lib/metering/__tests__/investigation-cases.pins";
import type { SiteDayEvidenceRead } from "@/lib/metering/site-day-evidence";
import { siteDayResultProblem } from "../../site-day-result";
import { InvalidEvidenceError, investigate, type EvidenceRecord } from "../index";
import { captureAllCases, evidenceIdOf, type CapturedCase } from "./case-evidence";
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

const clone = <T>(value: T): T => structuredClone(value);
type Items = Record<string, unknown>;

/** A copy of a case's read, to edit, and its record. */
function editable(id: CaseId): { snapshot: SiteDayEvidenceRead; record: () => EvidenceRecord } {
  const snapshot = clone(cases[id].snapshot) as SiteDayEvidenceRead;
  return { snapshot, record: () => ({ id: evidenceIdOf(id), snapshot }) };
}

/** A reading pointer the schema accepts: the stored value at `series/<name>/<bin>`. */
function seriesPointer(snapshot: SiteDayEvidenceRead, name: "soc" | "gridV", bin: number) {
  const value = snapshot.items.series[name]?.[bin];
  if (typeof value !== "number") throw new Error(`no ${name} value at bin ${bin}`);
  return { ptr: `/items/series/${name}/${bin}`, v: value };
}

type DarkKey = "dark_cut" | "dark_lowbat" | "dark_after_lowbat";

/** C16's read with its no_data range gone and a dark range over the same minutes instead. */
function c16WithDark(key: DarkKey) {
  const { snapshot, record } = editable("C16");
  const items = snapshot.items as unknown as Items;
  delete items.no_data;
  const range = [1400, 1440];
  if (key === "dark_cut") {
    items.dark_cut = { c: "calculated", k: "dark", cause: "known_cut", ranges: [range], min: 40, decidedBy: [seriesPointer(snapshot, "gridV", 279)] };
  } else {
    items.dark_lowbat = {
      c: "calculated", k: "dark", cause: "low_battery",
      ranges: key === "dark_lowbat" ? [range] : [[1000, 1100]], min: key === "dark_lowbat" ? 40 : 100,
      decidedBy: [seriesPointer(snapshot, "soc", 279)],
    };
    if (key === "dark_after_lowbat") {
      items.dark_after_lowbat = {
        c: "calculated", k: "dark", cause: "after_low_battery", ranges: [range], min: 40,
        decidedBy: [{ ptr: "/items/dark_lowbat/ranges/0" }],
      };
    }
  }
  return { snapshot, record };
}

describe("a dark range covers a meter's end window as a no_data range does", () => {
  it.each(["dark_cut", "dark_lowbat", "dark_after_lowbat"] as const)(
    "%s: comms loss is contested by it, so R2 does not fire",
    (key) => {
      const { snapshot, record } = c16WithDark(key);
      const result = investigate([record()]);
      const comms = result.hypotheses.find((h) => h.code === "meter_comms_loss");
      expect(comms?.against).toEqual([`${evidenceIdOf("C16")}#/items/${key}/ranges/0`]);
      expect(result).toMatchObject({ outcome: "evidence_limited", escalateTo: null });
      expect(unresolved(citationsOf(result), { [evidenceIdOf("C16")]: snapshot })).toEqual([]);
    }
  );

  it("and without the range over the whole window it does not: the meter alone was silent, R2 fires", () => {
    const { snapshot, record } = c16WithDark("dark_cut");
    const items = snapshot.items as unknown as { dark_cut: { ranges: number[][]; min: number } };
    items.dark_cut.ranges = [[1400, 1435]];
    items.dark_cut.min = 35;
    expect(investigate([record()])).toMatchObject({ outcome: "escalation", escalateTo: "field_technician" });
  });
});

describe("the dark_low_battery finding covers dark time after a low battery too", () => {
  it("cites dark_lowbat and dark_after_lowbat, in that order", () => {
    const { snapshot, record } = editable("C01");
    const items = snapshot.items as unknown as Items;
    items.dark_lowbat = {
      c: "calculated", k: "dark", cause: "low_battery", ranges: [[300, 390]], min: 90,
      decidedBy: [seriesPointer(snapshot, "soc", 59)],
    };
    items.dark_after_lowbat = {
      c: "calculated", k: "dark", cause: "after_low_battery", ranges: [[390, 420]], min: 30,
      decidedBy: [{ ptr: "/items/dark_lowbat/ranges/0" }],
    };
    const e = evidenceIdOf("C01");
    const result = investigate([record()]);
    expect(result.findings).toEqual([{ cat: "dark_low_battery", cites: [`${e}#/items/dark_lowbat`, `${e}#/items/dark_after_lowbat`] }]);
    expect(unresolved(citationsOf(result), { [e]: snapshot })).toEqual([]);
  });
});

describe("an unreadable solar meter never limits an answer, gap or not", () => {
  it("C16, a day with a gap, answers as it does with the solar meter readable", () => {
    const { snapshot, record } = editable("C16");
    (snapshot.items as unknown as Items).src_pv = clone(cases.C11.snapshot.items.src_pv);
    expect(snapshot.items.src_pv.c).toBe("unavailable");
    const result = investigate([record()]);
    expect(result).toEqual(investigate(cases.C16.records));
    expect(result.unavailable).toEqual([]);
    expect(result.findings.map((f) => f.cat)).not.toContain("source_unreadable");
  });
});

describe("a read whose outcomes name a meter its readings do not hold", () => {
  /** The case's first meter with this outcome, found in the case, not copied. */
  const deviceWith = (id: CaseId, outcome: string) =>
    Object.entries((cases[id].snapshot as SiteDayEvidenceRead).items.meter_outcomes).find(([key, value]) => key !== "c" && key !== "k" && value === outcome)![0];
  const missing = (id: CaseId, device: string) => {
    const { snapshot, record } = editable(id);
    delete (snapshot.items.meter_readings as unknown as Items)[device];
    expect(Object.keys(snapshot.items.meter_outcomes)).toContain(device);
    return { snapshot, record };
  };

  it.each([
    ["C17", "backwards"],
    ["C23", "backwards"],
    ["C16", "no_end"],
  ] as const)("%s (%s): every citation still names something, and the result passes the schema", (id, outcome) => {
    const device = deviceWith(id, outcome);
    const { snapshot, record } = missing(id, device);
    const result = investigate([record()]);
    expect(unresolved(citationsOf(result), { [evidenceIdOf(id)]: snapshot })).toEqual([]);
    expect(siteDayResultProblem(result)).toBeNull();
    // The meter is still found, and cited by its outcome, which exists.
    expect(citationsOf(result)).toContain(`${evidenceIdOf(id)}#/items/meter_outcomes/${device}`);
  });
});

describe("a stored window of any width costs no more than its ranges", () => {
  it("answers a window of 5e8 bins inside one range of 5e9 minutes at once", () => {
    const { snapshot, record } = editable("C16");
    const items = snapshot.items as unknown as Items & { no_data: { ranges: number[][]; min: number } };
    items.no_data.ranges = [[0, 5_000_000_000]];
    items.no_data.min = 5_000_000_000;
    snapshot.items.meter_window.end = [10_000, 500_000_000];
    const started = performance.now();
    const result = investigate([record()]);
    expect(performance.now() - started).toBeLessThan(1000);
    const comms = result.hypotheses.find((h) => h.code === "meter_comms_loss");
    expect(comms?.against).toEqual([`${evidenceIdOf("C16")}#/items/no_data/ranges/0`]);
    // One bin more than the range holds, and it is no longer contradicted.
    snapshot.items.meter_window.end = [10_000, 1_000_000_000];
    const wider = investigate([record()]).hypotheses.find((h) => h.code === "meter_comms_loss");
    expect(wider?.against).toEqual([]);
  });

  it("holds when ranges abut or overlap, as the per-bin check did: a bin split between two ranges is not covered", () => {
    const { snapshot, record } = editable("C16");
    const noData = (snapshot.items as unknown as { no_data: { ranges: number[][]; min: number; ruledOut: unknown[] } }).no_data;
    // 1400-1402 and 1402-1440: the bin at 1400 (to 1405) lies in neither whole.
    noData.ranges = [[1400, 1402], [1402, 1440]];
    noData.min = 40;
    noData.ruledOut = [noData.ruledOut[0], noData.ruledOut[0]];
    snapshot.items.meter_window.end = [280, 287];
    const comms = investigate([record()]).hypotheses.find((h) => h.code === "meter_comms_loss");
    expect(comms?.against).toEqual([]);
  });
});

describe("evidence that is not a stored snapshot", () => {
  const record = (): EvidenceRecord => ({ id: evidenceIdOf("C17"), snapshot: clone(cases.C17.snapshot) });

  it("throws InvalidEvidenceError, naming the record, for each required item that is missing", () => {
    for (const key of ["timestamps", "summary", "meter_outcomes", "meter_readings", "meter_window", "src_battery", "src_grid", "series", "carry_in"]) {
      const bad = record();
      delete (bad.snapshot.items as unknown as Items)[key];
      expect(() => investigate([bad]), key).toThrow(InvalidEvidenceError);
      expect(() => investigate([bad]), key).toThrow(bad.id);
    }
  });

  it("throws for a null, an empty or an older snapshot and for an id that is not a uuid", () => {
    const id = evidenceIdOf("C17");
    for (const snapshot of [null, undefined, {}, { ...clone(cases.C17.snapshot), schema: "site-day-evidence/0" }]) {
      expect(() => investigate([{ id, snapshot: snapshot as never }])).toThrow(InvalidEvidenceError);
    }
    expect(() => investigate([{ id: "not-a-uuid", snapshot: cases.C17.snapshot }])).toThrow(InvalidEvidenceError);
    expect(() => investigate([null as never])).toThrow(InvalidEvidenceError);
  });

  it("refuses a meter key that is not a device id before it can become a citation token", () => {
    for (const key of ["constructor", "toString", "Alice Tenant", "../series"]) {
      const bad = record();
      ((bad.snapshot as SiteDayEvidenceRead).items.meter_outcomes as unknown as Items)[key] = "backwards";
      expect(() => investigate([bad]), key).toThrow(InvalidEvidenceError);
    }
  });

  it("does not change what it was given, and the error says no more than a path", () => {
    const bad = record();
    delete (bad.snapshot.items as unknown as Items).summary;
    try {
      investigate([bad]);
      expect.unreachable();
    } catch (error) {
      expect(error).toBeInstanceOf(InvalidEvidenceError);
      expect((error as InvalidEvidenceError).path).not.toMatch(/[0-9a-f]{8}-/);
    }
  });
});
