/**
 * The regeneration test of #133's investigation cases
 * (docs/investigation-cases.md §1 "Rules that keep the set deterministic"):
 * each case is rebuilt from its pins through `MeteringCapability.getSiteDay`
 * and the synthetic provider, and its scenario and figures are checked
 * against §2; its evidence is captured through `captureSiteDay` and checked
 * against `CASE_EVIDENCE` (investigation-cases.evidence.ts). A pin that
 * moves fails here. The expected result is checked by the investigator's own
 * tests (src/lib/operations/investigator/__tests__/cases.test.ts).
 *
 * The stubs that stand in for §1's installation are in
 * investigation-cases.capture.ts, which the investigator's tests share.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { startOfDayInZone } from "@/lib/timezone/day-key";
import {
  siteDayEvidenceSchema,
  resolveEvidencePointer,
  meterEntries,
  type MeterReading,
  type SiteDayEvidenceRead,
  type SiteDayItemKey,
  type SummaryFigure,
} from "../site-day-evidence";
import { SITE_DAY_CALC_VERSION, type SiteDayRead, type TimeRange } from "../site-operations";
import { CASE_DEVICES, caseDeviceId, caseEdgeId, caseMicrogridId } from "../fixture/case-ids";
import { SITE_FIXTURE_SEED, siteScenario } from "../fixture/site-samples";
import {
  CASES,
  CASE_VARIANTS,
  CLEAR_DEFAULTS,
  type CaseFigures,
  type InvestigationCase,
  type MinuteRange,
} from "./investigation-cases.pins";
import {
  CASE_EVIDENCE,
  CLEAR_ITEMS,
  SUMMARY_FROM_FIGURES,
  type CaseEvidence,
  type ExpectedItem,
} from "./investigation-cases.evidence";
import { CASE_NOW, RECORDED_WINDOW, capabilityFor } from "./investigation-cases.capture";

const minutes = (day: SiteDayRead, ranges: TimeRange[]): MinuteRange[] =>
  ranges.map((r) => [(r.startMs - day.dayStartMs) / 60_000, (r.endMs - day.dayStartMs) / 60_000]);

function figuresOf(day: SiteDayRead): CaseFigures {
  return {
    darkMinutes: day.darkMinutes,
    darkInferredMinutes: day.darkInferredMinutes,
    noDataMinutes: day.noDataMinutes,
    knownMinutes: day.knownMinutes,
    lightsOnPct: day.lightsOnPct as number,
    cutMinutes: day.cutMinutes,
    housesEveningMetersMissing: day.housesEveningMetersMissing,
    housesEveningKwh: day.housesEveningKwh,
    dark: minutes(day, day.dark),
    cuts: day.cuts === null ? null : minutes(day, day.cuts),
    bins: day.soc.length,
    zone: day.read.zone,
    timezone: day.timezone,
    unreadableTimestamps: day.read.unreadableTimestamps,
    sources: day.sources,
  };
}

beforeAll(() => {
  // Only the clock: faking every timer can stall awaited provider code.
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(CASE_NOW);
});

afterAll(() => {
  vi.useRealTimers();
});

describe("case ids", () => {
  it("builds §1's identifiers", () => {
    expect(caseMicrogridId("0a")).toBe("00000000-0000-4000-8000-0000000c000a");
    expect(caseDeviceId("05", "13")).toBe("00000000-0000-4000-8000-0000000c0513");
    expect(caseEdgeId("09")).toBe("SYNTHETIC-EDGE-CASE-09");
    expect(caseEdgeId("0a")).toBe("SYNTHETIC-EDGE-CASE-10");
    expect(caseEdgeId("14")).toBe("SYNTHETIC-EDGE-CASE-20");
    for (const nn of ["00", "15", "1", "0A", "x1"]) expect(() => caseMicrogridId(nn)).toThrow(RangeError);
  });

  it("has a variant for each of the 20 microgrids, and every case names one", () => {
    const numbers = Array.from({ length: 20 }, (_, i) => (i + 1).toString(16).padStart(2, "0"));
    expect(Object.keys(CASE_VARIANTS).sort()).toEqual(numbers);
    expect(CASES.map((c) => c.id)).toEqual(
      Array.from({ length: 24 }, (_, i) => `C${String(i + 1).padStart(2, "0")}`)
    );
    for (const c of CASES) expect(CASE_VARIANTS[c.microgrid], c.id).toBeDefined();
    // Only 0a is organization B's.
    expect(Object.entries(CASE_VARIANTS).filter(([, v]) => v.org === "B").map(([nn]) => nn)).toEqual(["0a"]);
  });

  it("has expected evidence for every case that exists", () => {
    // So whoever turns a case to `exists` fills its evidence in the same commit.
    const missing = CASES.filter((c) => c.mechanism === "exists" && !CASE_EVIDENCE[c.id]).map((c) => c.id);
    expect(missing).toEqual([]);
    for (const c of CASES) {
      const evidence = CASE_EVIDENCE[c.id];
      if (!evidence || !c.read) continue;
      expect(evidence.outcome === "read", c.id).toBe(c.read.ok);
    }
  });

  it("has a read for every existing case and none for a pending one", () => {
    // The type already ties them; this catches a cast or a widened type, since
    // a case that lost its read would otherwise become a todo with no failure.
    for (const c of CASES) expect(c.read !== null, c.id).toBe(c.mechanism === "exists");
  });
});

describe.each(CASES)("$id", (c) => {
  it(`draws ${c.scenario} on microgrid ${c.microgrid}, ${c.date}`, () => {
    expect(siteScenario(SITE_FIXTURE_SEED, caseMicrogridId(c.microgrid), c.date)).toBe(c.scenario);
  });

  const read = c.read;
  if (read === null) {
    it.todo("figures, once the scenario exists");
  } else if (read.ok) {
    it("reads the day with §2's figures, and a clear day's elsewhere", async () => {
      const result = await capabilityFor(c).getSiteDay({
        microgrid_id: caseMicrogridId(c.microgrid),
        date: c.date,
      });
      if (!result.ok) throw new Error(`Refused: ${result.status} ${result.code}`);
      const actual = figuresOf(result.data);
      const { housesEveningKwh, lightsOnPct, ...exact } = { ...CLEAR_DEFAULTS, ...read.figures };
      const { housesEveningKwh: actualKwh, lightsOnPct: actualLit, ...actualExact } = actual;
      expect(actualExact).toEqual(exact);
      if (housesEveningKwh === null) expect(actualKwh).toBeNull();
      else expect(actualKwh).toBeCloseTo(housesEveningKwh, 3);
      expect(actualLit).toBeCloseTo(lightsOnPct, 2);
    });
  } else {
    it(`is refused with ${read.status} ${read.code}`, async () => {
      const result = await capabilityFor(c).getSiteDay({
        microgrid_id: caseMicrogridId(c.microgrid),
        date: c.date,
      });
      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect({ status: result.status, code: result.code }).toEqual({ status: read.status, code: read.code });
    });
  }

  if (c.mechanism === "pending") {
    it.todo("evidence (after its scenario exists)");
  } else {
    it("captures §2's evidence", async () => {
      const evidence = CASE_EVIDENCE[c.id];
      if (!evidence) throw new Error(`${c.id} has no expected evidence`);
      await expectEvidence(c, evidence);
    });
  }
});


const exactItem = (item: unknown): ExpectedItem => {
  const { c, reason, in: inputs } = item as { c: ExpectedItem["c"]; reason?: string; in?: string[] };
  return c === "unavailable"
    ? ({ c, reason, ...(inputs ? { in: inputs } : {}) } as ExpectedItem)
    : ({ c } as ExpectedItem);
};

/** The case's capture, checked against its expected evidence and its pins. */
async function expectEvidence(c: InvestigationCase, expected: CaseEvidence) {
  const window = RECORDED_WINDOW(c);
  const query = { microgrid_id: caseMicrogridId(c.microgrid), date: c.date };
  const capture = await capabilityFor(c).captureSiteDay(query, window);
  expect(capture.outcome).toBe(expected.outcome);
  if (capture.outcome === "access_refused") throw new Error(`${c.id} was refused access`);
  expect(siteDayEvidenceSchema.safeParse(capture.snapshot).success).toBe(true);
  const snapshot = capture.snapshot;
  expect(snapshot.by.calc).toBe(SITE_DAY_CALC_VERSION);
  expect(snapshot.window.date).toBe(c.date);

  if (expected.outcome === "refused") {
    if (capture.outcome !== "refused") throw new Error("not refused");
    const refused = capture.snapshot;
    const items = Object.fromEntries(Object.entries(refused.items).filter(([key]) => key !== "read"));
    expect(Object.fromEntries(Object.entries(items).map(([key, item]) => [key, exactItem(item)]))).toEqual(
      expected.items
    );
    expect(refused.items.read).toEqual({ c: "unavailable", k: "read", ...expected.read });
    expect(refused.by.provider).toBe(expected.provider);
    expect(capture.zoneRead).toEqual(expected.zoneRead);
    expect({ tz: refused.window.tz, zone: refused.window.zone }).toEqual(expected.window);
    expect(refused.window.caveat !== undefined).toBe(expected.window.zone === "fallback");
    return;
  }

  if (capture.outcome !== "read" || !c.read?.ok) throw new Error("not read");
  const s: SiteDayEvidenceRead = capture.snapshot;
  const pins = { ...CLEAR_DEFAULTS, ...c.read.figures };

  // Keys and kinds: CLEAR_ITEMS with the case's changes, and timestamps from the pins.
  const kinds: Partial<Record<SiteDayItemKey, ExpectedItem>> = {};
  for (const [key, item] of Object.entries({ ...CLEAR_ITEMS, ...expected.items })) {
    if (item) kinds[key as SiteDayItemKey] = item;
  }
  kinds.timestamps =
    pins.unreadableTimestamps === null ? { c: "unavailable", reason: "not_reported" } : { c: "fact" };
  expect(Object.keys(s.items).sort()).toEqual(Object.keys(kinds).sort());
  for (const [key, item] of Object.entries(s.items)) {
    expect(exactItem(item), key).toEqual(kinds[key as SiteDayItemKey]);
  }
  if (pins.unreadableTimestamps !== null) {
    expect(s.items.timestamps).toEqual({ c: "fact", k: "timestamps", dropped: pins.unreadableTimestamps });
  }

  // Window, from the pins.
  expect(s.window).toMatchObject({ tz: pins.timezone, zone: pins.zone, bins: pins.bins, res: 5 });
  expect(s.window.caveat !== undefined).toBe(pins.zone === "fallback");
  expect(s.window.t0).toBe(startOfDayInZone(c.date, pins.timezone).getTime());

  // Ranges and what decided them, each pointer resolving to its value.
  for (const key of ["dark_cut", "dark_lowbat", "dark_after_lowbat", "no_data"] as const) {
    const item = s.items[key];
    if (item?.c !== "calculated") {
      expect(expected.ranges?.[key], key).toBeUndefined();
      continue;
    }
    expect(item.ranges, key).toEqual(expected.ranges?.[key]);
    if (item.k === "no_data") {
      expect(item.ruledOut.map((r) => ({ grid: r.grid?.ptr ?? null, soc: r.soc?.ptr ?? null }))).toEqual(
        expected.ruledOut
      );
      for (const r of item.ruledOut) {
        for (const p of [r.grid, r.soc]) if (p) expect(resolveEvidencePointer(s, p.ptr)).toBe(p.v);
      }
    } else {
      expect(item.decidedBy.map((p) => p.ptr)).toEqual(expected.decidedBy?.[key as Exclude<typeof key, "no_data">]);
      for (const p of item.decidedBy) {
        const at = resolveEvidencePointer(s, p.ptr);
        if ("v" in p) expect(at).toBe(p.v);
        else expect(Array.isArray(at)).toBe(true);
      }
    }
  }

  // Summary: the pinned figures, with rule Z's nulls.
  const nulls = new Set(expected.nullFigures ?? []);
  for (const [figure, field] of Object.entries(SUMMARY_FROM_FIGURES) as [SummaryFigure, keyof typeof pins][]) {
    const stored = s.items.summary[figure];
    if (nulls.has(figure)) expect(stored, figure).toBeNull();
    else if (figure === "tenantMetersEveningKwh") expect(stored as number).toBeCloseTo(pins[field] as number, 3);
    else if (figure === "lightsOnPct") expect(stored as number).toBeCloseTo(pins[field] as number, 2);
    else expect(stored, figure).toEqual(pins[field]);
  }

  // Meters: the window, each reading's component, the outcomes and the unreadable meters.
  expect(s.items.meter_window).toEqual({
    c: "calculated",
    k: "meter_window",
    ...(expected.meterWindow ?? { start: [209, 216], end: [281, 287] }),
  });
  const variant = CASE_VARIANTS[c.microgrid];
  for (const [id, reading] of meterEntries<MeterReading>(s.items.meter_readings)) {
    const dd = id.slice(-2);
    expect(id).toBe(caseDeviceId(c.microgrid, dd));
    expect(reading.component).toBe(CASE_DEVICES.find((d) => d.dd === dd)?.componentId);
    const pinned = expected.meterReadings?.[dd as "11"];
    if (pinned) expect({ start: reading.start, end: reading.end }).toEqual(pinned);
  }
  const readable = CASE_DEVICES.filter(
    (d) => d.tenantLinked && !variant.omit.includes(d.dd) && !variant.legacy.includes(d.dd)
  ).map((d) => caseDeviceId(c.microgrid, d.dd));
  expect(meterEntries(s.items.meter_readings).map(([id]) => id)).toEqual(readable);
  expect(Object.fromEntries(meterEntries<string>(s.items.meter_outcomes).map(([id, o]) => [id.slice(-2), o]))).toEqual(
    expected.meterOutcomes ?? {}
  );
  const devices = (list: string[] | undefined) => (list ?? []).map((dd) => caseDeviceId(c.microgrid, dd));
  expect(s.items.m_unreadable?.devices ?? []).toEqual(devices(expected.unreadable?.tenant_meter_unreadable));
  expect(s.items.m_id_not_storable?.devices ?? []).toEqual(devices(expected.unreadable?.id_not_storable));

  expect(capture.zoneRead).toEqual({ tz: pins.timezone, zone: pins.zone });
  expect(capture.endedBeforeDay).toBe(false);

  // The same figures as the page's read of the day.
  const page = await capabilityFor(c).getSiteDay(query);
  if (!page.ok) throw new Error(`Refused: ${page.status} ${page.code}`);
  const figures = figuresOf(page.data);
  for (const [figure, field] of Object.entries(SUMMARY_FROM_FIGURES) as [SummaryFigure, keyof CaseFigures][]) {
    const stored = s.items.summary[figure];
    if (stored !== null) expect(stored, figure).toBe(figures[field]);
  }
}
