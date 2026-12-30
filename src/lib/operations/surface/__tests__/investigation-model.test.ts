/**
 * The investigation view's model (#133 A2-13), built from the evidence of the
 * real captured cases (docs/investigation-cases.md § 2: each is rebuilt as
 * the regeneration test rebuilds it, its snapshot captured and its result
 * written by the deterministic investigator), plus the shapes no case
 * reaches: a running, failed and cancelled investigation (a cancelled one
 * with nothing captured and with a stored record), a record that does not
 * parse and a result that does not.
 *
 * What the view may show, and may not: the status, the window, when the
 * investigation started and, once it has, when it ended (both in the
 * window's zone, or in UTC for a zone this runtime does not know), the
 * records (outcome, size, capture time, a refusal's closed reason in words),
 * and the result's findings, causes and limits as plain pointers. Never a
 * device's name, a tenant's, a stored error text or the raw reason code.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createFmt } from "@/lib/gui/fmt";
import type { Value } from "@/lib/gui/contract";
import { strictParseModel } from "@/lib/gui/host/server/parse";
import { CASE_NOW } from "@/lib/metering/__tests__/investigation-cases.capture";
import type { CaseId } from "@/lib/metering/__tests__/investigation-cases.pins";
import {
  SITE_DAY_REFUSAL_REASONS,
  meterEntries,
  resolveEvidencePointer,
  siteDayEvidenceSchema,
  type SiteDayEvidence,
} from "@/lib/metering/site-day-evidence";
import { extKeyPaths, strictProblems } from "@/lib/gui/host/server/contribution-schema";
import { z } from "zod";
import { OPERATION_FAILURE_CODE_VALUES } from "@/lib/types/domain";
import { OPERATION_ENTITY_KIND } from "@/lib/plugins/bundled";
import {
  CONFIRM_BY_LABELS,
  ESCALATE_LABELS,
  FAILURE_WORDS,
  FINDING_LABELS,
  HYPOTHESIS_LABELS,
  REFUSAL_WORDS,
  UNKNOWN_FAILURE_WORDS,
  UNKNOWN_REFUSAL_WORDS,
  ZONE_FALLBACK_NOTE,
} from "../../copy";
import { investigate } from "../../investigator";
import { captureAllCases, type CapturedCase } from "../../investigator/__tests__/case-evidence";
import {
  RESULT_CATEGORIES,
  RESULT_CONFIRM_BY,
  RESULT_ESCALATE_TO,
  RESULT_HYPOTHESES,
} from "../../site-day-result";
import type { Investigation, InvestigationEvidence } from "../../types";
import { OPERATIONS_SURFACE } from "../../surface";
import { InvestigationExt, type InvestigationExtData, type RecordExt } from "../investigation-ext";
import { fitToBudget, readCitation, recordExt } from "../investigation-rows";
import { exampleReadSnapshot, exampleRefusedSnapshot } from "../evidence-examples";
import {
  buildInvestigationModel,
  evidenceShown,
  INVESTIGATION_KEYS,
  UNREADABLE_RECORD,
  RUNNING_NOTES,
  UNREADABLE_RESULT,
  type EvidenceShown,
} from "../investigation-model";

const fmt = createFmt({ locale: "en-GB" });
const VIEW = OPERATIONS_SURFACE.views!.find((v) => v.id === "operations.investigation")!;

let cases: Record<CaseId, CapturedCase>;
beforeAll(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(CASE_NOW);
  cases = await captureAllCases();
});
afterAll(() => vi.useRealTimers());

const MICROGRID = "00000000-0000-4000-8000-0000000000a1";
const OP = "00000000-0000-4000-8000-0000000000c1";

const investigation = (over: Partial<Investigation> = {}): Investigation => ({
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
  ...over,
});

/** A case as the capability returns it once the investigator has answered: the stored records and the result. */
function completed(id: CaseId) {
  const { records, snapshot } = cases[id];
  const evidence: InvestigationEvidence[] = records.map((record) => ({
    id: record.id,
    attemptKey: "00000000-0000-4000-8000-0000000000aa",
    schemaName: "site-day-evidence/1",
    outcome: "read" in record.snapshot.items ? "refused" : "read",
    size: 40_000,
    capturedAt: "2026-11-25T06:00:04Z",
    snapshot: record.snapshot,
  }));
  void snapshot;
  const result = investigate(records);
  return {
    investigation: investigation({ status: "completed", result, resultSize: 900, endedAt: "2026-11-25T06:00:09Z" }),
    evidence: evidence.map(evidenceShown),
    result,
  };
}

const model = (input: Parameters<typeof buildInvestigationModel>[0]) => buildInvestigationModel(input);
const fields = (m: ReturnType<typeof model>) => m.body.sections.flatMap((s) => s.fields);
const field = (m: ReturnType<typeof model>, key: string) => fields(m).find((f) => f.key === key);
const textOf = (v: Value | undefined) => v?.text ?? "";
const everyText = (m: ReturnType<typeof model>) =>
  JSON.stringify([m.title, m.entity, m.links, m.actions, m.body]);

