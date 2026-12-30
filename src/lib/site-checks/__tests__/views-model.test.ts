import { describe, expect, it } from "vitest";
import { createFmt } from "@/lib/gui/fmt";
import {
  buildRunModel,
  buildRunsModel,
  countsText,
  limitsText,
  RUN_KEYS,
  RUNS_KEYS,
  RunExt,
  RunsExt,
  type LineShown,
  type RunShown,
} from "../views-model";

const fmt = createFmt({ locale: "en-GB" });
const MG = "00000000-0000-4000-8000-000000000001";

const run = (over: Partial<RunShown> = {}): RunShown => ({
  id: "00000000-0000-4000-8000-0000000000b1",
  title: "First visit",
  status: "in_progress",
  startedAt: "2026-12-18T07:40:00Z",
  submittedAt: null,
  checklist: "Site preparation",
  version: "2",
  lines: 2,
  counts: { open: 1, meets: 1, fails: 0, clarify: 0, not_applicable: 0, monitoring: 0 },
  ...over,
});

const line = (n: number, over: Partial<LineShown> = {}): LineShown => ({
  resultId: `00000000-0000-4000-8000-0000000000c${n}`,
  revision: 0,
  position: n,
  ref: `1.0${n}`,
  section: "Inverter",
  title: "Supply voltage",
  what: "Measure.",
  lookFor: "In range.",
  unit: null,
  min: null,
  max: null,
  status: "open",
  readingValue: null,
  readingUnit: null,
  comment: null,
  photos: 0,
  recordedAt: null,
  ...over,
});

const keysOf = (rows: { cells: Record<string, unknown> }[]) => [...new Set(rows.flatMap((r) => Object.keys(r.cells)))].sort();

describe("the runs model", () => {
  it("gives each run its counts by status, its state and a link to the run, and offers Start a run", () => {
    const model = buildRunsModel({ microgridId: MG, timezone: "Africa/Kampala", runs: [run()], total: 1, fmt });
    const [row] = model.body.rows;
    expect(row.href).toBe(`/microgrids/${MG}/checks/${run().id}`);
    // Named by its checklist and version; its title is only in the ext.
    expect(row.entity).toEqual({ kind: "checks.run", id: run().id, label: "Site preparation, version 2" });
    expect(row.cells.run.text).toBe("Site preparation, version 2");
    expect(JSON.stringify(model.body)).not.toContain("First visit");
    expect(model.ext?.schema).toBe("checks.runs@1");
    expect(RunsExt.parse(model.ext?.data)).toEqual({ runs: [{ run: run().id, title: "First visit" }] });
    expect(row.cells.meets).toMatchObject({ t: "number", v: 1 });
    expect(row.cells.open).toMatchObject({ t: "number", v: 1 });
    expect(row.cells.status).toMatchObject({ t: "status", v: "in_progress", text: "In progress" });
    expect(row.cells.started).toMatchObject({ t: "datetime", tz: "Africa/Kampala" });
    expect(row.cells.submitted.t).toBe("empty");
    expect(keysOf(model.body.rows)).toEqual([...RUNS_KEYS].sort());
    expect(model.actions).toEqual([{ action: "checks.start-run", params: { id: MG } }]);
    expect(model.body.empty.action).toEqual({ action: "checks.start-run", params: { id: MG } });
    expect(model.subtitle).toBeUndefined();
  });

  it("carries a run without a title as null in the ext, says when it shows only the newest, and reads an unknown zone as UTC", () => {
    const model = buildRunsModel({ microgridId: MG, timezone: "Not/AZone", runs: [run({ title: null })], total: 250, fmt });
    expect(model.body.rows[0].cells.run.text).toBe("Site preparation, version 2");
    expect(RunsExt.parse(model.ext?.data)).toEqual({ runs: [{ run: run().id, title: null }] });
    expect(model.subtitle).toBe("The newest 1 of 250 runs.");
    expect(model.body.rows[0].cells.started).toMatchObject({ tz: "UTC" });
  });
});

