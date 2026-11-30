/**
 * The `operations.investigation@1` ext: what the stored records of one
 * investigation hold, as flat rows (#133 A3-4; ADR-007 decisions 6 and 9).
 *
 * The page's sections say what each record is (outcome, size, a refusal in
 * words) and name a citation as a plain pointer. This ext carries what a
 * citation points at, so that a reader that writes citations (a later model,
 * ADR-007 decision 9) can see the value behind each one: the stored
 * snapshot's items, one row each, under the record's evidence id.
 *
 * How a citation `<record's evidence id>#<pointer>` is read in the ext
 * (`readCitation`, ./investigation-rows.ts, is the one implementation; a
 * pointer the snapshot resolves is read here by these rules, and one it does
 * not resolve is not read at all):
 *  - A pointer to a fixed item (`/items/dark_cut`, `/items/read`) is the row
 *    whose `ptr` it is; a pointer inside it (`/items/no_data/ruledOut/0`,
 *    `/items/series/gridV/119`) reads the same place in that row, because a
 *    row keeps the stored item's own key names (`ranges`, `decidedBy`,
 *    `ruledOut`, `start`, `end`, `min` ...).
 *  - What a row does not repeat is implied by its kind, and a pointer to it is
 *    not read in the ext: the item's `c` and `k`, and a dark item's `cause`
 *    (the `ptr` names it: `dark_cut` is `known_cut`, `dark_lowbat` is
 *    `low_battery`, `dark_after_lowbat` is `after_low_battery`).
 *  - A refused read's `from` is flat: `/items/read/from/status` is the `read`
 *    row's `status` and `/items/read/from/code` its `code`, absent when `code`
 *    is null. A field a stored item leaves out (a source's `device`, `edge` and
 *    `component` when it is not readable, a timestamps item's `dropped` or
 *    `reason`, a read's `code`, a `decidedBy` entry's `v` for a gap after a
 *    low-battery gap) is null in its row and is not read.
 *  - A meter is one row, joined on its device id, and is cited as
 *    `/items/meter_readings/<device>` (with `/start`, `/end` or `/component`)
 *    or `/items/meter_outcomes/<device>`, which its `component`, `start`,
 *    `end` and `outcome` hold. The whole `/items/meter_readings` (what the
 *    investigator cites when a list has more meters than a citation list
 *    holds) is every meter row's readings, and the whole
 *    `/items/meter_outcomes` every meter row's outcome, each by device id.
 *
 * Why flat rows and not the snapshot's own shape: the snapshot keys its
 * meters by device id, and a key an ext may name is a closed one (a record
 * with enum keys, `strictProblems` in
 * src/lib/gui/host/server/contribution-schema.ts), so a device-keyed map
 * cannot be declared and a listed view's entry could not pin it
 * (`extKeyPaths`). A row names its device as a value instead.
 *
 * Strings are closed codes, ids (an evidence id, a device id, an OpenEMS edge
 * or component id: checked shapes, still untrusted text, ADR-007 decision 6),
 * a date, a time zone name or a pointer over those; the rest are numbers.
 * Nothing is free text. It holds no device name, tenant, EMS address or
 * user, and no staff user id: the records' capturer never leaves the
 * database. A stored snapshot reaches it only parsed through
 * `siteDayEvidenceSchema` (./investigation-rows.ts); a record that does not
 * parse is `unreadable`, an id and nothing else.
 *
 * Strict objects at every depth, every array capped by what the database's
 * size bound lets a stored snapshot hold (the caps below say how), so the
 * host's ext check passes anything the capability's schema accepts and the
 * database stores. If a snapshot ever got through that no cap here allows,
 * the record is shown as `unreadable` (`recordExt`, ./investigation-rows.ts)
 * and the page still renders. A new row or field is `@2`: these objects are strict, so a
 * reader that checks the shape would refuse a field it does not know. A
 * snapshot key that `site-day-evidence/1` does not have is
 * `site-day-evidence/2`, which this ext does not read.
 */
import { z } from "zod";
import {
  SITE_DAY_POINTER_RE,
  SITE_DAY_PROVIDERS,
  SITE_DAY_REFUSAL_CODES,
  SITE_DAY_REFUSAL_REASONS,
  SITE_DAY_UNITS,
} from "@/lib/metering/site-day-evidence";
import { OPENEMS_ID_PATTERN } from "@/lib/validation/stored-id";

/** The ext's schema name; a change to its shape is `@2`. */
export const INVESTIGATION_EXT_SCHEMA = "operations.investigation@1" as const;

/** At most three records are stored for one operation (evidence E4). */
export const MAX_EVIDENCE_RECORDS = 3;
/**
 * A day holds at most 300 bins (a 25-hour day at 5-minute bins; the database
 * holds a read's `bins` to 276 to 300, evidence E7), and a series holds one
 * value per bin, so a series has at most that many values.
 */
