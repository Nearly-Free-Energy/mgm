/**
 * The inverse of the investigation view's rows (#133 A3-6a): a stored record
 * of `operations.investigation@1` rebuilt into the `site-day-evidence/1`
 * snapshot it was built from (../investigation-inverse.ts). No database.
 *
 * The point of the function, which this file holds it to: the harness's one
 * calculation runs `investigate()` over rows that came back through the read
 * interface (ADR-009 decision 3), so `investigate()` over the rebuilt
 * snapshot must give the same result as over the stored one, for every one of
 * the 24 cases of docs/investigation-cases.md, and the rebuilt snapshot must
 * be the stored one, not merely something that parses.
 *
 * What is built here: the 24 cases' captured snapshots (as cases.test.ts
 * captures them, with the clock faked), the view's example snapshots, a
 * snapshot at the size limits (the shape investigation-size.test.ts builds,
 * rebuilt here because that file exports nothing) cut by `fitToBudget`, and a
 * seeded sweep of mutations of valid row lists.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { CASE_NOW } from "@/lib/metering/__tests__/investigation-cases.capture";
import { CASES, type CaseId } from "@/lib/metering/__tests__/investigation-cases.pins";
import {
  SITE_DAY_ITEM_KEYS,
  siteDayEvidenceSchema,
  type SiteDayEvidence,
  type SiteDayEvidenceRead,
} from "@/lib/metering/site-day-evidence";
import { captureAllCases, evidenceIdOf, type CapturedCase } from "../../investigator/__tests__/case-evidence";
import { investigate } from "../../investigator";
import { exampleReadSnapshot, exampleRefusedSnapshot } from "../evidence-examples";
import { storedRecordSchema, type EvidenceRow, type RecordExt, type StoredRecordExt } from "../investigation-ext";
import { INVERSE_ITEM_KEYS, INVERSE_REFUSALS, snapshotFromRows } from "../investigation-inverse";
import { EXT_ROWS_BUDGET_CHARS, fitToBudget, recordExt, snapshotRows, storedRecord } from "../investigation-rows";

let cases: Record<CaseId, CapturedCase>;

beforeAll(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(CASE_NOW);
  cases = await captureAllCases();
});

afterAll(() => {
  vi.useRealTimers();
});

const parsed = (snapshot: SiteDayEvidence): SiteDayEvidence => siteDayEvidenceSchema.parse(snapshot) as SiteDayEvidence;
/** What a model is given: the ext's JSON, not the objects the loader built. */
const overJson = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

const outcomeOf = (snapshot: SiteDayEvidence) => ("read" in snapshot.items ? "refused" : "read");
const extOf = (id: string, snapshot: SiteDayEvidence): StoredRecordExt => {
  const record = recordExt(id, outcomeOf(snapshot), parsed(snapshot));
  if (record.state !== "stored") throw new Error("the fixture is not a stored record");
  return record;
};

/** Every row kind of the ext, to show the fixtures below reach them all. */
const ROW_KINDS = [
  "source", "carry_in", "series", "timestamps", "dark", "no_data", "gap_unavailable",
  "meter_window", "meters_unavailable", "summary", "read", "meter",
] as const;

describe("the 24 cases of the investigator", () => {
  it("are all 24", () => expect(CASES).toHaveLength(24));

  it.each(CASES.map((c) => c.id))("%s: the rows rebuild the stored snapshot, and investigate() agrees", (id) => {
    const { snapshot } = cases[id];
    const evidence = evidenceIdOf(id);
    const record = extOf(evidence, snapshot);
    expect(record.omitted).toBe(0);

    // As the loader built it, and as a model is given it (JSON: a negative zero loses its sign on the way).
    for (const [given, stored] of [
      [record, snapshot],
      [overJson(record), overJson(snapshot)],
    ] as const) {
      const back = snapshotFromRows(given);
      expect(back.ok, `${id}: ${back.ok ? "" : back.reason}`).toBe(true);
      if (!back.ok) return;
      // The snapshot the rows were built from, after the parse every reader gives it.
      expect(back.snapshot).toEqual(parsed(stored));
      expect(siteDayEvidenceSchema.safeParse(back.snapshot).success).toBe(true);
      // The point of the function: the one calculation gives the same answer over the rebuilt snapshot.
      expect(investigate([{ id: evidence, snapshot: back.snapshot }])).toEqual(investigate([{ id: evidence, snapshot: stored }]));
      expect(investigate([{ id: evidence, snapshot: back.snapshot }])).toEqual(investigate([{ id: evidence, snapshot }]));
    }
  });

  it("with the three records of an operation (a refusal, a refusal, the read), rebuilds each and agrees", () => {
    // E4: at most three records. Another case's refusal beside a read changes nothing, so every record rebuilds alone.
    const refused = Object.values(cases).filter((c) => outcomeOf(c.snapshot) === "refused");
    expect(refused.length).toBeGreaterThan(0);
    const read = Object.values(cases).find((c) => outcomeOf(c.snapshot) === "read")!;
    const records = [refused[0], refused[refused.length - 1], read].map((c, i) => ({
      id: `00000000-0000-4000-8000-00000000a0${i}0`,
      snapshot: c.snapshot,
    }));
    const rebuilt = records.map(({ id, snapshot }) => {
      const back = snapshotFromRows(extOf(id, snapshot));
      if (!back.ok) throw new Error(back.reason);
      return { id, snapshot: back.snapshot };
    });
    expect(investigate(rebuilt)).toEqual(investigate(records));
  });
});

