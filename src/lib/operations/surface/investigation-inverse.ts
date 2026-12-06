/**
 * investigation-inverse.ts — the stored snapshot rebuilt from the rows of one
 * record of the `operations.investigation@1` ext (#133 A3-6a; ADR-009
 * decision 3: the harness's calculation runs over rows that came back through
 * the read interface, with no second read path).
 *
 * The exact inverse of `storedRecord` / `snapshotRows` (./investigation-rows.ts):
 * given a stored record of the ext it returns the `site-day-evidence/1`
 * snapshot those rows were built from, parsed through `siteDayEvidenceSchema`,
 * or a closed reason it cannot. It is derived from the forward code's rules
 * and from the ext's header (./investigation-ext.ts), not from a guess:
 *  - a row keeps its item's own key names, so a fixed item is rebuilt from the
 *    row whose `ptr` names it, and the item's `c`, `k` and a dark item's
 *    `cause` are what the row kind and `ptr` imply;
 *  - a field a stored item leaves out is null in its row, and is left out
 *    again here: a source's `device`, `edge` and `component` when it is not
 *    readable, a timestamps item's `dropped` or `reason`, a read's `code`, a
 *    `decidedBy` entry's `v` for a gap after a low-battery gap. A null that the
 *    snapshot cannot hold in that place (a `v` on a cut or low-battery gap, a
 *    mix of a source's two forms) is a row that cannot be mapped, never a
 *    value to make up;
 *  - a meter is one row, joined on its device id: a `component` is a readings
 *    entry (`start` and `end` with it), an `outcome` is an outcomes entry, and
 *    a row with neither is refused, since the forward code writes none;
 *  - the window's `t0` and `bins` are null on a refused read, and its
 *    `caveat` is what `zoneFallback` says.
 *
 * It refuses, with a closed reason and never a throw, whatever it cannot
 * rebuild exactly: a record the page did not serve (`record_unreadable`), a
 * record cut for size (`record_cut_for_size`: `omitted` above 0, or a row a
 * snapshot always has is missing) and any row or header that does not map
 * (`row_invalid`). It accepts a record only when the rebuilt snapshot parses
 * through the capability's schema, which holds every cross-field rule (a
 * range's `min`, a list aligned with its ranges, a pointer resolving to the
 * value it repeats, a series as long as the window), and when `storedRecord`
 * of it gives back the very record it was given, header and rows, so a record
 * that is not what the forward code writes (rows out of order, a meter's row
 * out of its place, a header that disagrees with its rows) is refused and not
 * silently reshaped. A value whose getter or Proxy trap throws while it is
 * read is `record_unreadable`, not `row_invalid`: it is not a record at all.
 *
 * What it cannot see: an optional item's row, or a meter row, removed with
 * `omitted` left at 0. A `dark_cut`, `dark_lowbat`, `dark_after_lowbat`,
 * `no_data`, `m_unreadable` or `m_id_not_storable` item is optional in the
 * snapshot and nothing in the rows says whether it existed (the summary's
 * nulls do not), and meters are the one list with no row that counts it, so
 * such a record rebuilds to a snapshot with that item absent or fewer meters,
 * and `storedRecord` of it equals the record given. The host's own cut
 * (`fitToBudget`) always says so in `omitted`, and a record altered after it
 * left the host is not what this function defends against. If a row ever
 * counts the optional items or the meters (a new ext version), derive the
 * check here and drop this paragraph.
 *
 * Pure: no server-only import, no clock, no I/O.
 *
 * If a snapshot key, a `k`, a cause or a row kind changes
 * (`site-day-evidence/2`, `operations.investigation@2`), this changes with
 * it: `INVERSE_ITEM_KEYS` is compared with `SITE_DAY_ITEM_KEYS` and the
 * rebuilt row kinds with the ext's by __tests__/investigation-inverse.test.ts,
 * which fails first.
 */
import {
  siteDayEvidenceSchema,
  type DarkAfterLowbatItem,
  type DarkCutItem,
  type DarkLowbatItem,
  type NoDataItem,
  type SiteDayEvidence,
  type SiteDayEvidenceRead,
  type SiteDayEvidenceRefused,
  type SourceKey,
} from "@/lib/metering/site-day-evidence";
import { storedRecordSchema, type EvidenceRow, type StoredRecordExt } from "./investigation-ext";
import { storedRecord } from "./investigation-rows";

