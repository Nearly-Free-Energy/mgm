/**
 * investigation-rows.ts — a stored snapshot as the rows of the
 * `operations.investigation@1` ext (./investigation-ext.ts; #133 A3-4).
 *
 * Pure: no server-only import, no clock, no I/O. A snapshot reaches it only
 * through `readableSnapshot`, which parses it with `siteDayEvidenceSchema`
 * (evidence E7: a stored snapshot is `site-day-evidence/1` only once it has
 * been), so a row is built from the parsed value and never from a raw
 * column. What a row takes of a snapshot is its figures, ids and closed
 * codes, with the item's own key names; the snapshot holds nothing else
 * (evidence E7: no message text), and `window`, `by` and `params` are copied
 * field by field, so a field a later schema version adds is not carried by
 * accident.
 *
 * Row order is the snapshot's item order, except that the one part that
 * grows with a site, its tenant meters, comes last, so that cutting a record
 * for size (fitToBudget) cuts from the end and loses meters before anything
 * else. A snapshot's meters are one row each, joined on the device id.
 */
import {
  SITE_DAY_UNITS,
  meterEntries,
  siteDayEvidenceSchema,
  type DarkAfterLowbatItem,
  type DarkCutItem,
  type DarkLowbatItem,
  type MeterOutcome,
  type MeterReading,
  type NoDataItem,
  type SiteDayEvidence,
  type SiteDayEvidenceRead,
  type SiteDayEvidenceRefused,
  type SourceItem,
  type SourceKey,
} from "@/lib/metering/site-day-evidence";
import {
  INVESTIGATION_EXT_SCHEMA,
  storedRecordSchema,
  type EvidenceRow,
  type InvestigationExtData,
  type RecordExt,
  type StoredRecordExt,
} from "./investigation-ext";

export { INVESTIGATION_EXT_SCHEMA };

/**
 * The most characters of JSON the rows of all one investigation's records
 * may take. The host refuses an answer to an assistant over 200,000
 * characters of JSON whole (ASSISTANT_READ_MAX_CHARS in
 * src/lib/gui/host/server/assistant-read.ts), and the rest of the answer, the
 * page's sections with a result of the most citations a result holds, the
 * records' headers and the host's own fields, took about 13,000 at the most
 * the measurement test builds (__tests__/investigation-size.test.ts), so the
 * rows get 150,000, which is the largest snapshot stored (about 132,000) with
 * room over. If either figure moves, that test fails first.
 */
export const EXT_ROWS_BUDGET_CHARS = 150_000;

/** The snapshot, parsed through its schema, or null when it does not parse: never the raw value. */
export function readableSnapshot(content: unknown): SiteDayEvidence | null {
  if (content === null || content === undefined) return null;
  const parsed = siteDayEvidenceSchema.safeParse(content);
  // The inferred type is wider than the declared one (its literals are numbers); the declared one is what the builder produces.
  return parsed.success ? (parsed.data as SiteDayEvidence) : null;
}

const byId = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const copy = (pair: readonly [number, number] | null): [number, number] | null => (pair ? [pair[0], pair[1]] : null);

const sourceRow = (ptr: `/items/${SourceKey}`, item: SourceItem): EvidenceRow =>
  item.c === "fact"
    ? {
        row: "source",
        ptr,
        type: item.type,
        device: item.device,
        edge: item.edge,
        component: item.component,
        reason: null,
      }
    : { row: "source", ptr, type: item.type, device: null, edge: null, component: null, reason: item.reason };

const SOURCE_KEYS = ["src_battery", "src_grid", "src_load", "src_pv"] as const;
const SERIES_NAMES = ["soc", "batW", "gridW", "gridV", "loadW", "pvW"] as const;

type DarkItem = DarkCutItem | DarkLowbatItem | DarkAfterLowbatItem;

function darkRow(key: "dark_cut" | "dark_lowbat" | "dark_after_lowbat", item: DarkItem): EvidenceRow {
  const ptr = `/items/${key}` as const;
  if (item.c === "unavailable") return { row: "gap_unavailable", ptr, reason: "input_unavailable", in: [...item.in] };
  return {
    row: "dark",
    ptr,
    min: item.min,
    ranges: item.ranges.map(([start, end]) => [start, end]),
    // An after-low-battery gap's pointer is to the range it follows and has no value.
    decidedBy: item.decidedBy.map((d) => ({ ptr: d.ptr, v: "v" in d ? d.v : null })),
  };
}

function noDataRow(item: NoDataItem): EvidenceRow {
  const ptr = "/items/no_data" as const;
  if (item.c === "unavailable") return { row: "gap_unavailable", ptr, reason: "input_unavailable", in: [...item.in] };
  const reading = (r: { ptr: string; v: number } | null) => (r ? { ptr: r.ptr, v: r.v } : null);
  return {
    row: "no_data",
    ptr,
    min: item.min,
    ranges: item.ranges.map(([start, end]) => [start, end]),
    ruledOut: item.ruledOut.map((o) => ({ grid: reading(o.grid), soc: reading(o.soc) })),
  };
}

