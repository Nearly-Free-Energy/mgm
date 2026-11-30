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
import { SITE_DAY_REFUSAL_REASONS, meterEntries, resolveEvidencePointer } from "@/lib/metering/site-day-evidence";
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
import { fitToBudget } from "../investigation-rows";
import { exampleReadSnapshot } from "../evidence-examples";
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
  it("shows a running investigation with Cancel, no result and nothing captured", () => {
    const built = model({ investigation: investigation(), evidence: [], fmt });
    expect(textOf(field(built, "status")?.value)).toBe("Running");
    expect(textOf(field(built, "evidence_note")?.value)).toBe("Nothing has been captured yet.");
    expect(textOf(field(built, "result_note")?.value)).toBe("Not written yet.");
    expect(built.actions).toEqual([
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

/**
 * What a citation reads in the ext: the row its pointer names and the value
 * inside it, found the way a reader of the ext would find them (the file
 * header of ../investigation-ext.ts), or undefined when the ext has no such
 * row.
 */
function readInExt(record: RecordExt, pointer: string): unknown {
  if (record.state !== "stored") return undefined;
  const tokens = pointer.slice(1).split("/");
  if (tokens[0] !== "items") return undefined;
  if (tokens[1] === "meter_readings" || tokens[1] === "meter_outcomes") {
    const meter = record.rows.find((row) => row.row === "meter" && row.device === tokens[2]);
    if (!meter || meter.row !== "meter") return undefined;
    if (tokens[1] === "meter_outcomes") return meter.outcome === null ? undefined : meter.outcome;
    if (meter.component === null) return undefined;
    const whole = { component: meter.component, start: meter.start, end: meter.end };
    return tokens.slice(3).reduce<unknown>((at, key) => (at as Record<string, unknown> | undefined)?.[key], whole);
  }
  const series = tokens[1] === "series";
  const row = record.rows.find((r) => "ptr" in r && r.ptr === (series ? `/items/series/${tokens[2]}` : `/items/${tokens[1]}`));
  if (!row) return undefined;
  const rest = tokens.slice(series ? 3 : 2);
  const body: unknown = series ? (row as { values: unknown }).values : row;
  return rest.reduce<unknown>((at, key) => (Array.isArray(at) ? at[Number(key)] : (at as Record<string, unknown> | undefined)?.[key]), body);
}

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
        const read = readInExt(record!, pointer);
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
    expect(textOf(field(built, "result_note")?.value)).toBe("Not written yet.");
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
    expect(paths.some((path) => /capturedBy|createdBy|endedBy|name$/.test(path))).toBe(false);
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
