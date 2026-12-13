/**
 * What an unreadable battery or grid meter limits, on days captured the way a
 * real read stores them (review of #369): the snapshot builder stores a range
 * item as `unavailable` (`input_unavailable`) only on a day that has a gap,
 * judged from the day's own computed ranges, so an unavailable range item
 * means a gap, and the investigator's check for one (`hasGap` in read-day.ts,
 * which counts any stored range item) agrees with the day itself. The
 * existing test of a source with no gap edits a clear day's snapshot by hand;
 * this one captures microgrids whose battery (03) or grid meter (04) is not
 * registered, over a month of the fixture's days, and holds the investigator
 * to the day's own `dark` and `noDataMinutes`. (Microgrid 08, with neither,
 * is C12's: its read is refused, so it has no snapshot to read.)
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { CASE_NOW, captureCase } from "@/lib/metering/__tests__/investigation-cases.capture";
import { CASES, type InvestigationCase } from "@/lib/metering/__tests__/investigation-cases.pins";
import type { SiteDayEvidenceRead } from "@/lib/metering/site-day-evidence";
import type { SiteDayRead } from "@/lib/metering/site-operations";
import { siteDayResultProblem } from "../../site-day-result";
import { investigate } from "../index";
import { citationsOf, unresolved } from "./pointers";

vi.useFakeTimers({ toFake: ["Date"] });

beforeAll(() => {
  vi.setSystemTime(CASE_NOW);
});
afterAll(() => {
  vi.useRealTimers();
});

const base = CASES.find((c) => c.id === "C07")!;
const ID = "00000000-0000-4000-8000-00000000e1ff";

type Day = { date: string; snapshot: SiteDayEvidenceRead; day: SiteDayRead };

/** A real capture of `microgrid` on `date`: the case machinery with another microgrid and date. */
async function day(microgrid: string, date: string): Promise<Day> {
  const capture = await captureCase({ ...base, microgrid, date } as InvestigationCase);
  if (capture.outcome !== "read") throw new Error(`${microgrid} ${date}: ${capture.outcome}`);
  return { date, snapshot: capture.snapshot, day: capture.day };
}

const RANGE_KEYS = ["dark_cut", "dark_lowbat", "dark_after_lowbat", "no_data"] as const;
const storedRangeItems = (s: SiteDayEvidenceRead) =>
  RANGE_KEYS.filter((key) => (s.items as unknown as Record<string, unknown>)[key] !== undefined);
const hasRealGap = (d: SiteDayRead) => d.dark.length > 0 || d.noDataMinutes > 0;

const DATES = Array.from({ length: 28 }, (_, i) => `2026-09-${String(i + 1).padStart(2, "0")}`);

describe.each([
  ["03", "its battery", ["src_battery"]],
  ["04", "its grid meter", ["src_grid"]],
] as const)("microgrid %s, with %s unregistered, over a month of days", (microgrid, _label, unreadable) => {
  let days: Day[];
  beforeAll(async () => {
    days = [];
    for (const date of DATES) days.push(await day(microgrid, date));
  });

  it("stores an unavailable range item only on a day that has a gap", () => {
    for (const d of days) {
      const items = d.snapshot.items as unknown as Record<string, { c?: string }>;
      for (const key of unreadable) expect(items[key].c, `${d.date} ${key}`).toBe("unavailable");
      if (!hasRealGap(d.day)) expect(storedRangeItems(d.snapshot), d.date).toEqual([]);
      else expect(storedRangeItems(d.snapshot).length, d.date).toBeGreaterThan(0);
    }
  });

  it("limits the answer on a day with a gap and on no other, as the day itself says", () => {
    for (const d of days) {
      const result = investigate([{ id: ID, snapshot: d.snapshot }]);
      const finding = result.findings.find((f) => f.cat === "source_unreadable");
      expect(Boolean(finding), d.date).toBe(hasRealGap(d.day));
      if (finding) {
        // The unreadable sources, then the range items stored unavailable, each cited and listed.
        const cites = (key: string) => `${ID}#/items/${key}`;
        const expected = [...unreadable, ...RANGE_KEYS.filter((k) => (d.snapshot.items as unknown as Record<string, { c?: string }>)[k]?.c === "unavailable")];
        const ordered = ["src_battery", "src_grid", ...RANGE_KEYS].filter((k) => expected.includes(k as never));
        expect(finding.cites, d.date).toEqual(ordered.map(cites));
        expect(result.unavailable.map((u) => u.cites[0]), d.date).toEqual(finding.cites);
      } else {
        expect(result.unavailable, d.date).toEqual([]);
      }
      expect(siteDayResultProblem(result), d.date).toBeNull();
      expect(unresolved(citationsOf(result), { [ID]: d.snapshot }), d.date).toEqual([]);
    }
  });

  it("covers days with a gap and days without, so neither check is vacuous", () => {
    const withGap = days.filter((d) => hasRealGap(d.day)).length;
    expect(withGap).toBeGreaterThan(0);
    expect(withGap).toBeLessThan(days.length);
  });
});

describe("two pinned examples of a battery that cannot be read", () => {
  it("2026-09-01: no gap, so the unreadable battery limits nothing and the day is answered", async () => {
    const d = await day("03", "2026-09-01");
    expect(storedRangeItems(d.snapshot)).toEqual([]);
    expect(d.snapshot.items.src_battery.c).toBe("unavailable");
    expect(investigate([{ id: ID, snapshot: d.snapshot }])).toMatchObject({ outcome: "answered", findings: [], unavailable: [] });
  });

  it("2026-09-07: a gap, so it limits the answer, citing the battery and the items that rest on it", async () => {
    const d = await day("03", "2026-09-07");
    expect(storedRangeItems(d.snapshot)).toEqual(["dark_lowbat", "dark_after_lowbat", "no_data"]);
    const result = investigate([{ id: ID, snapshot: d.snapshot }]);
    expect(result.outcome).toBe("evidence_limited");
    expect(result.findings).toEqual([
      { cat: "source_unreadable", cites: ["src_battery", "dark_lowbat", "dark_after_lowbat", "no_data"].map((k) => `${ID}#/items/${k}`) },
    ]);
  });
});