describe("the run model", () => {
  const lines = [
    line(1, { unit: "V", min: 220, max: 240, status: "meets", readingValue: 231.5, readingUnit: "V", revision: 3, recordedAt: "2026-12-18T08:00:00Z" }),
    line(2, { title: "Wall", status: "fails", comment: "Mounted on timber.", photos: 2, what: "", lookFor: "" }),
  ];

  it("shows each line's reading, limits, status and photo count, and keeps the run's title and the comment out of the cells, in the ext", () => {
    const model = buildRunModel({ timezone: "Africa/Kampala", run: run(), lines, fmt });
    expect(model.title).toBe("Site preparation, version 2");
    expect(model.entity).toEqual({ kind: "checks.run", id: run().id, label: "Site preparation, version 2" });
    expect(JSON.stringify({ ...model, ext: undefined })).not.toContain("First visit");
    expect(model.subtitle).toContain(countsText(run().counts));
    const [first, second] = model.body.rows;
    expect(first.cells.reading).toMatchObject({ t: "number", v: 231.5, unit: "V" });
    expect(first.cells.limits.text).toBe("220–240 V");
    expect(second.cells.reading.t).toBe("empty");
    expect(second.cells.requirement.t).toBe("empty");
    expect(second.cells.photos).toMatchObject({ t: "number", v: 2 });
    expect(keysOf(model.body.rows)).toEqual([...RUN_KEYS].sort());
    expect(JSON.stringify(model.body)).not.toContain("timber");
    expect(model.ext?.schema).toBe("checks.run@2");
    expect(RunExt.parse(model.ext?.data)).toEqual({
      title: "First visit",
      lines: [
        { ref: "1.01", result: lines[0].resultId, revision: 3, comment: null },
        { ref: "1.02", result: lines[1].resultId, revision: 0, comment: "Mounted on timber." },
      ],
    });
  });

  it("offers Submit and Record while the run is open, and nothing once it is submitted", () => {
    const open = buildRunModel({ timezone: null, run: run(), lines, fmt });
    expect(open.actions).toEqual([{ action: "checks.submit-run", params: { runId: run().id } }]);
    // Record starts with the line's revision, a line never recorded included (0).
    expect(open.body.rows.map((r) => r.actions)).toEqual([
      [{ action: "checks.record-result", params: { resultId: lines[0].resultId }, prefill: { revision: 3 } }],
      [{ action: "checks.record-result", params: { resultId: lines[1].resultId }, prefill: { revision: 0 } }],
    ]);
    const done = buildRunModel({
      timezone: null,
      run: run({ status: "submitted", submittedAt: "2026-12-18T12:00:00Z" }),
      lines,
      fmt,
    });
    expect(done.actions).toEqual([]);
    expect(done.body.rows.every((r) => r.actions.length === 0)).toBe(true);
    expect(done.subtitle).toContain("submitted");
  });

  it("carries a revision the caller may not read as null in the ext, and gives Record no prefill", () => {
    const model = buildRunModel({ timezone: null, run: run(), lines: [line(1, { revision: null })], fmt });
    expect(RunExt.parse(model.ext?.data).lines[0].revision).toBeNull();
    expect(model.body.rows[0].actions).toEqual([{ action: "checks.record-result", params: { resultId: line(1).resultId } }]);
  });
});

describe("limitsText", () => {
  it("writes both limits, one, or none", () => {
    expect(limitsText(fmt, { unit: "V", min: 220, max: 240 })).toBe("220–240 V");
    expect(limitsText(fmt, { unit: "MΩ", min: 0.5, max: null })).toBe("at least 0.5 MΩ");
    expect(limitsText(fmt, { unit: "Ω", min: null, max: 1 })).toBe("at most 1 Ω");
    expect(limitsText(fmt, { unit: "V", min: null, max: null })).toBeNull();
    expect(limitsText(fmt, { unit: null, min: null, max: null })).toBeNull();
  });
});