describe("the investigation view's model, from the captured cases", () => {
  it.each(["C01", "C03", "C14", "C16", "C17", "C18", "C23"] as const)("passes the view's strict parse for %s", (id) => {
    const { investigation: inv, evidence } = completed(id);
    const built = model({ investigation: inv, evidence, fmt });
    const parsed = strictParseModel(VIEW, built);
    expect(parsed.ok, JSON.stringify(parsed)).toBe(true);
    // Every section's field keys are unique: the kit keys a field by it.
    for (const section of built.body.sections) {
      const keys = section.fields.map((f) => f.key);
      expect(new Set(keys).size, `${id} ${section.title}: ${keys.join(", ")}`).toBe(keys.length);
    }
    // And every key it emits is declared by name, which a prefix would not need.
    expect(fields(built).every((f) => (INVESTIGATION_KEYS as readonly string[]).includes(f.key))).toBe(true);
  });

  it("shows an escalation with its finding, cause, citation as a plain pointer and next step (C17)", () => {
    const { investigation: inv, evidence, result } = completed("C17");
    const built = model({ investigation: inv, evidence, fmt });
    expect(textOf(field(built, "status")?.value)).toBe("Completed");
    expect(textOf(field(built, "result_outcome")?.value)).toBe("Escalation");
    expect(textOf(field(built, "escalation")?.value)).toBe(ESCALATE_LABELS.field_technician);
    const finding = field(built, "finding_meter_backwards");
    expect(finding?.label).toBe(FINDING_LABELS.meter_backwards);
    // A pointer into record 1, never the record's id.
    expect(textOf(finding?.value)).toMatch(/^Record 1: \/items\/meter_outcomes\/[0-9a-f-]{36}$/);
    expect(everyText(built)).not.toContain(evidence[0].id);
    const cause = field(built, "hypothesis_meter_counter_reset_or_replaced");
    expect(cause?.label).toBe(HYPOTHESIS_LABELS.meter_counter_reset_or_replaced);
    expect(textOf(cause?.value)).toContain(`To confirm: ${CONFIRM_BY_LABELS.field_check}.`);
    expect(textOf(cause?.value)).toContain("Explains: " + FINDING_LABELS.meter_backwards);
    expect(result.hypotheses).toHaveLength(1);
    // A completed investigation offers no Cancel.
    expect(built.actions).toEqual([]);
  });

  it("shows a refused read in the evidence document's words, not as its code (C14)", () => {
    const { investigation: inv, evidence } = completed("C14");
    const built = model({ investigation: inv, evidence, fmt });
    expect(textOf(field(built, "evidence_outcome")?.value)).toBe("Refused");
    expect(textOf(field(built, "evidence_reason")?.value)).toBe(REFUSAL_WORDS.metering_disabled);
    expect(textOf(field(built, "result_outcome")?.value)).toBe("Evidence limited");
    expect(textOf(field(built, "finding_refusal")?.value)).toBe("Record 1: /items/read");
    expect(textOf(field(built, "unavailable")?.value)).toBe("Record 1: /items/read");
    // The stored `from` (status and code) and the reason's own code never reach the page.
    const shown = everyText(built);
    expect(shown).not.toContain("metering_disabled");
    expect(shown).not.toContain("409");
  });

  it("names a read's size and capture time, and the day in the window's zone", () => {
    const { investigation: inv, evidence } = completed("C01");
    const built = model({ investigation: inv, evidence, fmt });
    expect(textOf(field(built, "evidence_size")?.value)).toBe("40,000 bytes");
    expect(field(built, "day")?.value).toMatchObject({ t: "date", v: "2026-09-04" });
    expect(textOf(field(built, "zone")?.value)).toBe("Africa/Kampala");
    expect(field(built, "evidence_captured")?.value).toMatchObject({ t: "datetime", tz: "Africa/Kampala" });
    expect(textOf(field(built, "finding_none")?.value)).toContain("nothing to explain");
    expect(built.title).toBe(`Investigation of ${fmt.date("2026-09-04").text}`);
  });

  it("shows no device name, tenant name or staff id: only what the evidence document allows", () => {
    for (const id of ["C03", "C16", "C17", "C23"] as const) {
      const { investigation: inv, evidence } = completed(id);
      const shown = everyText(model({ investigation: inv, evidence, fmt }));
      expect(shown, id).not.toMatch(/Device \d\d|Unit \d\d|created_by|ended_by|captured_by/);
      // The operation's own id appears only in its entity and its action's params.
      expect(shown.match(new RegExp(OP, "g"))?.length ?? 0, id).toBeLessThanOrEqual(2);
    }
  });

  it("names a read in UTC as a fallback, with the note", () => {
    const { investigation: inv, evidence } = completed("C01");
    const built = model({ investigation: { ...inv, windowTz: "UTC", windowZone: "fallback" }, evidence, fmt });
    expect(textOf(field(built, "zone_note")?.value)).toBe(ZONE_FALLBACK_NOTE);
  });
});