/** Why a record cannot be rebuilt, closed. */
export const INVERSE_REFUSALS = ["record_cut_for_size", "record_unreadable", "row_invalid"] as const;
export type InverseRefusal = (typeof INVERSE_REFUSALS)[number];

export type SnapshotFromRows = { ok: true; snapshot: SiteDayEvidence } | { ok: false; reason: InverseRefusal };

/**
 * The snapshot item keys this module rebuilds (`meter_readings` and
 * `meter_outcomes` from the meter rows, `read` from a refused read's row). A
 * snapshot key it does not name is a change to make here.
 */
export const INVERSE_ITEM_KEYS = [
  "src_battery",
  "src_grid",
  "src_load",
  "src_pv",
  "carry_in",
  "series",
  "timestamps",
  "dark_cut",
  "dark_lowbat",
  "dark_after_lowbat",
  "no_data",
  "meter_window",
  "meter_readings",
  "meter_outcomes",
  "m_unreadable",
  "m_id_not_storable",
  "summary",
  "read",
] as const;

/** Raised inside the rebuild for a row that cannot be mapped; never leaves this module. */
class Unmappable extends Error {}
/** Raised inside the rebuild for a row a snapshot always has that is missing. */
class Missing extends Error {}

const invalid = (): never => {
  throw new Unmappable();
};

const SOURCE_KEYS = ["src_battery", "src_grid", "src_load", "src_pv"] as const satisfies readonly SourceKey[];
const SERIES_NAMES = ["soc", "batW", "gridW", "gridV", "loadW", "pvW"] as const;
const DARK_KEYS = ["dark_cut", "dark_lowbat", "dark_after_lowbat"] as const;
const DARK_CAUSE = {
  dark_cut: "known_cut",
  dark_lowbat: "low_battery",
  dark_after_lowbat: "after_low_battery",
} as const;

type Row<K extends EvidenceRow["row"]> = Extract<EvidenceRow, { row: K }>;

const copyPair = (pair: readonly [number, number] | null): [number, number] | null => (pair ? [pair[0], pair[1]] : null);

/** The rows by their `ptr`, the meter rows apart; a `ptr` twice, a device twice or a row of no place is unmappable. */
function indexRows(rows: readonly EvidenceRow[]) {
  const byPtr = new Map<string, EvidenceRow>();
  const meters = new Map<string, Row<"meter">>();
  for (const row of rows) {
    if (row.row === "meter") {
      if (meters.has(row.device)) invalid();
      meters.set(row.device, row);
    } else {
      if (byPtr.has(row.ptr)) invalid();
      byPtr.set(row.ptr, row);
    }
  }
  return { byPtr, meters };
}

/** The row at `ptr` of the one kind a place may hold; missing is a cut, another kind is unmappable. */
function need<K extends EvidenceRow["row"]>(byPtr: Map<string, EvidenceRow>, ptr: string, kind: K): Row<K> {
  const row = byPtr.get(ptr);
  if (!row) throw new Missing();
  if (row.row !== kind) invalid();
  return row as Row<K>;
}

function sourceItem(row: Row<"source">) {
  const type = row.type;
  const hasIds = row.device !== null || row.edge !== null || row.component !== null;
  if (row.reason === null) {
    // A readable source holds all three ids; a part of them is a row that is neither form.
    if (row.device === null || row.edge === null || row.component === null) return invalid();
    return { c: "fact", k: "source", type, device: row.device, edge: row.edge, component: row.component } as const;
  }
  if (hasIds) return invalid();
  return { c: "unavailable", k: "source", type, reason: row.reason } as const;
}

