/**
 * The investigation view's worst-case answer (#133 A3-4): the largest
 * snapshot a record may hold (128 KiB stored, evidence § 8) and the largest
 * set of records, run through the view's model, its strict parse and the
 * envelope an assistant is given, against the host's answer cap
 * (ASSISTANT_READ_MAX_CHARS, src/lib/gui/host/server/assistant-read.ts: an
 * answer over it is refused whole, so a view that can exceed it is unusable
 * for exactly the sites that matter).
 *
 * It decides the ext's row shape (./investigation-model.ts' header gives the
 * reasons) and keeps deciding it: it fails first if a snapshot can grow, the
 * cap or the envelope changes, or the rows' budget (EXT_ROWS_BUDGET_CHARS)
 * stops leaving room for the rest of the answer.
 *
 * Measured when this was written (539 meters, the most the 128 KiB bound
 * holds with this shape): 130,969 bytes stored, 132,247 characters of ext,
 * 145,296 characters of answer with the largest result, against 200,000; the
 * 500-meter site is 124,643, 124,776 and 136,742. Everything but the ext is
 * about 13,000 characters.
 *
 * What it builds: a snapshot of the schema's closed shape at its limits, not
 * a site's data: every series full to 300 bins (a 25-hour day) with 17-digit
 * numbers, a hundred separate gaps each with its deciding readings, and tenant
 * meters added until the stored text is as large as the database holds. One
 * successful read and two refusals are all an operation can store (evidence
 * E4); three of the largest is built too, which no operation can reach, to
 * show a cut is marked and the answer still fits.
 */
import { describe, expect, it } from "vitest";
import { createFmt } from "@/lib/gui/fmt";
import { ASSISTANT_READ_MAX_CHARS } from "@/lib/gui/host/server/assistant-read";
import { strictParseModel } from "@/lib/gui/host/server/parse";
import { siteDayEvidenceSchema, type SiteDayEvidence, type SiteDayEvidenceRead } from "@/lib/metering/site-day-evidence";
import { RESULT_MAX_CITATIONS, siteDayResultSchema, type SiteDayResult } from "../../site-day-result";
import type { Investigation, InvestigationEvidence } from "../../types";
import { OPERATIONS_SURFACE } from "../../surface";
import { exampleReadSnapshot, exampleRefusedSnapshot } from "../evidence-examples";
import { hostFields, IDS } from "../examples";
import { InvestigationExt, MAX_GAPS, MAX_INPUTS } from "../investigation-ext";
import { buildInvestigationModel, evidenceShown } from "../investigation-model";
import { EXT_ROWS_BUDGET_CHARS } from "../investigation-rows";