/** The rows of one parsed snapshot, in the order the file's header gives. */
export function snapshotRows(snapshot: SiteDayEvidence): EvidenceRow[] {
  const rows: EvidenceRow[] = [];
  const items = snapshot.items;
  for (const key of SOURCE_KEYS) {
    const item = items[key];
    if (item) rows.push(sourceRow(`/items/${key}`, item));
  }
  if ("read" in items) {
    const { read } = items as SiteDayEvidenceRefused["items"];
    rows.push({
      row: "read",
      ptr: "/items/read",
      reason: read.reason,
      status: read.from.status,
      code: read.from.code ?? null,
    });
    return rows;
  }

  const full = items as SiteDayEvidenceRead["items"];
  rows.push({ row: "carry_in", ptr: "/items/carry_in", gridV: copy(full.carry_in.gridV), soc: copy(full.carry_in.soc) });
  for (const name of SERIES_NAMES) {
    const values = full.series[name];
    rows.push({ row: "series", ptr: `/items/series/${name}`, values: values === null ? null : [...values] });
  }
  rows.push(
    full.timestamps.c === "fact"
      ? { row: "timestamps", ptr: "/items/timestamps", dropped: full.timestamps.dropped, reason: null }
      : { row: "timestamps", ptr: "/items/timestamps", dropped: null, reason: full.timestamps.reason }
  );
  for (const key of ["dark_cut", "dark_lowbat", "dark_after_lowbat"] as const) {
    const item = full[key];
    if (item) rows.push(darkRow(key, item));
  }
  if (full.no_data) rows.push(noDataRow(full.no_data));
  rows.push({
    row: "meter_window",
    ptr: "/items/meter_window",
    start: copy(full.meter_window.start),
    end: copy(full.meter_window.end),
  });
  for (const key of ["m_unreadable", "m_id_not_storable"] as const) {
    const item = full[key];
    if (item) rows.push({ row: "meters_unavailable", ptr: `/items/${key}`, reason: item.reason, devices: [...item.devices] });
  }
  const s = full.summary;
  rows.push({
    row: "summary",
    ptr: "/items/summary",
    darkMin: s.darkMin,
    darkInferredMin: s.darkInferredMin,
    noDataMin: s.noDataMin,
    knownMin: s.knownMin,
    lightsOnPct: s.lightsOnPct,
    cutMin: s.cutMin,
    tenantMetersEveningKwh: s.tenantMetersEveningKwh,
    metersLeftOut: s.metersLeftOut,
  });

  // Meters last: a device with readings, an outcome or both.
  const readings = new Map(meterEntries<MeterReading>(full.meter_readings));
  const outcomes = new Map(meterEntries<MeterOutcome>(full.meter_outcomes));
  const devices = [...new Set([...readings.keys(), ...outcomes.keys()])].sort(byId);
  for (const device of devices) {
    const reading = readings.get(device);
    rows.push({
      row: "meter",
      device,
      component: reading?.component ?? null,
      start: copy(reading?.start ?? null),
      end: copy(reading?.end ?? null),
      outcome: outcomes.get(device) ?? null,
    });
  }
  return rows;
}

/** A stored record's ext entry: its header and every row. `snapshot` is already parsed. */
export function storedRecord(evidence: string, outcome: "read" | "refused", snapshot: SiteDayEvidence): StoredRecordExt {
  const { window: w } = snapshot;
  const read = "t0" in w ? w : null;
  return {
    state: "stored",
    evidence,
    outcome,
    window: {
      date: w.date,
      tz: w.tz,
      zone: w.zone,
      t0: read ? read.t0 : null,
      res: 5,
      bins: read ? read.bins : null,
      zoneFallback: w.zone === "fallback",
    },
    by: { calc: snapshot.by.calc, provider: snapshot.by.provider },
    params: {
      gridMinV: snapshot.params.gridMinV,
      lowBatPct: snapshot.params.lowBatPct,
      meterTolMin: snapshot.params.meterTolMin,
      eveningStartH: snapshot.params.eveningStartH,
      lagMin: snapshot.params.lagMin,
    },
    omitted: 0,
    rows: snapshotRows(snapshot),
  };
}

/**
 * A stored record's ext entry, or `unreadable` when what was built does not
 * pass the ext's own schema. The ext's arrays are capped by the database's
 * size bound (MAX_GAPS), which a snapshot that parses cannot pass, so this
 * refuses nothing a database stored today; it is here so that a page's
 * rendering never depends on that: a snapshot the caps do not allow costs
 * its own record's content and nothing else, and the host's strict parse of
 * the whole model still passes. If the caps and the bound ever disagree, the
 * size test (__tests__/investigation-size.test.ts) fails first.
 */