describe("the example snapshots", () => {
  const examples: [string, SiteDayEvidence][] = [
    ["a read", exampleReadSnapshot()],
    ["a read in the fallback zone", exampleReadSnapshot({ zone: "fallback", tz: "UTC" })],
    ["a refusal with no sources", exampleRefusedSnapshot("provider_unavailable")],
    ["a refusal for a disabled plugin", exampleRefusedSnapshot("metering_disabled")],
  ];

  it.each(examples)("%s", (_name, snapshot) => {
    const back = snapshotFromRows(overJson(extOf("00000000-0000-4000-8000-0000000000e1", snapshot)));
    expect(back).toEqual({ ok: true, snapshot: parsed(overJson(snapshot)) });
  });

  it("an unavailable item (c: unavailable) round-trips: sources, timestamps, a gap's inputs and a refusal", () => {
    const base = exampleReadSnapshot();
    const unavailable = structuredClone(base) as SiteDayEvidenceRead;
    unavailable.items.timestamps = { c: "unavailable", k: "timestamps", reason: "not_reported" };
    unavailable.items.src_grid = { c: "unavailable", k: "source", type: "grid_meter", reason: "id_not_storable" };
    unavailable.items.dark_cut = { c: "unavailable", k: "dark", cause: "known_cut", reason: "input_unavailable", in: ["src_grid"] };
    unavailable.items.dark_lowbat = { c: "unavailable", k: "dark", cause: "low_battery", reason: "input_unavailable", in: ["src_grid"] };
    delete unavailable.items.dark_after_lowbat;
    unavailable.items.no_data = { c: "unavailable", k: "no_data", reason: "input_unavailable", in: ["src_grid"] };
    unavailable.items.series = { ...unavailable.items.series, gridW: null, gridV: null };
    unavailable.items.carry_in = { ...unavailable.items.carry_in, gridV: null };
    // Pointers into the grid series no longer resolve; the summary leaves the figures that rest on them null.
    unavailable.items.summary = { ...unavailable.items.summary, darkMin: null, darkInferredMin: null, noDataMin: null, knownMin: null, lightsOnPct: null, cutMin: null };
    expect(siteDayEvidenceSchema.safeParse(unavailable).success).toBe(true);
    const record = extOf("00000000-0000-4000-8000-0000000000e2", unavailable);
    expect(record.rows.filter((r) => r.row === "gap_unavailable")).toHaveLength(3);
    expect(snapshotFromRows(record)).toEqual({ ok: true, snapshot: parsed(unavailable) });
  });

  it("an after-low-battery gap's decidedBy keeps its `v` absent, and a cut or low-battery gap's `v` of null is refused", () => {
    // No case of the 24 stores a calculated after-low-battery gap, so the example's is given one: a range after the low-battery gap's.
    const withAfter = { snapshot: structuredClone(exampleReadSnapshot()) as SiteDayEvidenceRead };
    withAfter.snapshot.items.dark_after_lowbat = {
      c: "calculated",
      k: "dark",
      cause: "after_low_battery",
      ranges: [[95, 100]],
      min: 5,
      decidedBy: [{ ptr: "/items/dark_lowbat/ranges/0" }],
    };
    expect(siteDayEvidenceSchema.safeParse(withAfter.snapshot).success).toBe(true);
    const record = extOf("00000000-0000-4000-8000-0000000000e3", withAfter!.snapshot);
    const row = record.rows.find((r) => r.row === "dark" && r.ptr === "/items/dark_after_lowbat");
    expect(row && row.row === "dark" && row.decidedBy.length > 0 && row.decidedBy.every((d) => d.v === null)).toBe(true);
    const back = snapshotFromRows(record);
    expect(back.ok).toBe(true);
    if (back.ok) {
      const item = (back.snapshot as SiteDayEvidenceRead).items.dark_after_lowbat;
      expect(item?.c).toBe("calculated");
      if (item?.c === "calculated") for (const d of item.decidedBy) expect("v" in d).toBe(false);
      expect(back.snapshot).toEqual(parsed(withAfter!.snapshot));
    }
    const nulled = structuredClone(record);
    for (const r of nulled.rows) {
      if (r.row === "dark" && r.ptr === "/items/dark_cut") r.decidedBy = r.decidedBy.map((d) => ({ ptr: d.ptr, v: null }));
    }
    const hasCut = nulled.rows.some((r) => r.row === "dark" && r.ptr === "/items/dark_cut");
    const lowbat = structuredClone(record);
    for (const r of lowbat.rows) {
      if (r.row === "dark" && r.ptr === "/items/dark_lowbat") r.decidedBy = r.decidedBy.map((d) => ({ ptr: d.ptr, v: null }));
    }
    expect(snapshotFromRows(lowbat)).toEqual({ ok: false, reason: "row_invalid" });
    if (hasCut) expect(snapshotFromRows(nulled)).toEqual({ ok: false, reason: "row_invalid" });
    const valued = structuredClone(record);
    for (const r of valued.rows) {
      if (r.row === "dark" && r.ptr === "/items/dark_after_lowbat") r.decidedBy = r.decidedBy.map((d) => ({ ptr: d.ptr, v: 1 }));
    }
    expect(snapshotFromRows(valued)).toEqual({ ok: false, reason: "row_invalid" });
  });

  it("a meter with an outcome and no readings, and one with readings and no outcome, round-trip", () => {
    const base = structuredClone(exampleReadSnapshot()) as SiteDayEvidenceRead;
    const outcomesOnly = "00000000-0000-4000-8000-0000000000f9";
    (base.items.meter_outcomes as Record<string, unknown>)[outcomesOnly] = "no_start";
    const record = extOf("00000000-0000-4000-8000-0000000000e4", base);
    const row = record.rows.find((r) => r.row === "meter" && r.device === outcomesOnly);
    expect(row).toMatchObject({ component: null, start: null, end: null, outcome: "no_start" });
    expect(snapshotFromRows(record)).toEqual({ ok: true, snapshot: parsed(base) });
    // A device that is in neither item is a row the forward code never writes: refused, not dropped.
    const stray = structuredClone(record);
    stray.rows.push({ row: "meter", device: "00000000-0000-4000-8000-0000000000fa", component: null, start: null, end: null, outcome: null });
    expect(snapshotFromRows(stray)).toEqual({ ok: false, reason: "row_invalid" });
  });

  it("covers every row kind of the ext and every item key of the snapshot, so a new one fails here", () => {
    const seen = new Set<string>();
    for (const c of Object.values(cases)) for (const row of extOf(evidenceIdOf(c.c.id), c.snapshot).rows) seen.add(row.row);
    for (const kind of ROW_KINDS) expect(seen.has(kind), `no case has a ${kind} row`).toBe(true);
    expect([...INVERSE_ITEM_KEYS].sort()).toEqual([...SITE_DAY_ITEM_KEYS].sort());
  });
});