describe("the investigation view's model, for investigations the cases do not reach", () => {
  it("shows a running investigation with Continue and Cancel, no result and nothing captured", () => {
    const built = model({ investigation: investigation(), evidence: [], fmt });
    expect(textOf(field(built, "status")?.value)).toBe("Running");
    expect(textOf(field(built, "evidence_note")?.value)).toBe("Nothing has been captured yet.");
    expect(textOf(field(built, "result_note")?.value)).toBe(RUNNING_NOTES.noResultYet);
    // It has not ended, so it names no end.
    expect(field(built, "ended")).toBeUndefined();
    expect(built.actions).toEqual([
      { action: "operations.continue-investigation", params: { id: MICROGRID, operationId: OP } },
      { action: "operations.cancel-investigation", params: { id: MICROGRID, operationId: OP } },
    ]);
    expect(built.entity).toMatchObject({ kind: OPERATION_ENTITY_KIND, id: OP });
    expect(built.links).toEqual([
      { id: "operations.investigations-list", label: "All investigations", href: `/microgrids/${MICROGRID}/investigations` },
    ]);
    expect(strictParseModel(VIEW, built).ok).toBe(true);
  });

  it("does not mention the assistant for a running investigation that holds a record when the assistant is off: nothing is in progress then", () => {
    const { evidence } = completed("C01");
    const built = model({ investigation: investigation(), evidence, fmt });
    expect(textOf(field(built, "result_note")?.value)).toBe(RUNNING_NOTES.readingsKept);
    expect(textOf(field(built, "result_note")?.value)).not.toMatch(/assistant|in progress/i);
    expect(built.actions).toEqual([
      { action: "operations.continue-investigation", params: { id: MICROGRID, operationId: OP } },
      { action: "operations.cancel-investigation", params: { id: MICROGRID, operationId: OP } },
    ]);
    // With no record the line is the one that says Continue reads the day, assistant or not.
    for (const assistant of [false, true]) {
      expect(textOf(field(model({ investigation: investigation(), evidence: [], fmt, assistant }), "result_note")?.value)).toBe(RUNNING_NOTES.noResultYet);
    }
  });

  it("says of a running investigation that holds a record and no result that the assistant may not have been asked, may be running or may have stopped, with the ways out", () => {
    const { evidence } = completed("C01");
    const built = model({ investigation: investigation(), evidence, fmt, assistant: true });
    expect(textOf(field(built, "result_note")?.value)).toBe(RUNNING_NOTES.assistantPending);
    const note = RUNNING_NOTES.assistantPending;
    expect(note).toMatch(/may not have been asked yet/);
    expect(note).toMatch(/may be in progress or have stopped/);
    expect(note).toMatch(/ask the assistant if it has not been asked/);
    // It does not say a step is running, or tell the person to wait for one.
    expect(note).not.toMatch(/\bwait\b/i);
    expect(note).toMatch(/continue to store the standard result/);
    expect(note).toMatch(/cancel/);
    // The one line about the assistant is the one for a stored record: with none, nothing has been read to hand it.
    expect(RUNNING_NOTES.noResultYet).not.toMatch(/assistant/i);
    expect(RUNNING_NOTES.readingsKept).not.toMatch(/assistant/i);
    expect(RUNNING_NOTES.nothingCaptured).not.toMatch(/assistant/i);
    // It is the value of a key the view already had, so no key and no ext path is added.
    expect(INVESTIGATION_KEYS).toContain("result_note");
    expect(strictParseModel(VIEW, built).ok).toBe(true);
  });

  it("offers Ask the assistant first on a running investigation, and only while the assistant is on", () => {
    const { evidence } = completed("C01");
    const ask = { action: "operations.assist-investigation", params: { id: MICROGRID, operationId: OP } };
    for (const records of [[], evidence]) {
      const on = model({ investigation: investigation(), evidence: records, fmt, assistant: true });
      expect(on.actions.map((a) => a.action)).toEqual([
        "operations.assist-investigation",
        "operations.continue-investigation",
        "operations.cancel-investigation",
      ]);
      expect(on.actions[0]).toEqual(ask);
      const off = model({ investigation: investigation(), evidence: records, fmt });
      expect(off.actions.map((a) => a.action)).toEqual(["operations.continue-investigation", "operations.cancel-investigation"]);
      expect(strictParseModel(VIEW, on).ok).toBe(true);
    }
  });

  it("stops offering Ask the assistant once the investigation has its run or the organization's cap is spent, and keeps Continue and Cancel", () => {
    const { evidence } = completed("C01");
    const kept = ["operations.continue-investigation", "operations.cancel-investigation"];
    // A run exists whatever became of it (stopped, expired, in progress): the database refuses a second (agent_run_exists).
    for (const ask of ["exists", "spent", "unknown"] as const) {
      const built = model({ investigation: investigation(), evidence, fmt, assistant: true, ask });
      expect(built.actions.map((a) => a.action), ask).toEqual(kept);
      expect(strictParseModel(VIEW, built).ok, ask).toBe(true);
    }
    // Said nothing of the run, it is offered, as before this was read.
    expect(model({ investigation: investigation(), evidence, fmt, assistant: true, ask: "none" }).actions[0].action).toBe("operations.assist-investigation");
    // The assistant off keeps it off whatever the record says.
    expect(model({ investigation: investigation(), evidence, fmt, assistant: false, ask: "none" }).actions.map((a) => a.action)).toEqual(kept);
  });

  it("leaves what an assistant reads of the investigation as it was: the run changes the actions and no field, key or ext", () => {
    const { evidence } = completed("C01");
    const base = model({ investigation: investigation(), evidence, fmt, assistant: true });
    for (const ask of ["exists", "spent", "unknown"] as const) {
      const built = model({ investigation: investigation(), evidence, fmt, assistant: true, ask });
      expect(built.body).toEqual(base.body);
      expect(built.ext).toEqual(base.ext);
      expect(built.links).toEqual(base.links);
    }
  });

  it("offers nothing on an ended investigation, assistant or not, and says what became of it for each state", () => {
    const { investigation: done, evidence } = completed("C01");
    for (const assistant of [true, false]) {
      const finished = model({ investigation: done, evidence, fmt, assistant });
      expect(finished.actions).toEqual([]);
      expect(textOf(field(finished, "status")?.value)).toBe("Completed");
      expect(field(finished, "result_outcome")).toBeDefined();

      const failed = model({ investigation: investigation({ status: "failed", failureCode: "access_refused", endedAt: "2026-11-25T06:00:02Z" }), evidence: [], fmt, assistant });
      expect(failed.actions).toEqual([]);
      expect(textOf(field(failed, "status")?.value)).toBe("Failed");

      const cancelled = model({ investigation: investigation({ status: "cancelled", endedAt: "2026-11-25T06:00:02Z" }), evidence, fmt, assistant });
      expect(cancelled.actions).toEqual([]);
      expect(textOf(field(cancelled, "status")?.value)).toBe("Cancelled");
      expect(textOf(field(cancelled, "result_note")?.value)).toBe("None: the investigation ended without a result.");
    }
  });

  it("shows why a failed investigation failed, in words, and offers no Cancel", () => {
    for (const code of OPERATION_FAILURE_CODE_VALUES) {
      const built = model({
        investigation: investigation({ status: "failed", failureCode: code, endedAt: "2026-11-25T06:00:02Z" }),
        evidence: [],
        fmt,
      });
      expect(field(built, "failure")?.value).toMatchObject({ t: "status", v: code });
      expect(textOf(field(built, "failure_note")?.value), code).toBe(FAILURE_WORDS[code]);
      expect(field(built, "ended")?.value, code).toEqual(fmt.datetime("2026-11-25T06:00:02Z", "Africa/Kampala"));
      expect(built.actions).toEqual([]);
      expect(textOf(field(built, "evidence_note")?.value)).toBe("Nothing was captured.");
      expect(textOf(field(built, "result_note")?.value)).toBe("None: the investigation ended without a result.");
      expect(strictParseModel(VIEW, built).ok, code).toBe(true);
    }
  });

  it("shows a cancelled investigation with when it started and ended, no reason, no result and no actions", () => {
    const built = model({ investigation: investigation({ status: "cancelled", endedAt: "2026-11-25T07:15:00Z" }), evidence: [], fmt });
    expect(textOf(field(built, "status")?.value)).toBe("Cancelled");
    // A cancelled investigation has no failure code (operations_failed_has_code), so no reason is shown.
    expect(field(built, "failure")).toBeUndefined();
    expect(field(built, "failure_note")).toBeUndefined();
    expect(built.body.sections[0].fields.map((f) => f.key)).toEqual(["status", "day", "zone", "started", "ended"]);
    expect(field(built, "started")).toEqual({ key: "started", label: "Started", value: fmt.datetime("2026-11-25T06:00:00Z", "Africa/Kampala") });
    expect(field(built, "ended")).toEqual({ key: "ended", label: "Ended", value: fmt.datetime("2026-11-25T07:15:00Z", "Africa/Kampala") });
    expect(textOf(field(built, "evidence_note")?.value)).toBe("Nothing was captured.");
    expect(textOf(field(built, "result_note")?.value)).toBe("None: the investigation ended without a result.");
    expect(built.actions).toEqual([]);
    expect(strictParseModel(VIEW, built).ok).toBe(true);
  });

  it("shows a cancelled investigation's stored record, and still no result and no actions", () => {
    const { evidence } = completed("C14");
    const built = model({ investigation: investigation({ status: "cancelled", endedAt: "2026-11-25T07:15:00Z" }), evidence, fmt });
    expect(textOf(field(built, "status")?.value)).toBe("Cancelled");
    expect(built.body.sections.map((s) => s.title)).toEqual(["Investigation", "Record 1", "Result"]);
    expect(field(built, "evidence_note")).toBeUndefined();
    expect(textOf(field(built, "evidence_outcome")?.value)).toBe("Refused");
    expect(textOf(field(built, "evidence_reason")?.value)).toBe(REFUSAL_WORDS.metering_disabled);
    expect(textOf(field(built, "result_note")?.value)).toBe("None: the investigation ended without a result.");
    expect(field(built, "result_outcome")).toBeUndefined();
    expect(built.actions).toEqual([]);
    expect(strictParseModel(VIEW, built).ok).toBe(true);
  });

  it("names when it started, and when it ended once it has, in the window's zone", () => {
    const createdAt = "2026-11-25T06:00:00Z";
    const running = model({ investigation: investigation(), evidence: [], fmt });
    expect(field(running, "started")?.value).toEqual(fmt.datetime(createdAt, "Africa/Kampala"));
    expect(field(running, "ended")).toBeUndefined();
    // The zone is applied: 06:00 UTC is 09:00 in Kampala.
    expect(textOf(field(running, "started")?.value)).toContain("09:00");
    expect(textOf(field(running, "started")?.value)).not.toBe(fmt.datetime(createdAt, "UTC").text);

    const failed = model({
      investigation: investigation({ status: "failed", failureCode: "access_refused", endedAt: "2026-11-25T06:00:02Z" }),
      evidence: [],
      fmt,
    });
    expect(field(failed, "started")?.value).toEqual(fmt.datetime(createdAt, "Africa/Kampala"));
    expect(field(failed, "ended")?.value).toEqual(fmt.datetime("2026-11-25T06:00:02Z", "Africa/Kampala"));

    // completed() ends in the same minute it starts, so the two texts match; the stored times (v) do not.
    const { investigation: inv, evidence } = completed("C01");
    const done = model({ investigation: inv, evidence, fmt });
    expect(field(done, "started")?.value).toEqual(fmt.datetime(createdAt, "Africa/Kampala"));
    expect(field(done, "ended")?.value).toEqual(fmt.datetime("2026-11-25T06:00:09Z", "Africa/Kampala"));
    expect(field(done, "ended")?.value).toMatchObject({ v: "2026-11-25T06:00:09Z" });
  });

  it("names when it started and ended in UTC for a zone this runtime does not know, and for the fallback zone", () => {
    const unknown = model({
      investigation: investigation({ windowTz: "Mars/Olympus", status: "cancelled", endedAt: "2026-11-25T07:15:00Z" }),
      evidence: [],
      fmt,
    });
    expect(field(unknown, "started")?.value).toEqual(fmt.datetime("2026-11-25T06:00:00Z", "UTC"));
    expect(field(unknown, "ended")?.value).toEqual(fmt.datetime("2026-11-25T07:15:00Z", "UTC"));
    expect(textOf(field(unknown, "started")?.value)).toContain("06:00");
    // The zone field still names the window's zone as it is stored.
    expect(textOf(field(unknown, "zone")?.value)).toBe("Mars/Olympus");

    const fallback = model({
      investigation: investigation({ windowTz: "UTC", windowZone: "fallback", status: "cancelled", endedAt: "2026-11-25T07:15:00Z" }),
      evidence: [],
      fmt,
    });
    expect(field(fallback, "started")?.value).toMatchObject({ t: "datetime", tz: "UTC", v: "2026-11-25T06:00:00Z" });
    expect(field(fallback, "ended")?.value).toMatchObject({ t: "datetime", tz: "UTC", v: "2026-11-25T07:15:00Z" });
    expect(textOf(field(fallback, "zone_note")?.value)).toBe(ZONE_FALLBACK_NOTE);
  });

  it("has words for every failure code, refusal reason, category, cause, role and way to confirm", () => {
    expect(Object.keys(FAILURE_WORDS).sort()).toEqual([...OPERATION_FAILURE_CODE_VALUES].sort());
    expect(Object.keys(REFUSAL_WORDS).sort()).toEqual([...SITE_DAY_REFUSAL_REASONS].sort());
    expect(Object.keys(FINDING_LABELS).sort()).toEqual([...RESULT_CATEGORIES].sort());
    expect(Object.keys(HYPOTHESIS_LABELS).sort()).toEqual([...RESULT_HYPOTHESES].sort());
    expect(Object.keys(ESCALATE_LABELS).sort()).toEqual([...RESULT_ESCALATE_TO].sort());
    expect(Object.keys(CONFIRM_BY_LABELS).sort()).toEqual([...RESULT_CONFIRM_BY].sort());
  });

  it("falls back to a generic line for a code a newer version added, never to the code", () => {
    const failed = model({
      investigation: investigation({ status: "failed", failureCode: "brand_new_code" as never, endedAt: "2026-11-25T06:00:02Z" }),
      evidence: [],
      fmt,
    });
    expect(textOf(field(failed, "failure_note")?.value)).toBe(UNKNOWN_FAILURE_WORDS);
    const refused: EvidenceShown = {
      id: "00000000-0000-4000-8000-0000000000e1",
      outcome: "refused",
      size: 100,
      capturedAt: "2026-11-25T06:00:04Z",
      readable: true,
      refusal: "a_new_reason",
      ext: { state: "unreadable", evidence: "00000000-0000-4000-8000-0000000000e1" },
    };
    const built = model({ investigation: investigation(), evidence: [refused], fmt });
    expect(textOf(field(built, "evidence_reason")?.value)).toBe(UNKNOWN_REFUSAL_WORDS);
    expect(everyText(built)).not.toContain("a_new_reason");
  });

  it("names a record that does not parse as unreadable, and shows nothing of it", () => {
    const stored: InvestigationEvidence = {
      id: "00000000-0000-4000-8000-0000000000e1",
      attemptKey: "00000000-0000-4000-8000-0000000000aa",
      schemaName: "site-day-evidence/1",
      outcome: "read",
      size: 12,
      capturedAt: "2026-11-25T06:00:04Z",
      snapshot: null,
    };
    expect(evidenceShown(stored)).toMatchObject({ readable: false, refusal: null });
    const built = model({ investigation: investigation(), evidence: [evidenceShown(stored)], fmt });
    expect(textOf(field(built, "evidence_reason")?.value)).toBe(UNREADABLE_RECORD);
  });

  it("does not serve a stored result that does not parse as site-day-result/1", () => {
    const built = model({
      investigation: investigation({ status: "completed", result: { schema: "site-day-result/1", outcome: "answered", note: "SECRET-TEXT" }, endedAt: "2026-11-25T06:00:09Z" }),
      evidence: [],
      fmt,
    });
    expect(textOf(field(built, "result_note")?.value)).toBe(UNREADABLE_RESULT);
    expect(everyText(built)).not.toContain("SECRET-TEXT");
  });

  it("takes from a snapshot, for the page, only whether it reads and a refusal's reason", () => {
    const { investigation: _inv, evidence } = completed("C14");
    void _inv;
    expect(evidence[0]).toEqual({
      id: expect.any(String),
      outcome: "refused",
      size: 40_000,
      capturedAt: "2026-11-25T06:00:04Z",
      readable: true,
      refusal: "metering_disabled",
      ext: expect.objectContaining({ state: "stored", evidence: expect.any(String), outcome: "refused" }),
    });
    const read = completed("C01").evidence[0];
    expect(read).toMatchObject({ outcome: "read", readable: true, refusal: null });
    expect(Object.keys(read).sort()).toEqual(["capturedAt", "ext", "id", "outcome", "readable", "refusal", "size"]);
  });
});


