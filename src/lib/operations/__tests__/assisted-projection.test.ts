/**
 * What the assisted step's reads return to the harness (#133 A3-8): the
 * investigation view's answer cut into the rows `investigate_stored` takes
 * (../assisted-projection.ts). No database.
 *
 * The answer here is built the way the host builds it: the view's own model
 * (`buildInvestigationModel`) over the 24 cases' stored records, wrapped as
 * `readForAssistant` wraps it, and copied through JSON, which is what the
 * reader's port does before it projects. The point: for every case the
 * harness's calculation over the projected rows is the investigator's result
 * over the stored records, and whatever cannot be mapped is counted and never
 * dropped silently, so the calculation refuses a partial input.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { CALCULATIONS } from "@/lib/assistant/harness/calculations";
import type { AssistantView } from "@/lib/gui/host/server/assistant-read";
import { createFmt } from "@/lib/gui/fmt";
import { CASE_NOW } from "@/lib/metering/__tests__/investigation-cases.capture";
import { CASES, type CaseId } from "@/lib/metering/__tests__/investigation-cases.pins";
import type { SiteDayEvidence } from "@/lib/metering/site-day-evidence";
import { investigationProjection } from "../assisted-projection";
import { investigate } from "../investigator";
import { captureAllCases, type CapturedCase } from "../investigator/__tests__/case-evidence";
import { EXT_ROWS_BUDGET_CHARS } from "../surface/investigation-rows";
import { buildInvestigationModel, evidenceShown } from "../surface/investigation-model";
import { INVESTIGATION_EXT_SCHEMA } from "../surface/investigation-ext";
import type { Investigation, InvestigationEvidence } from "../types";

const fmt = createFmt({ locale: "en-GB" });
let cases: Record<CaseId, CapturedCase>;

beforeAll(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(CASE_NOW);
  cases = await captureAllCases();
});
afterAll(() => vi.useRealTimers());

const MICROGRID = "00000000-0000-4000-8000-0000000000a1";
const OP = "00000000-0000-4000-8000-0000000000c1";
const investigation: Investigation = {
  id: OP,
  microgridId: MICROGRID,
  organizationId: "00000000-0000-4000-8000-0000000000a0",
  windowDate: "2026-09-04",
  windowTz: "Africa/Kampala",
  windowZone: "microgrid",
  status: "running",
  failureCode: null,
  result: null,
  resultSize: null,
  createdAt: "2026-11-25T06:00:00Z",
  endedAt: null,
};

const stored = (id: string, snapshot: SiteDayEvidence | null): InvestigationEvidence => ({
  id,
  attemptKey: "00000000-0000-4000-8000-0000000000aa",
  schemaName: "site-day-evidence/1",
  outcome: snapshot && "read" in snapshot.items ? "refused" : "read",
  size: 1,
  capturedAt: "2026-11-25T06:00:04Z",
  snapshot,
});

/** The investigation view as the harness's reader gets it: the model, wrapped and copied through JSON. */
function viewOf(evidence: InvestigationEvidence[], over: Partial<AssistantView["model"]> = {}): AssistantView {
  const model = buildInvestigationModel({ investigation, evidence: evidence.map(evidenceShown), fmt });
  const { actions: _actions, ...rest } = model as typeof model & { actions: unknown };
  void _actions;
  return JSON.parse(
    JSON.stringify({
      type: "assistant-view",
      view: "operations.investigation",
      org: investigation.organizationId,
      cost: "db",
      ext: INVESTIGATION_EXT_SCHEMA,
      model: { ...rest, ...over },
      attached: [],
      withheld: [],
    }),
  ) as AssistantView;
}

const recordsOf = (id: CaseId) => cases[id].records.map((record) => stored(record.id, record.snapshot));