export const MAX_BINS = 300;
/**
 * The most ranges, deciding readings or ruled-out readings one range item
 * holds. The capability's schema caps none of them, so the bound is the
 * database's size bound (`jsonb::text` of 128 KiB, evidence § 8): the shortest entry of the longest list, `ruledOut`'s
 * `{"grid": null, "soc": null}` and its separator, is 29 bytes in stored
 * text, so a snapshot of 128 KiB holds at most 4,519 of them, and `ranges` is
 * as long as the list it is aligned with. 5,000 is over that, so the ext's
 * check never refuses a snapshot the database stored. If the bound or an
 * entry's shortest form changes, this changes with it
 * (__tests__/investigation-size.test.ts builds the densest snapshot).
 */
export const MAX_GAPS = 5_000;
/**
 * The most sources a range item's `in` lists. The schema takes a list of at
 * least one and caps none, and repeats are not refused; the shortest entry,
 * `"src_pv"` and its separator, is 10 bytes in stored text, so 128 KiB holds
 * at most 13,107. Same bound as MAX_GAPS, same reason.
 */
export const MAX_INPUTS = 13_200;
/**
 * The most rows one record's ext holds. A snapshot is at most 128 KiB, and a
 * meter's smallest entries are about 50 bytes (`meters` lists one device id
 * in 40), so no stored snapshot has more devices than this; the ext checks
 * the bound for itself and does not rely on that.
 */
export const MAX_ROWS = 5_000;

const guid = z.guid();
const openEmsId = z.string().regex(OPENEMS_ID_PATTERN);
const num = z.number();
const count = z.number().int().nonnegative();
const nullableNum = num.nullable();
const pair = z.tuple([z.number().int(), num]);
const binPair = z.tuple([count, count]);
const range = z.tuple([count, count]);
const ranges = z.array(range).max(MAX_GAPS);
const sourceKey = z.enum(["src_battery", "src_grid", "src_load", "src_pv"]);
const reading = z.strictObject({ ptr: z.string().regex(SITE_DAY_POINTER_RE), v: num });
const readingOrNone = reading.nullable();

const series = z.array(nullableNum).max(MAX_BINS).nullable();

/** A snapshot's `window`, without the fields a refused read has no value for (null). */
const window = z.strictObject({
  date: z.iso.date(),
  tz: z.string().regex(/^[A-Za-z0-9_+/-]{1,64}$/),
  zone: z.enum(["microgrid", "fallback"]),
  /** Epoch milliseconds of the local day's start; null on a refused read. */
  t0: z.number().int().nullable(),
  res: z.literal(5),
  /** The bins read; null on a refused read. */
  bins: count.max(MAX_BINS).nullable(),
  /** True when the zone is the UTC fallback, so every range shifts by the zone's offset. */
  zoneFallback: z.boolean(),
});

/** The thresholds the figures rest on (snapshot `params`). */
const params = z.strictObject({
  gridMinV: num,
  lowBatPct: num,
  meterTolMin: num,
  eveningStartH: num,
  lagMin: num,
});

const units = z.strictObject({
  soc: z.literal(SITE_DAY_UNITS.soc),
  w: z.literal(SITE_DAY_UNITS.w),
  v: z.literal(SITE_DAY_UNITS.v),
  meter: z.literal(SITE_DAY_UNITS.meter),
  energy: z.literal(SITE_DAY_UNITS.energy),
  pct: z.literal(SITE_DAY_UNITS.pct),
  pos: z.literal(SITE_DAY_UNITS.pos),
  range: z.literal(SITE_DAY_UNITS.range),
});

// ── Rows ────────────────────────────────────────────────────────────────────

/** A site source: readable (its ids), or why it is not (`reason`). */
const sourceRow = z.strictObject({
  row: z.literal("source"),
  ptr: z.enum(["/items/src_battery", "/items/src_grid", "/items/src_load", "/items/src_pv"]),
  type: z.enum(["battery", "grid_meter", "inverter", "pv_meter"]),
  device: guid.nullable(),
  edge: openEmsId.nullable(),
  component: openEmsId.nullable(),
  reason: z.enum(["source_not_readable", "id_not_storable"]).nullable(),
});

/** The previous day's last voltage and SoC as `[position, value]`, null when there was none. */
const carryInRow = z.strictObject({
  row: z.literal("carry_in"),
  ptr: z.literal("/items/carry_in"),
  gridV: pair.nullable(),
  soc: pair.nullable(),
});

/** One of the six series, one value per bin (null for an empty bin), or null whole for a source that is not read. */
const seriesRow = z.strictObject({
  row: z.literal("series"),
  ptr: z.enum([
    "/items/series/soc",
    "/items/series/batW",
    "/items/series/gridW",
    "/items/series/gridV",
    "/items/series/loadW",
    "/items/series/pvW",
  ]),
  values: series,
});

/** The count of provider timestamps dropped as unreadable, or `reason` when the provider does not report it. */
const timestampsRow = z.strictObject({
  row: z.literal("timestamps"),
  ptr: z.literal("/items/timestamps"),
  dropped: count.nullable(),
  reason: z.literal("not_reported").nullable(),
});

/**
 * A gap's dark ranges of one cause, each `[start, end)` in minutes after the
 * window's start. `decidedBy` is aligned with `ranges`: the reading that
 * decided the range and its value, or, for a gap after a low-battery gap, a
 * pointer to that range and `v` null.
 */