/** A range item: calculated from its row, or unavailable from the gap row naming the sources it needed. */
function rangeItem(
  byPtr: Map<string, EvidenceRow>,
  key: (typeof DARK_KEYS)[number] | "no_data"
): DarkCutItem | DarkLowbatItem | DarkAfterLowbatItem | NoDataItem | undefined {
  const ptr = `/items/${key}`;
  const row = byPtr.get(ptr);
  if (!row) return undefined;
  const kc = key === "no_data" ? ({ k: "no_data" } as const) : ({ k: "dark", cause: DARK_CAUSE[key] } as const);
  if (row.row === "gap_unavailable") {
    return { c: "unavailable", ...kc, reason: "input_unavailable", in: [...row.in] } as never;
  }
  const ranges = (r: readonly (readonly [number, number])[]) => r.map(([start, end]): [number, number] => [start, end]);
  if (key === "no_data") {
    if (row.row !== "no_data") return invalid();
    return {
      c: "calculated",
      k: "no_data",
      ranges: ranges(row.ranges),
      min: row.min,
      ruledOut: row.ruledOut.map((o) => ({
        grid: o.grid ? { ptr: o.grid.ptr, v: o.grid.v } : null,
        soc: o.soc ? { ptr: o.soc.ptr, v: o.soc.v } : null,
      })),
    };
  }
  if (row.row !== "dark") return invalid();
  const base = { c: "calculated", k: "dark", ranges: ranges(row.ranges), min: row.min } as const;
  if (key === "dark_after_lowbat") {
    // The snapshot's entry is a pointer to a range and holds no value; a row that has one is not this item's.
    return {
      ...base,
      cause: "after_low_battery",
      decidedBy: row.decidedBy.map((d) => (d.v === null ? { ptr: d.ptr } : invalid())),
    };
  }
  // A deciding reading's `v` is always a number in a cut or low-battery gap.
  return {
    ...base,
    cause: DARK_CAUSE[key],
    decidedBy: row.decidedBy.map((d) => (d.v === null ? invalid() : { ptr: d.ptr, v: d.v })),
  } as DarkCutItem | DarkLowbatItem;
}

function rebuild(record: StoredRecordExt): SiteDayEvidence {
  const { byPtr, meters } = indexRows(record.rows);
  // The header says which kind of read it is; a `read` row in a record that says it read is not a refusal's.
  const refused = record.outcome === "refused";
  if (!refused && byPtr.has("/items/read")) invalid();
  const w = record.window;
  if (w.zoneFallback !== (w.zone === "fallback")) invalid();
  const caveat = w.zoneFallback ? { caveat: ["zone_fallback"] as ["zone_fallback"] } : {};
  const envelope = {
    schema: "site-day-evidence/1" as const,
    units: { soc: "%", w: "W", v: "V", meter: "Wh", energy: "kWh", pct: "%", pos: "bin", range: "min" } as const,
    params: {
      gridMinV: record.params.gridMinV,
      lowBatPct: record.params.lowBatPct,
      meterTolMin: record.params.meterTolMin,
      eveningStartH: record.params.eveningStartH,
      lagMin: record.params.lagMin,
    },
  };

  if (refused) {
    // A refused read's rows are the sources it knew and the read row, and nothing else.
    if (meters.size > 0 || record.rows.some((r) => r.row !== "source" && r.row !== "read")) invalid();
    if (w.t0 !== null || w.bins !== null) invalid();
    const read = need(byPtr, "/items/read", "read");
    const items: Record<string, unknown> = {};
    for (const key of SOURCE_KEYS) {
      const row = byPtr.get(`/items/${key}`);
      if (row) items[key] = sourceItem(row.row === "source" ? row : invalid());
    }
    items.read = {
      c: "unavailable",
      k: "read",
      reason: read.reason,
      from: read.code === null ? { status: read.status } : { status: read.status, code: read.code },
    };
    return {
      ...envelope,
      window: { date: w.date, tz: w.tz, zone: w.zone, res: 5, ...caveat },
      by: { calc: record.by.calc, provider: record.by.provider },
      items,
    } as SiteDayEvidenceRefused;
  }

  if (w.t0 === null || w.bins === null) invalid();
  const items: Record<string, unknown> = {};
  for (const key of SOURCE_KEYS) items[key] = sourceItem(need(byPtr, `/items/${key}`, "source"));
  const carry = need(byPtr, "/items/carry_in", "carry_in");
  items.carry_in = { c: "fact", k: "carry_in", gridV: copyPair(carry.gridV), soc: copyPair(carry.soc) };
  const series: Record<string, unknown> = { c: "fact", k: "series" };
  for (const name of SERIES_NAMES) {
    const { values } = need(byPtr, `/items/series/${name}`, "series");
    series[name] = values === null ? null : [...values];
  }
  items.series = series;
  const ts = need(byPtr, "/items/timestamps", "timestamps");
  if (ts.dropped !== null && ts.reason === null) items.timestamps = { c: "fact", k: "timestamps", dropped: ts.dropped };
  else if (ts.dropped === null && ts.reason !== null) items.timestamps = { c: "unavailable", k: "timestamps", reason: ts.reason };
  else invalid();
  for (const key of [...DARK_KEYS, "no_data"] as const) {
    const item = rangeItem(byPtr, key);
    if (item) items[key] = item;
  }
  const mw = need(byPtr, "/items/meter_window", "meter_window");
  items.meter_window = { c: "calculated", k: "meter_window", start: copyPair(mw.start), end: copyPair(mw.end) };

  const readings: Record<string, unknown> = { c: "fact", k: "meter_readings" };
  const outcomes: Record<string, unknown> = { c: "calculated", k: "meter_outcomes" };
  for (const [device, meter] of meters) {
    if (meter.component === null) {
      // No readings entry: nothing to hold start and end, and with no outcome either the device is in no item.
      if (meter.start !== null || meter.end !== null || meter.outcome === null) invalid();
    } else {
      readings[device] = { component: meter.component, start: copyPair(meter.start), end: copyPair(meter.end) };
    }
    if (meter.outcome !== null) outcomes[device] = meter.outcome;
  }
  items.meter_readings = readings;
  items.meter_outcomes = outcomes;

  for (const key of ["m_unreadable", "m_id_not_storable"] as const) {
    const row = byPtr.get(`/items/${key}`);
    if (!row) continue;
    if (row.row !== "meters_unavailable") invalid();
    const { reason, devices } = row as Row<"meters_unavailable">;
    items[key] = { c: "unavailable", k: "meters", reason, devices: [...devices] };
  }
  const s = need(byPtr, "/items/summary", "summary");
  items.summary = {
    c: "calculated",
    k: "summary",
    darkMin: s.darkMin,
    darkInferredMin: s.darkInferredMin,
    noDataMin: s.noDataMin,
    knownMin: s.knownMin,
    lightsOnPct: s.lightsOnPct,
    cutMin: s.cutMin,
    tenantMetersEveningKwh: s.tenantMetersEveningKwh,
    metersLeftOut: s.metersLeftOut,
  };

  return {
    ...envelope,
    window: { date: w.date, tz: w.tz, zone: w.zone, t0: w.t0, res: 5, bins: w.bins, ...caveat },
    by: { calc: record.by.calc, provider: record.by.provider },
    items,
  } as SiteDayEvidenceRead;
}