// ── The ext: the stored records' items as rows ──────────────────────────────

const extOf = (m: ReturnType<typeof model>): InvestigationExtData => InvestigationExt.parse(m.ext?.data);

describe("reading a citation in the ext (the rules in the header of ../investigation-ext.ts)", () => {
  const DEV = (n: number) => `00000000-0000-4000-8000-${n.toString(16).padStart(12, "0")}`;

  /** A site whose tenant meters are many: `noStart` with no start reading and `backwards` with a counter that ran backwards. */
  function manyMeters(noStart: number, backwards: number) {
    const base = exampleReadSnapshot();
    const readings: Record<string, unknown> = { c: "fact", k: "meter_readings" };
    const outcomes: Record<string, unknown> = { c: "calculated", k: "meter_outcomes" };
    for (let n = 0; n < noStart; n++) {
      readings[DEV(100 + n)] = { component: `meterA${n}`, start: null, end: [287, 5000 + n] };
      outcomes[DEV(100 + n)] = "no_start";
    }
    for (let n = 0; n < backwards; n++) {
      readings[DEV(500 + n)] = { component: `meterB${n}`, start: [215, 9000 + n], end: [287, 100 + n] };
      outcomes[DEV(500 + n)] = "backwards";
    }
    return { ...base, items: { ...base.items, meter_readings: readings, meter_outcomes: outcomes } } as typeof base;
  }

  const EV = "00000000-0000-4000-8000-0000000000e1";
  const extFor = (snapshot: SiteDayEvidence) =>
    extOf(
      model({
        investigation: investigation({ status: "running" }),
        evidence: [
          evidenceShown({
            id: EV,
            attemptKey: "00000000-0000-4000-8000-0000000000aa",
            schemaName: "site-day-evidence/1",
            outcome: "read" in snapshot.items ? "refused" : "read",
            size: 1,
            capturedAt: "2026-11-25T06:00:04Z",
            snapshot,
          }),
        ],
        fmt,
      })
    ).records[0];

  it("reads every citation the investigator writes for a site with more meters than a citation list holds", () => {
    const snapshot = manyMeters(25, 25);
    const result = investigate([{ id: EV, snapshot }]);
    const cites = [
      ...result.findings.flatMap((f) => f.cites),
      ...result.hypotheses.flatMap((h) => [...h.supports, ...h.against]),
      ...result.unavailable.flatMap((u) => u.cites),
    ];
    // The whole items are cited: a list of 25 does not fit in 20.
    expect(cites).toContain(`${EV}#/items/meter_outcomes`);
    expect(cites).toContain(`${EV}#/items/meter_readings`);
    const record = extFor(snapshot);
    for (const cite of cites) {
      const pointer = cite.split("#")[1];
      expect(readCitation(record, pointer), cite).not.toBeUndefined();
      // Whatever the snapshot resolves, the ext reads to the same value; a whole item is compared by the entries it holds.
      if (pointer.split("/").length > 3) expect(readCitation(record, pointer), cite).toEqual(resolveEvidencePointer(snapshot, pointer));
    }
    // The whole outcomes item: one entry per device, the outcomes the snapshot holds.
    const outcomes = readCitation(record, "/items/meter_outcomes") as Record<string, string>;
    expect(Object.keys(outcomes)).toHaveLength(50);
    expect(outcomes[DEV(100)]).toBe("no_start");
    expect(outcomes[DEV(500)]).toBe("backwards");
    const readings = readCitation(record, "/items/meter_readings") as Record<string, { component: string }>;
    expect(Object.keys(readings)).toHaveLength(50);
    expect(readings[DEV(500)].component).toBe("meterB0");
  });

  it("reads a refused read's `from` as the read row's status and code, and not what a row leaves out", () => {
    const withCode = exampleRefusedSnapshot("metering_disabled");
    const record = extFor(withCode);
    const item = (withCode.items as { read: { from: { status: number; code?: string } } }).read;
    expect(readCitation(record, "/items/read/from/status")).toBe(item.from.status);
    expect(readCitation(record, "/items/read/from/status")).toBe(resolveEvidencePointer(withCode, "/items/read/from/status"));
    expect(readCitation(record, "/items/read/from/code")).toBe(resolveEvidencePointer(withCode, "/items/read/from/code"));
    expect(readCitation(record, "/items/read/reason")).toBe(resolveEvidencePointer(withCode, "/items/read/reason"));
    // A flat field is not a place in the stored item, and a row's own markers are not keys of it.
    expect(readCitation(record, "/items/read/status")).toBeUndefined();
    expect(readCitation(record, "/items/read/ptr")).toBeUndefined();
    expect(readCitation(record, "/items/read/row")).toBeUndefined();
  });

  it("reads a field a stored item leaves out as absent, though its row holds null", () => {
    const snapshot = exampleReadSnapshot();
    const record = extFor(snapshot);
    // A readable source has ids and no `reason`; an unreadable one has a `reason` and no ids.
    for (const pointer of ["/items/src_grid/device", "/items/src_grid/reason", "/items/src_pv/reason", "/items/src_pv/device", "/items/timestamps/dropped", "/items/timestamps/reason"]) {
      expect(readCitation(record, pointer), pointer).toEqual(resolveEvidencePointer(snapshot, pointer));
    }
    expect(readCitation(record, "/items/src_grid/reason")).toBeUndefined();
    expect(readCitation(record, "/items/src_pv/device")).toBeUndefined();
    expect(readCitation(record, "/items/src_pv/reason")).toBe("source_not_readable");
  });

  it("reads an after-low-battery gap's deciding pointer as the snapshot holds it, with no value", () => {
    const base = exampleReadSnapshot();
    const items = {
      ...base.items,
      dark_after_lowbat: {
        c: "calculated",
        k: "dark",
        cause: "after_low_battery",
        ranges: [[96, 110]],
        min: 14,
        decidedBy: [{ ptr: "/items/dark_lowbat/ranges/0" }],
      },
    };
    const snapshot = { ...base, items } as typeof base;
    const record = extFor(snapshot);
    const entry = "/items/dark_after_lowbat/decidedBy";
    for (const pointer of [entry, `${entry}/0`, `${entry}/0/ptr`, `${entry}/0/v`, "/items/dark_cut/decidedBy/0/v", "/items/dark_cut/decidedBy/0"]) {
      expect(readCitation(record, pointer), pointer).toEqual(resolveEvidencePointer(snapshot, pointer));
    }
    expect(readCitation(record, `${entry}/0/v`)).toBeUndefined();
    expect(readCitation(record, `${entry}/0`)).toEqual({ ptr: "/items/dark_lowbat/ranges/0" });
    expect(readCitation(record, "/items/dark_cut/decidedBy/0/v")).toBe(0);
  });

  it("does not read what a row implies instead of repeating: an item's c and k and a dark item's cause", () => {
    const snapshot = exampleReadSnapshot();
    const record = extFor(snapshot);
    for (const pointer of ["/items/dark_cut/c", "/items/dark_cut/k", "/items/dark_cut/cause", "/items/src_grid/c", "/items/series/k"]) {
      expect(resolveEvidencePointer(snapshot, pointer), pointer).not.toBeUndefined();
      expect(readCitation(record, pointer), pointer).toBeUndefined();
    }
    // The row that the cause follows from names it by its pointer.
    expect(readCitation(record, "/items/dark_cut")).toMatchObject({ ptr: "/items/dark_cut" });
  });
});