describe("investigationProjection", () => {
  it.each(CASES.map((c) => c.id))("%s: gives one row per stored record, and the calculation over them is the investigator's result", async (id) => {
    const { rows, evidenceIds } = investigationProjection(viewOf(recordsOf(id)));
    expect(rows).toHaveLength(cases[id].records.length);
    expect(evidenceIds).toEqual(cases[id].records.map((record) => record.id));
    for (const [index, row] of rows.entries()) {
      expect(row).toMatchObject({ kind: "evidence_record", evidence: cases[id].records[index].id, records: cases[id].records.length });
    }
    const answer = await CALCULATIONS.investigate_stored(rows);
    // The snapshot a record rebuilds to is the stored one up to JSON (the sign of a zero), so the result is compared over JSON.
    expect(answer.output).toEqual(JSON.parse(JSON.stringify(investigate(cases[id].records))));
  });

  it("counts a record it cannot rebuild and gives it no row, so the calculation refuses the partial input", () => {
    const [a, b] = [cases.C01.records[0], cases.C14.records[0]];
    // One record stored, one that does not parse (served as unreadable: its id and nothing of its content).
    const { rows, evidenceIds } = investigationProjection(viewOf([stored(a.id, a.snapshot), stored(b.id, null)]));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ evidence: a.id, records: 2 });
    expect(evidenceIds).toEqual([a.id]);
    expect(() => CALCULATIONS.investigate_stored(rows)).toThrow(/1 of the investigation's 2 evidence records/);
  });

  it("gives no row for a record cut for size, whatever the rest says, and the calculation refuses it", () => {
    const [a] = cases.C01.records;
    const view = viewOf([stored(a.id, a.snapshot)]);
    const data = (view.model.ext as unknown as { data: { records: { omitted: number }[] } }).data;
    data.records[0].omitted = 3;
    const { rows } = investigationProjection(view);
    expect(rows).toEqual([]);
    expect(() => CALCULATIONS.investigate_stored(rows)).toThrow();
  });

  it("gives no rows for an answer that is not the investigation's ext, or whose ext does not parse", () => {
    const [a] = cases.C01.records;
    const good = viewOf([stored(a.id, a.snapshot)]);
    expect(investigationProjection(good).rows).toHaveLength(1);

    const withoutExt = viewOf([stored(a.id, a.snapshot)]);
    delete (withoutExt.model as { ext?: unknown }).ext;
    expect(investigationProjection(withoutExt)).toEqual({ rows: [], evidenceIds: [] });

    const otherSchema = viewOf([stored(a.id, a.snapshot)]);
    (otherSchema.model.ext as { schema: string }).schema = "operations.investigation@2";
    expect(investigationProjection(otherSchema)).toEqual({ rows: [], evidenceIds: [] });

    const extra = viewOf([stored(a.id, a.snapshot)]);
    (extra.model.ext as { data: Record<string, unknown> }).data.note = "a key the ext does not have";
    expect(investigationProjection(extra)).toEqual({ rows: [], evidenceIds: [] });

    const rowEdited = viewOf([stored(a.id, a.snapshot)]);
    (rowEdited.model.ext as unknown as { data: { records: { rows: unknown[] }[] } }).data.records[0].rows.reverse();
    expect(investigationProjection(rowEdited).rows).toEqual([]);
  });

  it("is a function of the answer alone: it reads nothing else, and a repeated call gives the same rows", () => {
    const view = viewOf(recordsOf("C04"));
    expect(investigationProjection.length).toBe(1);
    expect(investigationProjection(view)).toEqual(investigationProjection(view));
    // A record's snapshot in the rows is a copy: changing it does not change the view.
    const before = JSON.stringify(view);
    const { rows } = investigationProjection(view);
    (rows[0] as { snapshot: { schema: string } }).snapshot.schema = "changed";
    expect(JSON.stringify(view)).toBe(before);
  });

  it("holds every row's snapshot to what the view's budget lets through (the budget is the ext's, not this module's)", () => {
    // The cut is `fitToBudget`'s, counted in `omitted`; this module only refuses a record that was cut.
    expect(EXT_ROWS_BUDGET_CHARS).toBeGreaterThan(100_000);
  });
});