/** Structural equality of two JSON values (rows are plain data). */
function same(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (Array.isArray(a)) return Array.isArray(b) && a.length === b.length && a.every((x, i) => same(x, b[i]));
  if (a === null || b === null || typeof a !== "object" || typeof b !== "object" || Array.isArray(b)) return false;
  const ka = Object.keys(a);
  const kb = Object.keys(b);
  return ka.length === kb.length && ka.every((k) => Object.hasOwn(b, k) && same((a as never)[k], (b as never)[k]));
}

/**
 * The snapshot a stored record's rows were built from, or why there is none.
 * Takes anything (a record is what a model's read returned, so its shape is
 * checked here and not assumed) and never throws.
 */
export function snapshotFromRows(record: unknown): SnapshotFromRows {
  // Reading the value is apart from rebuilding it: a getter or a Proxy trap that throws while the state or the
  // record is read means a value that cannot be read, which is not a record the page served
  // (`record_unreadable`); `row_invalid` is kept for a record that reads but does not map. The parse returns
  // plain data, so nothing after it runs a getter of the caller's.
  let stored: StoredRecordExt;
  try {
    const state = record !== null && typeof record === "object" ? (record as { state?: unknown }).state : undefined;
    if (state !== "stored") return { ok: false, reason: "record_unreadable" };
    const parsed = storedRecordSchema.safeParse(record);
    if (!parsed.success) return { ok: false, reason: "row_invalid" };
    stored = parsed.data;
  } catch {
    return { ok: false, reason: "record_unreadable" };
  }
  try {
    if (stored.omitted > 0) return { ok: false, reason: "record_cut_for_size" };
    const snapshot = siteDayEvidenceSchema.safeParse(rebuild(stored));
    if (!snapshot.success) return { ok: false, reason: "row_invalid" };
    const rebuilt = snapshot.data as SiteDayEvidence;
    // The forward code's own record for it must be the record given, header and rows: nothing was dropped,
    // added or reshaped, and the outcome, window, provider and parameters say what the rows say.
    if (!same(storedRecord(stored.evidence, stored.outcome, rebuilt), stored)) return { ok: false, reason: "row_invalid" };
    return { ok: true, snapshot: rebuilt };
  } catch (error) {
    if (error instanceof Missing) return { ok: false, reason: "record_cut_for_size" };
    return { ok: false, reason: "row_invalid" };
  }
}