describe("a snapshot the capability's schema accepts, whatever its size", () => {
  const EV = "00000000-0000-4000-8000-0000000000e2";
  const shown = (snapshot: unknown) =>
    evidenceShown({
      id: EV,
      attemptKey: "00000000-0000-4000-8000-0000000000aa",
      schemaName: "site-day-evidence/1",
      outcome: "read",
      size: 1,
      capturedAt: "2026-11-25T06:00:04Z",
      snapshot: snapshot as never,
    });
  const built = (record: ReturnType<typeof shown>) =>
    model({ investigation: investigation({ status: "running" }), evidence: [record], fmt });

  it("shows 200 ranges in one range item, and the page's strict parse passes", () => {
    // The schema caps neither the ranges nor the readings that decided them, only that they line up.
    const snapshot = exampleReadSnapshot();
    const item = snapshot.items.dark_cut;
    if (item?.c !== "calculated") throw new Error("the example has a cut");
    snapshot.items.dark_cut = {
      ...item,
      ranges: Array.from({ length: 200 }, () => [0, 1] as [number, number]),
      min: 200,
      decidedBy: Array.from({ length: 200 }, () => ({ ptr: "/items/series/gridV/227", v: 0 })),
    };
    expect(siteDayEvidenceSchema.safeParse(snapshot).success).toBe(true);
    const record = shown(snapshot);
    expect(record.readable).toBe(true);
    const page = built(record);
    const parsed = strictParseModel(VIEW, page);
    expect(parsed.ok, JSON.stringify(parsed)).toBe(true);
    const data = extOf(page);
    expect(data.records[0]).toMatchObject({ state: "stored", omitted: 0 });
    expect(readCitation(data.records[0], "/items/dark_cut/ranges/199")).toEqual([0, 1]);
  });

  it("shows more sources in an unavailable item than the four a site has, since the schema does not refuse repeats", () => {
    const snapshot = exampleReadSnapshot();
    snapshot.items.dark_cut = { c: "unavailable", k: "dark", cause: "known_cut", reason: "input_unavailable", in: Array(6).fill("src_grid") } as never;
    expect(siteDayEvidenceSchema.safeParse(snapshot).success).toBe(true);
    const parsed = strictParseModel(VIEW, built(shown(snapshot)));
    expect(parsed.ok, JSON.stringify(parsed)).toBe(true);
  });

  it("names a record unreadable, and the page still passes its strict parse, when what it builds is not one the ext holds", () => {
    // A snapshot that passes the schema yet breaks a row's shape cannot be made by the builder; recordExt is the guard for one that can.
    const snapshot = exampleReadSnapshot();
    const bad = { ...snapshot, by: { ...snapshot.by, calc: 0.5 } } as never;
    expect(recordExt(EV, "read", bad)).toEqual({ state: "unreadable", evidence: EV });
    expect(recordExt(EV, "read", snapshot)).toMatchObject({ state: "stored", evidence: EV });
  });
});