export function recordExt(evidence: string, outcome: "read" | "refused", snapshot: SiteDayEvidence): RecordExt {
  const built = storedRecord(evidence, outcome, snapshot);
  return storedRecordSchema.safeParse(built).success ? built : { state: "unreadable", evidence };
}

const MARKERS = new Set(["row", "ptr"]);
/** Per row kind, the fields a stored item leaves out and its row holds as null. */
const ABSENT_WHEN_NULL: Record<string, readonly string[]> = {
  source: ["device", "edge", "component", "reason"],
  timestamps: ["dropped", "reason"],
  read: ["code"],
};

const walk = (from: unknown, keys: readonly string[]): unknown =>
  keys.reduce<unknown>((at, key) => {
    if (Array.isArray(at)) return /^(0|[1-9][0-9]*)$/.test(key) ? at[Number(key)] : undefined;
    if (at !== null && typeof at === "object" && Object.hasOwn(at, key)) return (at as Record<string, unknown>)[key];
    return undefined;
  }, from);

/**
 * What the citation's pointer reads in the ext's record, by the rules in the
 * header of ./investigation-ext.ts, or undefined when the ext has nothing
 * there (the pointer names no row, or names what a row does not repeat). A
 * pointer into the snapshot that this reads to undefined while the snapshot
 * resolves it is a bug here, or a snapshot key the ext has no rule for
 * (`site-day-evidence/2`, `@2`).
 */
export function readCitation(record: RecordExt, pointer: string): unknown {
  if (record.state !== "stored") return undefined;
  const tokens = pointer.split("/").slice(1);
  if (tokens[0] !== "items" || tokens.length < 2) return undefined;
  const [, key, ...rest] = tokens;

  if (key === "meter_readings" || key === "meter_outcomes") {
    const held = (row: EvidenceRow & { row: "meter" }): unknown => {
      if (key === "meter_outcomes") return row.outcome ?? undefined;
      return row.component === null ? undefined : { component: row.component, start: row.start, end: row.end };
    };
    const meters = record.rows.filter((row): row is EvidenceRow & { row: "meter" } => row.row === "meter");
    if (rest.length === 0) {
      return Object.fromEntries(meters.flatMap((row) => (held(row) === undefined ? [] : [[row.device, held(row)]])));
    }
    const meter = meters.find((row) => row.device === rest[0]);
    return meter ? walk(held(meter), rest.slice(1)) : undefined;
  }

  if (key === "series") {
    const row = record.rows.find((r) => r.row === "series" && r.ptr === `/items/series/${rest[0]}`);
    return row && row.row === "series" ? walk(row.values, rest.slice(1)) : undefined;
  }

  const row = record.rows.find((r) => "ptr" in r && r.ptr === `/items/${key}`);
  if (!row) return undefined;
  if (rest.length === 0) return row;
  if (row.row === "read" && rest[0] === "from") {
    const from = { status: row.status, ...(row.code === null ? {} : { code: row.code }) };
    return walk(from, rest.slice(1));
  }
  if (MARKERS.has(rest[0]) || (row.row === "read" && (rest[0] === "status" || rest[0] === "code"))) return undefined;
  if (ABSENT_WHEN_NULL[row.row]?.includes(rest[0]) && (row as Record<string, unknown>)[rest[0]] === null) return undefined;
  // An after-low-battery gap's `decidedBy` entry has a pointer and no `v`; its row holds `v: null` because a
  // stored `v` is always a number (DecidingPointer, metering/site-day-evidence.ts). Read the entry as the
  // snapshot holds it, or the citation reads null where the snapshot reads nothing. If a stored `v` may be
  // null one day, this has to tell the two apart.
  if (row.row === "dark" && rest[0] === "decidedBy") {
    return walk({ decidedBy: row.decidedBy.map((d) => (d.v === null ? { ptr: d.ptr } : d)) }, rest);
  }
  return walk(row, rest);
}

/**
 * Cuts the records' rows to `budget` characters of JSON between them, in
 * order, each record from its end, and says so in `omitted`. A cut is a
 * prefix, so a row that is kept keeps its place; a record with every row has
 * `omitted` 0. A row that does not fit stops its record, and a later
 * record's rows are tried against what is left, so a small refused record
 * after a large one is still shown.
 */
export function fitToBudget(records: readonly RecordExt[], budget = EXT_ROWS_BUDGET_CHARS): RecordExt[] {
  let left = budget;
  return records.map((record) => {
    if (record.state !== "stored") return record;
    const kept: EvidenceRow[] = [];
    for (const row of record.rows) {
      const size = JSON.stringify(row).length + 1;
      if (size > left) break;
      left -= size;
      kept.push(row);
    }
    return kept.length === record.rows.length ? record : { ...record, omitted: record.rows.length - kept.length, rows: kept };
  });
}

/** The ext's data for a page's records, oldest first. */
export function investigationExt(records: readonly RecordExt[]): InvestigationExtData {
  return { units: { ...SITE_DAY_UNITS }, records: fitToBudget(records) };
}
