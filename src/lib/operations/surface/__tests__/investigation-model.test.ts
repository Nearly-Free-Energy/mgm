/**
 * The investigation view's model (#133 A2-13), built from the evidence of the
 * real captured cases (docs/investigation-cases.md § 2: each is rebuilt as
 * the regeneration test rebuilds it, its snapshot captured and its result
 * written by the deterministic investigator), plus the shapes no case
 * reaches: a running, failed and cancelled investigation, a record that does
 * not parse and a result that does not.
 *
 * What the view may show, and may not: the status, the window, the records
 * (outcome, size, capture time, a refusal's closed reason in words), and the
 * result's findings, causes and limits as plain pointers. Never a device's
 * name, a tenant's, a stored error text or the raw reason code.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createFmt } from "@/lib/gui/fmt";
import type { Value } from "@/lib/gui/contract";
import { strictParseModel } from "@/lib/gui/host/server/parse";
import { CASE_NOW } from "@/lib/metering/__tests__/investigation-cases.capture";
import type { CaseId } from "@/lib/metering/__tests__/investigation-cases.pins";
import { SITE_DAY_REFUSAL_REASONS } from "@/lib/metering/site-day-evidence";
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
import {
  buildInvestigationModel,
  evidenceShown,
  INVESTIGATION_KEYS,
  UNREADABLE_RECORD,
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
    expect(textOf(field(built, "result_note")?.value)).toBe("Not written yet.");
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

  it("shows why a failed investigation failed, in words, and offers no Cancel", () => {
    for (const code of OPERATION_FAILURE_CODE_VALUES) {
      const built = model({
        investigation: investigation({ status: "failed", failureCode: code, endedAt: "2026-11-25T06:00:02Z" }),
        evidence: [],
        fmt,
      });
      expect(field(built, "failure")?.value).toMatchObject({ t: "status", v: code });
      expect(textOf(field(built, "failure_note")?.value), code).toBe(FAILURE_WORDS[code]);
      expect(built.actions).toEqual([]);
      expect(textOf(field(built, "evidence_note")?.value)).toBe("Nothing was captured.");
      expect(textOf(field(built, "result_note")?.value)).toBe("None: the investigation ended without a result.");
      expect(strictParseModel(VIEW, built).ok, code).toBe(true);
    }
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

  it("takes from a snapshot only whether it reads and a refusal's reason", () => {
    const { investigation: _inv, evidence } = completed("C14");
    void _inv;
    expect(evidence[0]).toEqual({
      id: expect.any(String),
      outcome: "refused",
      size: 40_000,
      capturedAt: "2026-11-25T06:00:04Z",
      readable: true,
      refusal: "metering_disabled",
    });
    const read = completed("C01").evidence[0];
    expect(read).toMatchObject({ outcome: "read", readable: true, refusal: null });
    expect(Object.keys(read).sort()).toEqual(["capturedAt", "id", "outcome", "readable", "refusal", "size"]);
  });
});