describe("the investigation view's ext, from the captured cases", () => {
  it.each(["C01", "C03", "C14", "C16", "C17", "C18", "C23"] as const)("carries rows that parse, under the record's evidence id (%s)", (id) => {
    const { investigation: inv, evidence } = completed(id);
    const built = model({ investigation: inv, evidence, fmt });
    expect(built.ext?.schema).toBe("operations.investigation@1");
    const data = extOf(built);
    expect(data.records.map((r) => r.evidence)).toEqual(evidence.map((e) => e.id));
    expect(data.records.every((r) => r.state === "stored" && r.omitted === 0)).toBe(true);
  });

  it("lets every citation of every case's result be read in the ext, to what resolving it in the snapshot gives", () => {
    let checked = 0;
    let inside = 0;
    for (const id of Object.keys(cases) as CaseId[]) {
      const { investigation: inv, evidence, result } = completed(id);
      const data = extOf(model({ investigation: inv, evidence, fmt }));
      const cites = [
        ...result.findings.flatMap((f) => f.cites),
        ...result.hypotheses.flatMap((h) => [...h.supports, ...h.against]),
        ...result.unavailable.flatMap((u) => u.cites),
      ];
      for (const cite of cites) {
        const [evidenceId, pointer] = cite.split("#");
        const record = data.records.find((r) => r.evidence === evidenceId);
        expect(record, `${id} ${cite}`).toBeDefined();
        const read = readCitation(record!, pointer);
        expect(read, `${id} ${cite}`).not.toBeUndefined();
        // A whole item is a row that does not repeat the stored item's `c` and `k`, so it is read, not compared; any pointer inside one reads the value the snapshot holds.
        if (pointer.split("/").length > 3) {
          expect(read, `${id} ${cite}`).toEqual(resolveEvidencePointer(cases[id].snapshot, pointer));
          inside += 1;
        }
        checked += 1;
      }
    }
    // The cases hold citations of every item shape the result cites.
    expect(checked).toBeGreaterThan(20);
    expect(inside).toBeGreaterThan(5);
  });

  it("shows the evidence of a running investigation that has no result yet", () => {
    const { evidence } = completed("C01");
    const built = model({ investigation: investigation({ status: "running" }), evidence, fmt });
    expect(textOf(field(built, "result_note")?.value)).toBe(RUNNING_NOTES.readingsKept);
    const data = extOf(built);
    expect(data.records).toHaveLength(1);
    expect(data.records[0]).toMatchObject({ state: "stored", outcome: "read" });
    expect(strictParseModel(VIEW, built).ok).toBe(true);
  });

  it("carries no rows for a refused read but its sources and its reason, and nulls where it has no window", () => {
    const { investigation: inv, evidence } = completed("C14");
    const record = extOf(model({ investigation: inv, evidence, fmt })).records[0];
    if (record.state !== "stored") throw new Error("unreadable");
    expect(record.window).toMatchObject({ t0: null, bins: null, res: 5 });
    expect(record.rows.map((r) => r.row).filter((kind) => kind !== "source")).toEqual(["read"]);
    expect(record.rows.find((r) => r.row === "read")).toMatchObject({ reason: "metering_disabled", ptr: "/items/read" });
  });

  it("has a window with the day's start and bins for a read, and flags a zone that fell back to UTC", () => {
    const { evidence } = completed("C01");
    const read = extOf(model({ investigation: investigation(), evidence, fmt })).records[0];
    if (read.state !== "stored") throw new Error("unreadable");
    expect(read.window).toMatchObject({ date: "2026-09-04", zone: "microgrid", zoneFallback: false, res: 5 });
    expect(read.window.bins).toBeGreaterThan(270);
    const fallback = evidenceShown({
      id: evidence[0].id,
      attemptKey: "00000000-0000-4000-8000-0000000000aa",
      schemaName: "site-day-evidence/1",
      outcome: "read",
      size: 1,
      capturedAt: "2026-11-25T06:00:04Z",
      snapshot: exampleReadSnapshot({ tz: "UTC", zone: "fallback" }),
    });
    expect(fallback.ext).toMatchObject({ state: "stored", window: { tz: "UTC", zone: "fallback", zoneFallback: true } });
  });

  it("is built only from what parses: a snapshot that does not is an id and a closed state, none of its content", () => {
    const content = exampleReadSnapshot() as unknown as Record<string, unknown>;
    // Content with a field the schema does not define, and one with a value it does not allow: both fail the strict parse.
    const extra = { ...content, note: "FREE-TEXT-CANARY" };
    const bad = { ...content, items: { ...(content.items as object), summary: { c: "calculated", k: "summary", darkMin: "FREE-TEXT-CANARY" } } };
    for (const snapshot of [extra, bad]) {
      const shown = evidenceShown({
        id: "00000000-0000-4000-8000-0000000000e1",
        attemptKey: "00000000-0000-4000-8000-0000000000aa",
        schemaName: "site-day-evidence/1",
        outcome: "read",
        size: 1,
        capturedAt: "2026-11-25T06:00:04Z",
        snapshot: snapshot as never,
      });
      expect(shown).toMatchObject({ readable: false, refusal: null, ext: { state: "unreadable", evidence: "00000000-0000-4000-8000-0000000000e1" } });
      const built = model({ investigation: investigation(), evidence: [shown], fmt });
      expect(JSON.stringify(built)).not.toContain("FREE-TEXT-CANARY");
      expect(textOf(field(built, "evidence_reason")?.value)).toBe(UNREADABLE_RECORD);
      expect(extOf(built).records).toEqual([{ state: "unreadable", evidence: "00000000-0000-4000-8000-0000000000e1" }]);
    }
  });

  it("copies no staff user id, device name or tenant from a record or an investigation that carries one", () => {
    const { evidence: stored } = completed("C17");
    const canary = "STAFF-USER-CANARY";
    // A record and an investigation as the database rows hold them, with the staff user ids the capability leaves out.
    const withActors = (e: object) => ({ ...e, captured_by: canary, capturedBy: canary });
    const shown = evidenceShown(withActors({ ...stored[0], snapshot: cases.C17.snapshot }) as never);
    const inv = { ...investigation(), created_by: canary, ended_by: canary, createdBy: canary, endedBy: canary };
    const built = model({ investigation: inv as never, evidence: [shown], fmt });
    expect(JSON.stringify(built)).not.toContain(canary);
    const everything = JSON.stringify(built);
    expect(everything).not.toMatch(/created_by|ended_by|captured_by|devices\.name|"name"|Device \d\d|Unit \d\d/);
    // Only ids the evidence document allows: this record's id, device ids and OpenEMS ids, in the ext; the operation's, only in its entity and action.
    expect(JSON.stringify(built.ext)).not.toContain(OP);
  });

  it("holds only closed strings: every string schema of the ext is an enum, a literal or a checked format", () => {
    expect(strictProblems(InvestigationExt)).toEqual([]);
    const bare: string[] = [];
    const seen = new Set<unknown>();
    type Def = { type: string; shape?: Record<string, z.ZodType>; element?: z.ZodType; items?: z.ZodType[]; options?: z.ZodType[]; innerType?: z.ZodType; format?: string; checks?: unknown[] };
    const walk = (schema: z.ZodType, path: string) => {
      if (seen.has(schema)) return;
      seen.add(schema);
      const def = schema._zod.def as unknown as Def;
      if (def.type === "string" && def.format === undefined && !(def.checks && def.checks.length > 0)) bare.push(path);
      for (const [key, child] of Object.entries(def.shape ?? {})) walk(child, `${path}.${key}`);
      for (const child of [def.element, def.innerType, ...(def.items ?? []), ...(def.options ?? [])]) if (child) walk(child, path);
    };
    walk(InvestigationExt, "ext");
    expect(bare).toEqual([]);
  });

  it("names no key a device id could be: every key path is a field name, not data", () => {
    const paths = extKeyPaths(InvestigationExt);
    expect(paths.every((path) => path.split(".").every((token) => /^[A-Za-z][A-Za-z0-9]*$/.test(token)))).toBe(true);
    // Flat rows: a meter is a row with `device`, not a key.
    expect(paths).toContain("records.rows.device");
    expect(paths).toContain("records.evidence");
    // Two checks, not one alternation: the person columns anywhere in a path, and a key called "name" at its end.
    expect(paths.some((path) => /capturedBy|createdBy|endedBy/.test(path))).toBe(false);
    expect(paths.some((path) => /name$/.test(path))).toBe(false);
  });

  it("puts the meters last, one row for each device of the readings and the outcomes together", () => {
    const record = extOf(model({ investigation: investigation(), evidence: [evidenceShown({ id: "00000000-0000-4000-8000-0000000000e1", attemptKey: "00000000-0000-4000-8000-0000000000aa", schemaName: "site-day-evidence/1", outcome: "read", size: 1, capturedAt: "2026-11-25T06:00:04Z", snapshot: exampleReadSnapshot() })], fmt })).records[0];
    if (record.state !== "stored") throw new Error("unreadable");
    const meters = record.rows.filter((r) => r.row === "meter");
    const items = exampleReadSnapshot().items;
    expect(meters.map((m) => m.row === "meter" && m.device)).toEqual(
      meterEntries(items.meter_readings).map(([device]) => device).sort()
    );
    expect(record.rows.slice(-meters.length)).toEqual(meters);
    const d2 = meters.find((m) => m.row === "meter" && m.device.endsWith("d2"));
    expect(d2).toMatchObject({ component: "meter2", start: [215, 182340], end: [287, 1200], outcome: "backwards" });
  });

  it("keeps an outcome that has no readings entry, with no component", () => {
    const base = exampleReadSnapshot();
    const orphan = "00000000-0000-4000-8000-0000000000d9";
    const snapshot = { ...base, items: { ...base.items, meter_outcomes: { ...base.items.meter_outcomes, [orphan]: "no_start" } } };
    const shown = evidenceShown({ id: "00000000-0000-4000-8000-0000000000e1", attemptKey: "00000000-0000-4000-8000-0000000000aa", schemaName: "site-day-evidence/1", outcome: "read", size: 1, capturedAt: "2026-11-25T06:00:04Z", snapshot: snapshot as never });
    if (shown.ext.state !== "stored") throw new Error("unreadable");
    expect(shown.ext.rows.find((r) => r.row === "meter" && r.device === orphan)).toMatchObject({ component: null, start: null, end: null, outcome: "no_start" });
  });
});

