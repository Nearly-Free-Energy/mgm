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
import { siteDayEvidenceSchema, type SiteDayEvidenceRead } from "@/lib/metering/site-day-evidence";
import { RESULT_MAX_CITATIONS, siteDayResultSchema, type SiteDayResult } from "../../site-day-result";
import type { InvestigationEvidence } from "../../types";
import { OPERATIONS_SURFACE } from "../../surface";
import { exampleReadSnapshot, exampleRefusedSnapshot } from "../evidence-examples";
import { hostFields } from "../examples";
import { InvestigationExt, MAX_GAPS, MAX_INPUTS } from "../investigation-ext";
import { buildInvestigationModel, evidenceShown } from "../investigation-model";
import { EXT_ROWS_BUDGET_CHARS } from "../investigation-rows";
import {
  STORED_MAX_BYTES,
  citationsIn,
  densest,
  evidenceId,
  investigation,
  largestResult,
  largestSnapshot,
  snapshotWith,
  stored,
  storedBytes,
} from "./investigation-size-fixtures";

const fmt = createFmt({ locale: "en-GB" });
const VIEW = OPERATIONS_SURFACE.views!.find((v) => v.id === "operations.investigation")!;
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