const fmt = createFmt({ locale: "en-GB" });
const VIEW = OPERATIONS_SURFACE.views!.find((v) => v.id === "operations.investigation")!;
/** What `fn_operation_capture` holds a stored snapshot to: its `jsonb::text` (evidence § 8). */
const STORED_MAX_BYTES = 128 * 1024;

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
function storedText(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(storedText).join(", ")}]`;
  if (value !== null && typeof value === "object") {
    return `{${Object.entries(value).map(([k, v]) => `${JSON.stringify(k)}: ${storedText(v)}`).join(", ")}}`;
  }
  return JSON.stringify(value);
}
const storedBytes = (value: unknown) => new TextEncoder().encode(storedText(value)).length;

const deviceId = (n: number) => `00000000-0000-4000-8000-${n.toString(16).padStart(12, "0")}`;
const BINS = 300;
const GAPS = 100;

/** The largest shape the schema holds, with `meters` tenant meters (each with an outcome when `n % 2 === 0`). */
function snapshotWith(meters: number): SiteDayEvidenceRead {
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
function largestSnapshot(): { snapshot: SiteDayEvidenceRead; meters: number } {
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
function densest(fill: (n: number) => SiteDayEvidenceRead): { snapshot: SiteDayEvidenceRead; n: number } {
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

const OP = IDS.op(1);
const MICROGRID = "00000000-0000-4000-8000-0000000000a1";
const evidenceId = (n: number) => IDS.ev(n);

const stored = (n: number, snapshot: SiteDayEvidence): InvestigationEvidence => ({
  id: evidenceId(n),
  attemptKey: "00000000-0000-4000-8000-0000000000aa",
  schemaName: "site-day-evidence/1",
  outcome: "read" in snapshot.items ? "refused" : "read",
  size: storedBytes(snapshot),
  capturedAt: "2026-11-21T08:30:04Z",
  snapshot,
});

/** A result holding as many citations as one may (120), most of them to meters, in the longest form. */
function largestResult(evidence: string): SiteDayResult {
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

const citationsIn = (r: SiteDayResult) =>
  r.findings.reduce((n, f) => n + f.cites.length, 0) +
  r.hypotheses.reduce((n, h) => n + h.supports.length + h.against.length, 0) +
  r.unavailable.reduce((n, u) => n + u.cites.length, 0);

const investigation = (result: SiteDayResult): Investigation => ({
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

/** The view's whole answer for `records`: the model, as the host fills it, in the assistant's envelope. */
function answer(records: InvestigationEvidence[], result: SiteDayResult) {
  const built = buildInvestigationModel({ investigation: investigation(result), evidence: records.map(evidenceShown), fmt });
  const parsed = strictParseModel(VIEW, built);
  expect(parsed.ok, JSON.stringify(parsed)).toBe(true);
  const model = { ...built, ...hostFields(VIEW.id, "record", built, false), actions: [] };
  // The envelope readForAssistant builds (AssistantView, assistant-read.ts), with nothing attached or withheld.
  const envelope = { type: "assistant-view", view: VIEW.id, org: model.org, cost: "db", ext: built.ext?.schema ?? null, model, attached: [], withheld: [] };
  return { built, chars: JSON.stringify(envelope).length, extChars: JSON.stringify(built.ext).length };
}

describe("the investigation view's worst case", () => {
  const { snapshot: largest, meters } = largestSnapshot();

  it("builds a snapshot that is valid, at the database's bound, and as large as the schema lets it be", () => {
    expect(siteDayEvidenceSchema.safeParse(largest).success).toBe(true);
    const bytes = storedBytes(largest);
    expect(bytes).toBeLessThanOrEqual(STORED_MAX_BYTES);
    // One more meter would not store.
    expect(storedBytes(snapshotWith(meters + 1))).toBeGreaterThan(STORED_MAX_BYTES);
    expect(meters).toBeGreaterThan(300);
    expect(Object.keys(largest.items.series).length).toBe(8);
  });

  it("serves the largest read, with the most citations and two refusals, whole and under the answer cap", () => {
    const records = [
      stored(1, exampleRefusedSnapshot("provider_unavailable")),
      stored(2, exampleRefusedSnapshot("metering_disabled")),
      stored(3, largest),
    ];
    const result = largestResult(evidenceId(3));
    expect(siteDayResultSchema.safeParse(result).success).toBe(true);
    expect(citationsIn(result)).toBe(RESULT_MAX_CITATIONS);
    const { built, chars, extChars } = answer(records, result);
    const data = InvestigationExt.parse(built.ext?.data);
    // Nothing was cut: every record shows every row.
    expect(data.records.map((r) => (r.state === "stored" ? r.omitted : -1))).toEqual([0, 0, 0]);
    expect(extChars).toBeLessThanOrEqual(EXT_ROWS_BUDGET_CHARS);
    // The rows are the snapshot's items again, and about its size: measured 132,247 characters for 130,969 stored bytes.
    expect(extChars).toBeLessThan(storedBytes(largest) * 1.1);
    expect(chars).toBeLessThan(ASSISTANT_READ_MAX_CHARS);
    // The rest of the answer, with the largest result, leaves the rows their budget.
    expect(chars - extChars).toBeLessThan(ASSISTANT_READ_MAX_CHARS - EXT_ROWS_BUDGET_CHARS);
  });

  it("serves a 500-meter site", () => {
    const snapshot = snapshotWith(500);
    expect(storedBytes(snapshot)).toBeGreaterThan(80_000);
    const { built, chars, extChars } = answer([stored(1, snapshot)], largestResult(evidenceId(1)));
    const data = InvestigationExt.parse(built.ext?.data);
    expect(data.records[0]).toMatchObject({ state: "stored", omitted: 0 });
    expect(extChars).toBeLessThan(storedBytes(snapshot) * 1.1);
    expect(chars).toBeLessThan(ASSISTANT_READ_MAX_CHARS);
  });

  it("cuts from the end and says so when records together are more than an operation can store", () => {
    // Three of the largest reads: no operation stores them (one read, then no more), so this is the guard, not a case.
    const records = [stored(1, largest), stored(2, largest), stored(3, largest)];
    const { built, chars } = answer(records, largestResult(evidenceId(3)));
    const data = InvestigationExt.parse(built.ext?.data);
    const omitted = data.records.map((r) => (r.state === "stored" ? r.omitted : 0));
    expect(omitted[0]).toBe(0);
    expect(omitted.some((n) => n > 0)).toBe(true);
    // A cut is from the end, and the meters are the end: no fixed item follows a meter in any record,
    // so a record that loses anything loses its meters before it loses a fixed item.
    for (const record of data.records) {
      if (record.state !== "stored") continue;
      const firstMeter = record.rows.findIndex((row) => row.row === "meter");
      if (firstMeter >= 0) expect(record.rows.slice(firstMeter).every((row) => row.row === "meter")).toBe(true);
    }
    expect(chars).toBeLessThan(ASSISTANT_READ_MAX_CHARS);
  });

  it("serves the snapshot with the most gaps the database can store, whole, within the ext's caps", () => {
    // The shortest entries a range item has: a range of one minute and a ruled-out pair of nothing. The schema caps neither the list nor the readings.
    const withGaps = (n: number): SiteDayEvidenceRead => {
      const base = exampleReadSnapshot();
      return {
        ...base,
        items: {
          ...base.items,
          no_data: {
            c: "calculated",
            k: "no_data",
            ranges: Array.from({ length: n }, () => [0, 1] as [number, number]),
            min: n,
            ruledOut: Array.from({ length: n }, () => ({ grid: null, soc: null })),
          },
        },
      };
    };
    const { snapshot, n } = densest(withGaps);
    expect(siteDayEvidenceSchema.safeParse(snapshot).success).toBe(true);
    expect(storedBytes(withGaps(n + 1))).toBeGreaterThan(STORED_MAX_BYTES);
    // More than the size test's other worst case holds, and under the ext's cap, which is derived from this.
    expect(n).toBeGreaterThan(3_000);
    expect(n).toBeLessThanOrEqual(MAX_GAPS);
    const { built, chars } = answer([stored(1, snapshot)], largestResult(evidenceId(1)));
    const data = InvestigationExt.parse(built.ext?.data);
    expect(data.records[0]).toMatchObject({ state: "stored", omitted: 0 });
    expect(chars).toBeLessThan(ASSISTANT_READ_MAX_CHARS);
  });

  it("serves the snapshot with the most sources listed in an unavailable item the database can store", () => {
    const withInputs = (n: number): SiteDayEvidenceRead => {
      const base = exampleReadSnapshot();
      return {
        ...base,
        items: { ...base.items, dark_cut: { c: "unavailable", k: "dark", cause: "known_cut", reason: "input_unavailable", in: Array(n).fill("src_pv") } },
      } as SiteDayEvidenceRead;
    };
    const { snapshot, n } = densest(withInputs);
    expect(siteDayEvidenceSchema.safeParse(snapshot).success).toBe(true);
    expect(n).toBeLessThanOrEqual(MAX_INPUTS);
    // The page's strict parse passes. The row is larger than the rows' budget, so the record is cut at it and says so.
    const { built, chars } = answer([stored(1, snapshot)], largestResult(evidenceId(1)));
    const data = InvestigationExt.parse(built.ext?.data);
    expect(data.records[0]).toMatchObject({ state: "stored" });
    expect(chars).toBeLessThan(ASSISTANT_READ_MAX_CHARS);
  });
});