// ── A snapshot at the size limits ───────────────────────────────────────────

const deviceId = (n: number) => `00000000-0000-4000-8000-${n.toString(16).padStart(12, "0")}`;

/** The shape of investigation-size.test.ts's largest read, with `meters` tenant meters: 300 bins, 17-digit numbers, 100 gaps. */
function largeSnapshot(meters: number): SiteDayEvidenceRead {
  let a = 7;
  const rnd = () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const BINS = 300;
  const GAPS = 100;
  const isGap = (i: number) => i >= 31 && i < 31 + 2 * GAPS && (i - 31) % 2 === 0;
  const series = (scale: number) => Array.from({ length: BINS }, (_, i) => (isGap(i) ? null : rnd() * scale));
  const soc = series(100);
  const gridV = series(240);
  gridV[227] = 0;
  const readings: Record<string, unknown> = { c: "fact", k: "meter_readings" };
  const outcomes: Record<string, unknown> = { c: "calculated", k: "meter_outcomes" };
  for (let n = 0; n < meters; n++) {
    readings[deviceId(n + 1)] = { component: `meter${n}`, start: [215, rnd() * 1e6], end: [287, rnd() * 1e6] };
    if (n % 2 === 0) outcomes[deviceId(n + 1)] = "backwards";
  }
  const gapBins = Array.from({ length: GAPS }, (_, k) => 31 + 2 * k);
  const base = exampleReadSnapshot();
  return {
    ...base,
    window: { ...base.window, bins: BINS },
    items: {
      ...base.items,
      series: { c: "fact", k: "series", soc, batW: series(5000), gridW: series(5000), gridV, loadW: series(5000), pvW: series(3000) },
      dark_cut: { c: "calculated", k: "dark", cause: "known_cut", ranges: [[1140, 1305]], min: 165, decidedBy: [{ ptr: "/items/series/gridV/227", v: 0 }] },
      dark_lowbat: undefined,
      dark_after_lowbat: undefined,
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
  } as SiteDayEvidenceRead;
}

function withoutUndefined<T>(snapshot: T): T {
  return JSON.parse(JSON.stringify(snapshot)) as T;
}

describe("the largest snapshots, and a record cut for size", () => {
  const big = withoutUndefined(largeSnapshot(539));
  const ids = [1, 2, 3].map((n) => `00000000-0000-4000-8000-0000000000c${n}`);

  it("is a snapshot that parses, with the 539 meters the 128 KiB bound holds", () => {
    expect(siteDayEvidenceSchema.safeParse(big).success).toBe(true);
    expect(Object.keys(big.items.meter_readings)).toHaveLength(539 + 2);
  });

  it("one whole record rebuilds, and investigate() agrees over it", () => {
    const [record] = fitToBudget([extOf(ids[0], big)]);
    expect(record.state === "stored" && record.omitted).toBe(0);
    const back = snapshotFromRows(overJson(record));
    expect(back).toEqual({ ok: true, snapshot: parsed(big) });
    if (back.ok) expect(investigate([{ id: ids[0], snapshot: back.snapshot }])).toEqual(investigate([{ id: ids[0], snapshot: big }]));
  });

  it("three of the largest, the view's own cut: a record cut for size comes back ok:false record_cut_for_size", () => {
    const records = fitToBudget(ids.map((id) => extOf(id, big)));
    const cut = records.filter((r) => r.state === "stored" && r.omitted > 0);
    expect(cut.length).toBeGreaterThanOrEqual(1);
    const answers = records.map((record) => [record.state === "stored" && record.omitted > 0, snapshotFromRows(overJson(record))] as const);
    expect(answers.filter(([isCut]) => isCut).map(([, back]) => back)).toEqual(cut.map(() => ({ ok: false, reason: "record_cut_for_size" })));
    expect(answers.filter(([isCut]) => !isCut).map(([, back]) => back.ok)).toEqual(records.filter((r) => !cut.includes(r)).map(() => true));
  });

  it("a record cut at any row, as fitToBudget cuts (a prefix, with the count), is refused as cut", () => {
    const whole = extOf(ids[0], exampleReadSnapshot());
    const n = whole.rows.length;
    for (let kept = 0; kept < n; kept++) {
      const cut: StoredRecordExt = { ...whole, omitted: n - kept, rows: whole.rows.slice(0, kept) };
      expect(snapshotFromRows(cut), `kept ${kept} of ${n}`).toEqual({ ok: false, reason: "record_cut_for_size" });
    }
  });

  it("a prefix with no count that leaves out a row every snapshot has is also refused as cut", () => {
    const whole = extOf(ids[0], exampleReadSnapshot());
    const firstMeter = whole.rows.findIndex((r) => r.row === "meter");
    for (let kept = 0; kept < firstMeter; kept++) {
      expect(snapshotFromRows({ ...whole, rows: whole.rows.slice(0, kept) }), `kept ${kept}`).toEqual({
        ok: false,
        reason: "record_cut_for_size",
      });
    }
    // The refused read's required row is its `read` row.
    const refused = extOf(ids[1], exampleRefusedSnapshot("metering_disabled"));
    expect(snapshotFromRows({ ...refused, rows: [] })).toEqual({ ok: false, reason: "record_cut_for_size" });
  });

  it("is under the rows' budget as one record, which is why one whole record is rebuilt above", () => {
    expect(JSON.stringify(extOf(ids[0], big).rows).length).toBeLessThan(EXT_ROWS_BUDGET_CHARS);
  });
});

describe("the header round-trips with the rows", () => {
  it("storedRecord of every rebuilt snapshot is the whole record given: outcome, window, provider, parameters and rows", () => {
    const records: [string, StoredRecordExt][] = [
      ["a read", extOf("00000000-0000-4000-8000-0000000000e1", exampleReadSnapshot())],
      ["a read in the fallback zone", extOf("00000000-0000-4000-8000-0000000000e2", exampleReadSnapshot({ zone: "fallback", tz: "UTC" }))],
      ["a refusal", extOf("00000000-0000-4000-8000-0000000000e3", exampleRefusedSnapshot("metering_disabled"))],
      ...CASES.map((c): [string, StoredRecordExt] => [c.id, extOf(evidenceIdOf(c.id), cases[c.id].snapshot)]),
    ];
    for (const [name, record] of records) {
      const back = snapshotFromRows(overJson(record));
      expect(back.ok, name).toBe(true);
      expect(back.ok && storedRecord(record.evidence, record.outcome, back.snapshot), name).toEqual(overJson(record));
    }
  });
});

describe("the ext's schema stays as strict as the inverse needs", () => {
  /** Every plain object inside a value, by its path, the value itself first. */
  const objectPaths = (value: unknown, path: (string | number)[] = []): (string | number)[][] => {
    if (Array.isArray(value)) return value.flatMap((v, i) => objectPaths(v, [...path, i]));
    if (value === null || typeof value !== "object") return [];
    return [path, ...Object.entries(value).flatMap(([k, v]) => objectPaths(v, [...path, k]))];
  };
  const withKeyAt = (record: StoredRecordExt, path: (string | number)[]): unknown => {
    const copy = structuredClone(record) as unknown as Record<string | number, unknown>;
    let at: Record<string | number, unknown> = copy;
    for (const step of path) at = at[step] as Record<string | number, unknown>;
    at.extra = 1;
    return copy;
  };

  it("refuses a key it does not name on the record, its window, provider, parameters, every row and every object in a row", () => {
    // A loosened object (z.object, .passthrough(), .catchall()) would let a record carry what the inverse
    // never reads, and the round trip would then compare only what it does: so every object is pinned strict.
    const records = [
      extOf("00000000-0000-4000-8000-0000000000e1", exampleReadSnapshot()),
      extOf("00000000-0000-4000-8000-0000000000e3", exampleRefusedSnapshot("metering_disabled")),
      ...CASES.map((c) => extOf(evidenceIdOf(c.id), cases[c.id].snapshot)),
    ];
    const reached = new Set<string>();
    for (const record of records) {
      for (const path of objectPaths(record)) {
        const where = path.map((p) => (typeof p === "number" ? "[]" : p)).join(".");
        const mutated = withKeyAt(record, path);
        expect(storedRecordSchema.safeParse(mutated).success, where).toBe(false);
        expect(snapshotFromRows(mutated), where).toEqual({ ok: false, reason: "row_invalid" });
        const row = path[0] === "rows" ? (record.rows[path[1] as number] as { row: string }).row : null;
        reached.add(row ? `row:${row}${path.length > 2 ? ".nested" : ""}` : where);
      }
    }
    for (const place of ["", "window", "by", "params", ...ROW_KINDS.filter((k) => k !== "gap_unavailable").map((k) => `row:${k}`)]) {
      expect(reached.has(place), place || "the record").toBe(true);
    }
    // Objects inside rows: a cut or low-battery gap's deciding readings, and no-data's ruled-out readings.
    expect(reached.has("row:dark.nested")).toBe(true);
    expect(reached.has("row:no_data.nested")).toBe(true);
  });
});

describe("what is not a stored record", () => {
  it("answers record_unreadable for an unreadable record and for anything that is not a record", () => {
    const evidence = "00000000-0000-4000-8000-0000000000e1";
    const unreadable: RecordExt = { state: "unreadable", evidence };
    expect(snapshotFromRows(unreadable)).toEqual({ ok: false, reason: "record_unreadable" });
    for (const junk of [null, undefined, 0, "stored", [], {}, { state: "other" }, () => 1, Symbol("x")]) {
      expect(snapshotFromRows(junk), String(junk)).toEqual({ ok: false, reason: "record_unreadable" });
    }
  });

  it("never throws, whatever a record does when it is read: a getter or a proxy that throws is not a stored record", () => {
    const record = extOf("00000000-0000-4000-8000-0000000000e1", exampleReadSnapshot());
    const boom = (): never => {
      throw new Error("x");
    };
    const hostile: unknown[] = [
      {
        get state(): unknown {
          return boom();
        },
      },
      new Proxy({}, { get: boom }),
      new Proxy({}, { getPrototypeOf: boom, ownKeys: boom, has: boom, get: boom }),
      {
        ...record,
        get evidence(): unknown {
          return boom();
        },
      },
      {
        ...record,
        get rows(): unknown {
          return boom();
        },
      },
    ];
    // A value that throws while it is read is not a record the page served: record_unreadable, whichever field
    // throws, and never row_invalid, which is for a record that reads but does not map.
    for (const value of hostile) {
      let result: ReturnType<typeof snapshotFromRows> | undefined;
      expect(() => {
        result = snapshotFromRows(value);
      }).not.toThrow();
      expect(result).toEqual({ ok: false, reason: "record_unreadable" });
    }
  });

  it("accepts, as documented, the removal of an optional item's row with omitted left at 0 (nothing in the rows counts them)", () => {
    const record = extOf("00000000-0000-4000-8000-0000000000e1", exampleReadSnapshot());
    const full = snapshotFromRows(record);
    expect(full.ok).toBe(true);
    let removed = 0;
    for (const ptr of ["/items/dark_cut", "/items/dark_lowbat", "/items/no_data", "/items/m_unreadable"]) {
      const rows = record.rows.filter((r) => !("ptr" in r && r.ptr === ptr));
      if (rows.length === record.rows.length) continue;
      removed++;
      const back = snapshotFromRows({ ...record, rows });
      expect(back.ok, ptr).toBe(true);
      if (back.ok && full.ok) {
        const key = ptr.slice("/items/".length);
        expect(key in back.snapshot.items, ptr).toBe(false);
        expect(key in full.snapshot.items, ptr).toBe(true);
      }
    }
    // The summary's row is the one a snapshot always has: its loss is a cut record, not a smaller snapshot.
    const noSummary = record.rows.filter((r) => r.row !== "summary");
    expect(snapshotFromRows({ ...record, rows: noSummary })).toEqual({ ok: false, reason: "record_cut_for_size" });
    expect(removed).toBeGreaterThan(0);
  });

  it("answers row_invalid for a stored record the ext's own schema refuses", () => {
    const record = extOf("00000000-0000-4000-8000-0000000000e1", exampleReadSnapshot());
    for (const broken of [
      { state: "stored" },
      { ...record, rows: "x" },
      { ...record, evidence: "nope" },
      { ...record, omitted: -1 },
      { ...record, omitted: "0" },
      { ...record, window: { ...record.window, res: 10 } },
    ]) {
      expect(snapshotFromRows(broken)).toEqual({ ok: false, reason: "row_invalid" });
    }
  });

  it("holds the header to the rows: the outcome, the window's t0 and bins, the zone's flag", () => {
    const record = extOf("00000000-0000-4000-8000-0000000000e1", exampleReadSnapshot());
    const refused = extOf("00000000-0000-4000-8000-0000000000e2", exampleRefusedSnapshot("metering_disabled"));
    const bad: unknown[] = [
      { ...record, outcome: "refused" },
      { ...refused, outcome: "read" },
      { ...record, window: { ...record.window, t0: null } },
      { ...record, window: { ...record.window, bins: null } },
      { ...refused, window: { ...refused.window, t0: 0, bins: 288 } },
      { ...record, window: { ...record.window, zoneFallback: true } },
      { ...record, window: { ...record.window, zone: "fallback" } },
      { ...record, by: { ...record.by, provider: null } },
      { ...record, params: { ...record.params, lagMin: 1e9 } },
    ];
    // The last one is a different number the snapshot may hold: it must not be refused for being unusual, only if it is wrong.
    expect(snapshotFromRows(bad[8])).toMatchObject({ ok: true });
    for (const record of bad.slice(0, 8)) expect(snapshotFromRows(record), JSON.stringify(record).slice(0, 80)).toEqual({ ok: false, reason: "row_invalid" });
  });

  it("closes its reasons", () => {
    expect([...INVERSE_REFUSALS].sort()).toEqual(["record_cut_for_size", "record_unreadable", "row_invalid"]);
  });
});

// ── The sweep ───────────────────────────────────────────────────────────────

function seeded(seed: number) {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

type Mutation = { name: string; mutate: (record: StoredRecordExt, rnd: () => number) => unknown; mustRefuse: boolean };

const pick = <T,>(list: readonly T[], rnd: () => number): T => list[Math.floor(rnd() * list.length)];
const rowsOf = (record: StoredRecordExt) => record.rows as unknown as Record<string, unknown>[];
const fieldsOf = (row: Record<string, unknown>) => Object.keys(row).filter((k) => k !== "row");

const MUTATIONS: Mutation[] = [
  {
    // Every row kind but a meter is one a snapshot always has or may leave out; a dropped one can parse (an optional item), so not always refused.
    name: "drops a row",
    mustRefuse: false,
    mutate: (record, rnd) => {
      const rows = [...record.rows];
      rows.splice(Math.floor(rnd() * rows.length), 1);
      return { ...record, rows };
    },
  },
  {
    name: "duplicates a row (a ptr or a device twice)",
    mustRefuse: true,
    mutate: (record, rnd) => ({ ...record, rows: [...record.rows, structuredClone(pick(record.rows, rnd))] }),
  },
  {
    name: "gives a row another row's kind",
    mustRefuse: true,
    mutate: (record, rnd) => {
      const rows = structuredClone(rowsOf(record));
      const row = pick(rows, rnd);
      row.row = pick(ROW_KINDS.filter((k) => k !== row.row), rnd);
      return { ...record, rows };
    },
  },
  {
    name: "adds a key to a row",
    mustRefuse: true,
    mutate: (record, rnd) => {
      const rows = structuredClone(rowsOf(record));
      pick(rows, rnd).extra = 1;
      return { ...record, rows };
    },
  },
  {
    name: "puts the wrong type in a field",
    mustRefuse: true,
    mutate: (record, rnd) => {
      const rows = structuredClone(rowsOf(record));
      const row = pick(rows, rnd);
      row[pick(fieldsOf(row), rnd)] = pick([{}, true, [[]], ["x"]], rnd);
      return { ...record, rows };
    },
  },
  {
    name: "sets a field to null",
    mustRefuse: false,
    mutate: (record, rnd) => {
      const rows = structuredClone(rowsOf(record));
      const row = pick(rows, rnd);
      row[pick(fieldsOf(row), rnd)] = null;
      return { ...record, rows };
    },
  },
  {
    name: "swaps two rows of different kinds (rows out of the order the forward code writes)",
    mustRefuse: true,
    mutate: (record, rnd) => {
      const rows = [...record.rows];
      const pairs = rows.flatMap((r, i) => (i + 1 < rows.length && r.row !== rows[i + 1].row ? [i] : []));
      // A record of one row (a refusal with no sources) has nothing to swap: it gets its row twice instead.
      if (pairs.length === 0) return { ...record, rows: [...rows, rows[0]] };
      const i = pick(pairs, rnd);
      [rows[i], rows[i + 1]] = [rows[i + 1], rows[i]];
      return { ...record, rows };
    },
  },
  {
    name: "changes a number inside a row's list",
    mustRefuse: false,
    mutate: (record, rnd) => {
      const rows = structuredClone(rowsOf(record));
      const withLists = rows.filter((r) => fieldsOf(r).some((k) => Array.isArray(r[k]) && (r[k] as unknown[]).length > 0));
      if (withLists.length === 0) return record;
      const row = pick(withLists, rnd);
      const key = pick(fieldsOf(row).filter((k) => Array.isArray(row[k]) && (row[k] as unknown[]).length > 0), rnd);
      const list = row[key] as unknown[];
      list[Math.floor(rnd() * list.length)] = pick([null, "x", 7, [1, 2, 3]], rnd);
      return { ...record, rows };
    },
  },
];

// Each sweep runs thousands of rebuilds: about 4 s alone, so under a loaded runner it passed vitest's
// 5 s default only by luck and timed out once. 30 s is far above any honest run; a hang still fails.
describe("a sweep of mutations of valid row lists", { timeout: 30_000 }, () => {
  /** Built when a test runs, after beforeAll has captured the cases. */
  let list: [string, StoredRecordExt][] | undefined;
  const records = (): [string, StoredRecordExt][] =>
    (list ??= [
      ["a read", extOf("00000000-0000-4000-8000-0000000000e1", exampleReadSnapshot())],
      ...CASES.map((c): [string, StoredRecordExt] => [c.id, extOf(evidenceIdOf(c.id), cases[c.id].snapshot)]),
    ]);

  it("never throws, and returns ok:false or a snapshot that parses and whose rows are exactly the rows given", () => {
    const rnd = seeded(20261201);
    let refused = 0;
    let accepted = 0;
    for (const [name, record] of records()) {
      for (let i = 0; i < 120; i++) {
        const mutation = pick(MUTATIONS, rnd);
        const mutated = mutation.mutate(record, rnd);
        let result: ReturnType<typeof snapshotFromRows> | undefined;
        expect(() => {
          result = snapshotFromRows(mutated);
        }, `${name}: ${mutation.name}`).not.toThrow();
        if (!result!.ok) {
          refused++;
          expect(INVERSE_REFUSALS).toContain(result!.reason);
          continue;
        }
        accepted++;
        expect(mutation.mustRefuse, `${name}: ${mutation.name} was accepted`).toBe(false);
        expect(siteDayEvidenceSchema.safeParse(result!.snapshot).success).toBe(true);
        expect(snapshotRows(result!.snapshot)).toEqual((mutated as StoredRecordExt).rows);
      }
    }
    expect(refused).toBeGreaterThan(accepted);
    expect(refused + accepted).toBe(records().length * 120);
  });

  it("refuses each kind of mutation that must be refused, for every record, not by luck", () => {
    for (const mutation of MUTATIONS.filter((m) => m.mustRefuse)) {
      const rnd = seeded(99);
      for (const [name, record] of records()) {
        for (let i = 0; i < 12; i++) {
          const back = snapshotFromRows(mutation.mutate(record, rnd));
          expect(back.ok, `${name}: ${mutation.name}`).toBe(false);
        }
      }
    }
  });

  it("never invents a value: an accepted record's snapshot has no number, string or id that no row or header holds", () => {
    const rnd = seeded(5);
    const leaves = (value: unknown, into: Set<string>): Set<string> => {
      if (Array.isArray(value)) value.forEach((v) => leaves(v, into));
      else if (value !== null && typeof value === "object") Object.values(value).forEach((v) => leaves(v, into));
      else if (typeof value === "string" || typeof value === "number") into.add(`${typeof value}:${String(value)}`);
      return into;
    };
    // What an item's key implies and the rows never write: its `k`, a dark item's `cause` and its `c`, which is
    // one of three words. Each is checked against its key here, and then left out of the leaves below, so no
    // other word gets through as "implied".
    const C = ["fact", "calculated", "unavailable"];
    let checked = 0;
    for (const [name, record] of records()) {
      for (let i = 0; i < 40; i++) {
        const mutated = MUTATIONS[1 + Math.floor(rnd() * (MUTATIONS.length - 1))].mutate(record, rnd);
        const back = snapshotFromRows(mutated);
        if (!back.ok) continue;
        checked++;
        const held = leaves(mutated, new Set());
        const snapshot = JSON.parse(JSON.stringify(back.snapshot)) as SiteDayEvidence;
        const { caveat, ...window } = snapshot.window as SiteDayEvidence["window"] & { caveat?: unknown };
        expect(caveat, `${name}: caveat`).toEqual((mutated as StoredRecordExt).window.zoneFallback ? ["zone_fallback"] : undefined);
        const items: Record<string, unknown> = {};
        for (const [key, item] of Object.entries(snapshot.items as Record<string, { c: string; k: string; cause?: string }>)) {
          const { c, k, cause, ...rest } = item;
          expect(C, `${name}: ${key}.c`).toContain(c);
          expect({ k, cause }, `${name}: ${key}`).toEqual(IMPLIED[key]);
          items[key] = rest;
        }
        // `schema` and `units` are the closed constants of the snapshot's envelope, not read from a row.
        for (const leaf of leaves({ window, by: snapshot.by, params: snapshot.params, items }, new Set())) {
          expect(held.has(leaf), `${name}: ${leaf} is in no row`).toBe(true);
        }
      }
    }
    // The sweep's mutations leave some records accepted (a dropped optional row, a changed number): the check above ran.
    expect(checked).toBeGreaterThan(records().length);
  });
});

/** An item's `k` and `cause`, as its key implies them (`cause` only on a dark item). */
const IMPLIED: Record<string, { k: string; cause?: string }> = {
  src_battery: { k: "source" },
  src_grid: { k: "source" },
  src_load: { k: "source" },
  src_pv: { k: "source" },
  carry_in: { k: "carry_in" },
  series: { k: "series" },
  timestamps: { k: "timestamps" },
  dark_cut: { k: "dark", cause: "known_cut" },
  dark_lowbat: { k: "dark", cause: "low_battery" },
  dark_after_lowbat: { k: "dark", cause: "after_low_battery" },
  no_data: { k: "no_data" },
  meter_window: { k: "meter_window" },
  meter_readings: { k: "meter_readings" },
  meter_outcomes: { k: "meter_outcomes" },
  m_unreadable: { k: "meters" },
  m_id_not_storable: { k: "meters" },
  summary: { k: "summary" },
  read: { k: "read" },
};

describe("storedRecord and the ext's schema still describe what is rebuilt", () => {
  it("every case's record passes the ext's strict schema before it is rebuilt (so the sweep starts from valid rows)", () => {
    for (const c of Object.values(cases)) {
      const record = storedRecord(evidenceIdOf(c.c.id), outcomeOf(c.snapshot), parsed(c.snapshot));
      expect(storedRecordSchema.safeParse(record).success, c.c.id).toBe(true);
    }
  });

  it("snapshotRows of the rebuilt snapshot is the rows the record held, for every case", () => {
    for (const c of Object.values(cases)) {
      const record = extOf(evidenceIdOf(c.c.id), c.snapshot);
      const back = snapshotFromRows(record);
      expect(back.ok && snapshotRows(back.snapshot)).toEqual(record.rows as EvidenceRow[]);
    }
  });
});
