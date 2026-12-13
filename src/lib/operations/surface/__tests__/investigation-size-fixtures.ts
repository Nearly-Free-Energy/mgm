/**
 * What the investigation view's size tests build (#133 A3-4, A3-5): the
 * largest snapshot the database stores and the shapes that stress each of the
 * ext's caps, as stored records and a stored investigation, and a result with
 * the most citations. Shared by investigation-size.test.ts, which measures
 * the model's answer, and assistant-read.test.ts, which reads the same worst
 * case through the host's read interface and its 200,000-character cap.
 * Fixtures, not data: no id or figure here belongs to a real site.
 */
import type { SiteDayEvidence, SiteDayEvidenceRead } from "@/lib/metering/site-day-evidence";
import type { SiteDayResult } from "../../site-day-result";
import type { Investigation, InvestigationEvidence } from "../../types";
import { exampleReadSnapshot } from "../evidence-examples";
import { IDS } from "../examples";

/** What `fn_operation_capture` holds a stored snapshot to: its `jsonb::text` (evidence § 8). */
export const STORED_MAX_BYTES = 128 * 1024;

// ── Building the largest snapshot ───────────────────────────────────────────

/** A seeded generator, so a run builds the same numbers every time. */
function seeded(seed: number) {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** `jsonb::text` as Postgres prints it: `", "` and `": "` separators (evidence § 8). Numbers here never take an exponent. */
export function storedText(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(storedText).join(", ")}]`;
  if (value !== null && typeof value === "object") {
    return `{${Object.entries(value).map(([k, v]) => `${JSON.stringify(k)}: ${storedText(v)}`).join(", ")}}`;
  }
  return JSON.stringify(value);
}
export const storedBytes = (value: unknown) => new TextEncoder().encode(storedText(value)).length;

export const deviceId = (n: number) => `00000000-0000-4000-8000-${n.toString(16).padStart(12, "0")}`;
const BINS = 300;
const GAPS = 100;

/** The largest shape the schema holds, with `meters` tenant meters (each with an outcome when `n % 2 === 0`). */
export function snapshotWith(meters: number): SiteDayEvidenceRead {
  const rnd = seeded(7);
  const base = exampleReadSnapshot();
  // Bins 31, 33 … are each a one-bin gap, with the bin before it online.
  const isGap = (i: number) => i >= 31 && i < 31 + 2 * GAPS && (i - 31) % 2 === 0;
  const series = (scale: number) => Array.from({ length: BINS }, (_, i) => (isGap(i) ? null : rnd() * scale));
  const soc = series(100);
  const gridV = series(240);
  // The deciding readings of the cut and of the low-battery gap.
  gridV[227] = 0;
  const readings: Record<string, unknown> = { c: "fact", k: "meter_readings" };
  const outcomes: Record<string, unknown> = { c: "calculated", k: "meter_outcomes" };
  for (let n = 0; n < meters; n++) {
    const id = deviceId(n + 1);
    readings[id] = { component: `meter${n}`, start: [215, rnd() * 1e6], end: [287, rnd() * 1e6] };
    if (n % 2 === 0) outcomes[id] = "backwards";
  }
  const gapBins = Array.from({ length: GAPS }, (_, k) => 31 + 2 * k);
  return {
    ...base,
    window: { ...base.window, bins: BINS },
    items: {
      ...base.items,
      series: { c: "fact", k: "series", soc, batW: series(5000), gridW: series(5000), gridV, loadW: series(5000), pvW: series(3000) },
      dark_cut: {
        c: "calculated",
        k: "dark",
        cause: "known_cut",
        ranges: [[1140, 1305]],
        min: 165,
        decidedBy: [{ ptr: "/items/series/gridV/227", v: 0 }],
      },
      no_data: {
        c: "calculated",
        k: "no_data",
        ranges: gapBins.map((bin) => [bin * 5, bin * 5 + 5] as [number, number]),
        min: GAPS * 5,
        ruledOut: gapBins.map((bin) => ({
          grid: { ptr: `/items/series/gridV/${bin - 1}`, v: gridV[bin - 1] as number },
          soc: { ptr: `/items/series/soc/${bin - 1}`, v: soc[bin - 1] as number },
        })),
      },
      meter_readings: readings as never,
      meter_outcomes: outcomes as never,
      m_unreadable: { c: "unavailable", k: "meters", reason: "tenant_meter_unreadable", devices: [deviceId(900_001)] },
    },
  };
}

/** The most meters a snapshot holds and still stores within the database's bound. */
export function largestSnapshot(): { snapshot: SiteDayEvidenceRead; meters: number } {
  let low = 0;
  let high = 1_500;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (storedBytes(snapshotWith(mid)) <= STORED_MAX_BYTES) low = mid;
    else high = mid - 1;
  }
  return { snapshot: snapshotWith(low), meters: low };
}

/** The most entries `fill` can put in one list of a snapshot before its stored text passes the bound. */
export function densest(fill: (n: number) => SiteDayEvidenceRead): { snapshot: SiteDayEvidenceRead; n: number } {
  let low = 1;
  let high = 40_000;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (storedBytes(fill(mid)) <= STORED_MAX_BYTES) low = mid;
    else high = mid - 1;
  }
  return { snapshot: fill(low), n: low };
}

// ── Building the answer ─────────────────────────────────────────────────────

export const OP = IDS.op(1);
export const MICROGRID = "00000000-0000-4000-8000-0000000000a1";
export const evidenceId = (n: number) => IDS.ev(n);

export const stored = (n: number, snapshot: SiteDayEvidence): InvestigationEvidence => ({
  id: evidenceId(n),
  attemptKey: "00000000-0000-4000-8000-0000000000aa",
  schemaName: "site-day-evidence/1",
  outcome: "read" in snapshot.items ? "refused" : "read",
  size: storedBytes(snapshot),
  capturedAt: "2026-11-21T08:30:04Z",
  snapshot,
});

/** A result holding as many citations as one may (120), most of them to meters, in the longest form. */
export function largestResult(evidence: string): SiteDayResult {
  const cite = (n: number) => `${evidence}#/items/meter_outcomes/${deviceId(n + 1)}`;
  const list = (from: number, count: number) => Array.from({ length: count }, (_, i) => cite(from + i));
  const result: SiteDayResult = {
    schema: "site-day-result/1",
    outcome: "escalation",
    escalateTo: "field_technician",
    findings: [
      { cat: "dark_known_cut", cites: [`${evidence}#/items/dark_cut`] },
      { cat: "dark_low_battery", cites: [`${evidence}#/items/dark_lowbat`] },
      { cat: "no_data", cites: [`${evidence}#/items/no_data`] },
      { cat: "meter_no_reading", cites: list(0, 20) },
      { cat: "meter_backwards", cites: list(20, 20) },
      { cat: "meter_unreadable", cites: [`${evidence}#/items/m_unreadable`] },
    ],
    hypotheses: [
      { code: "gateway_or_link_down", finding: 2, supports: list(0, 10), against: list(10, 10), confirmBy: "provider_history" },
      { code: "meter_comms_loss", finding: 3, supports: list(40, 10), against: list(50, 10), confirmBy: "field_check" },
      { code: "meter_counter_reset_or_replaced", finding: 4, supports: list(60, 10), against: list(70, 10), confirmBy: "field_check" },
    ],
    unavailable: [{ cites: [`${evidence}#/items/m_unreadable`, ...list(80, 15)] }],
  };
  return result;
}

export const citationsIn = (r: SiteDayResult) =>
  r.findings.reduce((n, f) => n + f.cites.length, 0) +
  r.hypotheses.reduce((n, h) => n + h.supports.length + h.against.length, 0) +
  r.unavailable.reduce((n, u) => n + u.cites.length, 0);

export const investigation = (result: SiteDayResult): Investigation => ({
  id: OP,
  microgridId: MICROGRID,
  organizationId: "00000000-0000-4000-8000-0000000000a0",
  windowDate: "2026-11-20",
  windowTz: "Africa/Kampala",
  windowZone: "microgrid",
  status: "completed",
  failureCode: null,
  result,
  resultSize: 16_000,
  createdAt: "2026-11-21T08:30:00Z",
  endedAt: "2026-11-21T08:30:09Z",
});