const darkRow = z.strictObject({
  row: z.literal("dark"),
  ptr: z.enum(["/items/dark_cut", "/items/dark_lowbat", "/items/dark_after_lowbat"]),
  min: count,
  ranges,
  decidedBy: z.array(z.strictObject({ ptr: z.string().regex(SITE_DAY_POINTER_RE), v: nullableNum })).max(MAX_GAPS),
});

/** Gaps with no reading from the grid or the battery; `ruledOut` is aligned with `ranges`. */
const noDataRow = z.strictObject({
  row: z.literal("no_data"),
  ptr: z.literal("/items/no_data"),
  min: count,
  ranges,
  ruledOut: z.array(z.strictObject({ grid: readingOrNone, soc: readingOrNone })).max(MAX_GAPS),
});

/** A range item that could not be worked out, and the sources it needed (`in`). */
const gapUnavailableRow = z.strictObject({
  row: z.literal("gap_unavailable"),
  ptr: z.enum(["/items/dark_cut", "/items/dark_lowbat", "/items/dark_after_lowbat", "/items/no_data"]),
  reason: z.literal("input_unavailable"),
  in: z.array(sourceKey).min(1).max(MAX_INPUTS),
});

/** The bins searched for a tenant meter's readings, inclusive; null when none was searched. */
const meterWindowRow = z.strictObject({
  row: z.literal("meter_window"),
  ptr: z.literal("/items/meter_window"),
  start: binPair.nullable(),
  end: binPair.nullable(),
});

/** Tenant meters the read could not use, by device id. */
const metersUnavailableRow = z.strictObject({
  row: z.literal("meters_unavailable"),
  ptr: z.enum(["/items/m_unreadable", "/items/m_id_not_storable"]),
  reason: z.enum(["tenant_meter_unreadable", "id_not_storable"]),
  devices: z.array(guid).min(1).max(4_096),
});

/** The figures a category rests on; a figure resting on an unavailable item is null. */
const summaryRow = z.strictObject({
  row: z.literal("summary"),
  ptr: z.literal("/items/summary"),
  darkMin: nullableNum,
  darkInferredMin: nullableNum,
  noDataMin: nullableNum,
  knownMin: nullableNum,
  lightsOnPct: nullableNum,
  cutMin: nullableNum,
  tenantMetersEveningKwh: nullableNum,
  metersLeftOut: count,
});

/** A refused read: its reason, the status it came with and, when it has one, its code. */
const readRow = z.strictObject({
  row: z.literal("read"),
  ptr: z.literal("/items/read"),
  reason: z.enum(SITE_DAY_REFUSAL_REASONS),
  status: z.number().int(),
  code: z.enum(SITE_DAY_REFUSAL_CODES as [string, ...string[]]).nullable(),
});

/**
 * One tenant meter of the read, by device id (evidence § 4 `meter_readings`
 * and `meter_outcomes`, joined on it). `component` is null when the snapshot
 * has no readings entry for the device (it can hold an outcome without one);
 * `start` and `end` are `[position, Wh]`, null when the searched bins held no
 * reading; `outcome` is null for a meter counted in the evening total.
 */
const meterRow = z.strictObject({
  row: z.literal("meter"),
  device: guid,
  component: openEmsId.nullable(),
  start: pair.nullable(),
  end: pair.nullable(),
  outcome: z.enum(["no_start", "no_end", "backwards"]).nullable(),
});

const rowSchema = z.discriminatedUnion("row", [
  sourceRow,
  carryInRow,
  seriesRow,
  timestampsRow,
  darkRow,
  noDataRow,
  gapUnavailableRow,
  meterWindowRow,
  metersUnavailableRow,
  summaryRow,
  readRow,
  meterRow,
]);

// ── Records ─────────────────────────────────────────────────────────────────

export const storedRecordSchema = z.strictObject({
  state: z.literal("stored"),
  /** The record's evidence id: the first part of every citation of a row in it. */
  evidence: guid,
  outcome: z.enum(["read", "refused"]),
  window,
  by: z.strictObject({ calc: z.number().int().positive(), provider: z.enum(SITE_DAY_PROVIDERS).nullable() }),
  params,
  /** Rows the record has that this answer leaves out for size, from the end (0 unless it was cut). */
  omitted: count,
  rows: z.array(rowSchema).max(MAX_ROWS),
});

/** A record whose stored content does not parse as `site-day-evidence/1`: its id and nothing of its content. */
const unreadable = z.strictObject({ state: z.literal("unreadable"), evidence: guid });

export const InvestigationExt = z.strictObject({
  units,
  /** Oldest first, as the page's "Record 1, 2 …" are. */
  records: z.array(z.discriminatedUnion("state", [storedRecordSchema, unreadable])).max(MAX_EVIDENCE_RECORDS),
});

export type InvestigationExtData = z.infer<typeof InvestigationExt>;
export type EvidenceRow = z.infer<typeof rowSchema>;
export type StoredRecordExt = z.infer<typeof storedRecordSchema>;
export type RecordExt = StoredRecordExt | z.infer<typeof unreadable>;
