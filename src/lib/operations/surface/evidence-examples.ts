/**
 * Stored snapshots for the investigation view's examples: a read with the
 * shape of docs/investigation-evidence.md § 4's example (a low-battery gap, a
 * no-data gap, a known cut, three tenant meters and one unreadable), and a
 * refused read. Fixtures, not data: every id, figure and zone is invented, and
 * each parses through `siteDayEvidenceSchema` (the examples' test checks it).
 * Pure.
 */
import {
  SITE_DAY_PARAMS,
  SITE_DAY_UNITS,
  buildRefusedSiteDaySnapshot,
  siteDayRefusal,
  type SiteDayEvidenceRead,
  type SiteDayEvidenceRefused,
} from "@/lib/metering/site-day-evidence";

const BINS = 288;
const dev = (n: number) => `00000000-0000-4000-8000-0000000000d${n}`;

/** One value per bin; null inside a gap, where the site reported nothing. */
const bins = (value: (i: number) => number, gaps: readonly (readonly [number, number])[]) =>
  Array.from({ length: BINS }, (_, i) => (gaps.some(([from, to]) => i >= from && i <= to) ? null : value(i)));

const round1 = (n: number) => Math.round(n * 10) / 10;

export function exampleReadSnapshot(over: { date?: string; tz?: string; zone?: "microgrid" | "fallback" } = {}): SiteDayEvidenceRead {
  const date = over.date ?? "2026-11-20";
  const tz = over.tz ?? "Africa/Kampala";
  const zone = over.zone ?? "microgrid";
  // Gaps, in bins: 0 to 18 (battery floor), 120 to 128 (no data), 228 to 260 (a cut).
  const gaps = [[0, 18], [120, 128], [228, 260]] as const;
  const soc = bins((i) => round1(20 + (i % 40) * 1.1), gaps);
  // Bin 227 reads 0 V: the cut that the gap after it, bins 228 to 260, follows.
  const gridV = bins((i) => (i === 227 ? 0 : round1(228 + (i % 7) * 0.6)), gaps);
  const batW = bins((i) => round1(-300 + (i % 20) * 40), gaps);
  const gridW = bins((i) => round1(900 + (i % 11) * 25), gaps);
  const loadW = bins((i) => round1(1100 + (i % 13) * 30), gaps);
  const source = (type: "battery" | "grid_meter" | "inverter", device: string, component: string) =>
    ({ c: "fact", k: "source", type, device, edge: "edge0", component }) as const;
  return {
    schema: "site-day-evidence/1",
    window: {
      date,
      tz,
      zone,
      t0: Date.parse("2026-11-19T21:00:00Z"),
      res: 5,
      bins: BINS,
      ...(zone === "fallback" ? { caveat: ["zone_fallback"] as ["zone_fallback"] } : {}),
    },
    units: { ...SITE_DAY_UNITS },
    by: { calc: 1, provider: "synthetic" },
    params: { ...SITE_DAY_PARAMS },
    items: {
      src_battery: source("battery", dev(5), "ess0"),
      src_grid: source("grid_meter", dev(6), "meter0"),
      src_load: source("inverter", dev(7), "inverter0"),
      src_pv: { c: "unavailable", k: "source", type: "pv_meter", reason: "source_not_readable" },
      carry_in: { c: "fact", k: "carry_in", gridV: [-1, 231.4], soc: [-1, 14.8] },
      series: { c: "fact", k: "series", soc, batW, gridW, gridV, loadW, pvW: null },
      timestamps: { c: "fact", k: "timestamps", dropped: 0 },
      dark_cut: {
        c: "calculated",
        k: "dark",
        cause: "known_cut",
        ranges: [[1140, 1305]],
        min: 165,
        decidedBy: [{ ptr: "/items/series/gridV/227", v: 0 }],
      },
      dark_lowbat: {
        c: "calculated",
        k: "dark",
        cause: "low_battery",
        ranges: [[0, 95]],
        min: 95,
        decidedBy: [{ ptr: "/items/carry_in/soc/1", v: 14.8 }],
      },
      no_data: {
        c: "calculated",
        k: "no_data",
        ranges: [[600, 645]],
        min: 45,
        ruledOut: [
          { grid: { ptr: "/items/series/gridV/119", v: gridV[119] as number }, soc: { ptr: "/items/series/soc/119", v: soc[119] as number } },
        ],
      },
      meter_window: { c: "calculated", k: "meter_window", start: [209, 216], end: [281, 287] },
      meter_readings: {
        c: "fact",
        k: "meter_readings",
        [dev(1)]: { component: "meter1", start: [215, 48211], end: [287, 48903.5] },
        [dev(2)]: { component: "meter2", start: [215, 182340], end: [287, 1200] },
        [dev(3)]: { component: "meter3", start: [214, 90412.5], end: null },
      },
      meter_outcomes: { c: "calculated", k: "meter_outcomes", [dev(2)]: "backwards", [dev(3)]: "no_end" },
      m_unreadable: { c: "unavailable", k: "meters", reason: "tenant_meter_unreadable", devices: [dev(4)] },
      summary: {
        c: "calculated",
        k: "summary",
        darkMin: 260,
        darkInferredMin: 95,
        noDataMin: 45,
        knownMin: 1395,
        lightsOnPct: 81.36,
        cutMin: 265,
        tenantMetersEveningKwh: 0.69,
        metersLeftOut: 3,
      },
    },
  };
}

/** What a refusal code and status come to: the pair a snapshot stores for each reason the examples use. */
const REFUSED_BY: Readonly<Record<string, { status: number; code: string }>> = {
  provider_unavailable: { status: 502, code: "METERING_UNAVAILABLE" },
  metering_disabled: { status: 409, code: "metering_disabled" },
};

export function exampleRefusedSnapshot(reason: string, date = "2026-11-20"): SiteDayEvidenceRefused {
  const from = REFUSED_BY[reason];
  if (!from) throw new Error(`no example pair for the refusal reason "${reason}"`);
  const refusal = siteDayRefusal(from.status, from.code);
  if (refusal.kind !== "evidence" || refusal.reason !== reason) throw new Error(`the example pair for "${reason}" maps elsewhere`);
  return buildRefusedSiteDaySnapshot({
    date,
    zone: { tz: "Africa/Kampala", zone: "microgrid" },
    provider: "synthetic",
    sources: null,
    refusal,
  });
}