describe("fitToBudget", () => {
  const stored = (rows: number, id = "00000000-0000-4000-8000-0000000000e1"): RecordExt => {
    const shown = evidenceShown({ id, attemptKey: "00000000-0000-4000-8000-0000000000aa", schemaName: "site-day-evidence/1", outcome: "read", size: 1, capturedAt: "2026-11-25T06:00:04Z", snapshot: exampleReadSnapshot() });
    if (shown.ext.state !== "stored") throw new Error("unreadable");
    return { ...shown.ext, rows: shown.ext.rows.slice(0, rows) };
  };

  it("keeps a record whole that fits, and says nothing", () => {
    const record = stored(8);
    expect(fitToBudget([record], 1_000_000)).toEqual([record]);
  });

  it("cuts a record to a prefix that fits and counts what it left out", () => {
    const record = stored(14);
    if (record.state !== "stored") throw new Error("unreadable");
    const size = (n: number) => record.rows.slice(0, n).reduce((sum, row) => sum + JSON.stringify(row).length + 1, 0);
    const [cut] = fitToBudget([record], size(5) + 1);
    if (cut.state !== "stored") throw new Error("unreadable");
    expect(cut.rows).toEqual(record.rows.slice(0, 5));
    expect(cut.omitted).toBe(9);
    expect(InvestigationExt.safeParse({ units: extOf(model({ investigation: investigation(), evidence: [], fmt })).units, records: [cut] }).success).toBe(true);
  });

  it("tries a later record against what is left, and leaves one that is only an id as it is", () => {
    const big = stored(14);
    const small = stored(2, "00000000-0000-4000-8000-0000000000e2");
    const unreadable: RecordExt = { state: "unreadable", evidence: "00000000-0000-4000-8000-0000000000e3" };
    if (big.state !== "stored" || small.state !== "stored") throw new Error("unreadable");
    const sizeOf = (rows: typeof big.rows) => rows.reduce((sum, row) => sum + JSON.stringify(row).length + 1, 0);
    // The first five rows are the sources and the carry-in; the next is a series, far longer than the small record.
    // Room for those five and the small record: the big is cut at the series, and what is left holds the small one whole.
    const [a, b, c] = fitToBudget([big, small, unreadable], sizeOf(big.rows.slice(0, 5)) + sizeOf(small.rows));
    expect([a.state === "stored" && a.rows.length, a.state === "stored" && a.omitted, b.state === "stored" && b.omitted, c]).toEqual([5, 9, 0, unreadable]);
  });
});
