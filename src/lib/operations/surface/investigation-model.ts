/**
 * investigation-model.ts — one stored investigation, as a `record` view
 * model (`operations.investigation`, #133 A2-13; ADR-007 decision 9).
 *
 * Pure: no server-only import, no clock, no I/O. Every string a renderer
 * shows is built here, and every one is either a Value from the format
 * primitives, a status from STATUS_MAPS, or a fixed line chosen by a closed
 * code (../copy.ts). What a stored record held but this view must not show
 * is never read: not the capturer or the operation's actors (the capability
 * leaves them in the database), not a device's name, a tenant, or any
 * message text. A snapshot holds none (evidence E7), and the view reads only
 * its refusal's closed reason.
 *
 * It serves what is stored and reads nothing live: the operation, the
 * records (`snapshot` parsed through `siteDayEvidenceSchema`; one that does
 * not parse is named as unreadable, never served raw) and the result, parsed
 * through `siteDayResultSchema`. A citation is shown as a plain pointer
 * ("Record 1: /items/dark_lowbat"): the page has no anchor for an item to
 * link to, so it is text, and a record is named by its place in the list,
 * never by its id.
 *
 * The model also carries an ext, `operations.investigation@1`
 * (./investigation-ext.ts): what each citation points at, as flat rows of
 * the stored snapshots' items under each record's evidence id, so that a
 * reader that writes citations sees the value behind each one. No renderer
 * reads it yet: the page draws the sections above, and a GUI with no
 * renderer for the view ignores an ext (pickRenderer in
 * src/lib/gui/host/shared/pick-renderer.ts). The view is marked for an
 * assistant (A3-5) and this ext is what that mark pins, with the keys below
 * (ADR-007 decision 8): src/lib/gui/assistant-reads.ts. A key or ext path
 * added here refuses the mark until the entry names it.
 *
 * Row shape, from the worst case measured in
 * __tests__/investigation-size.test.ts. A snapshot is at most 128 KiB
 * stored (evidence § 8) and the rows are its items, so the largest one
 * comes to 132,247 characters of ext and 145,296 of answer with the longest
 * result, against the host's cap of 200,000; the one read and two refusals an
 * operation can store fit whole. So rows carry the snapshot's items whole
 * and not a pointer per step (the value behind a citation is the one thing a
 * model cannot otherwise look up), with two choices that keep them about the
 * stored size: the evidence id sits once on the record that holds its rows
 * and not on each row, and the meters, the one part that grows with a site,
 * are one row each, readings and outcome together, with no pointer of their
 * own (the device id is the pointer's last token). A row for a meter's
 * readings and another for its outcome, each with the evidence id and a
 * pointer of its own, was about twice the stored size (about 385 bytes a
 * meter against 190), which cannot hold a 500-meter site with its series.
 * What would still not fit, more records at their largest than an
 * operation can hold, is cut from the end of a record, meters first, and
 * counted in the record's `omitted` (fitToBudget in ./investigation-rows.ts):
 * never dropped silently and never an error. If a stored snapshot can grow
 * past what the measurement builds, or the cap or the rest of the answer
 * does, that test fails before this does.
 */
import { OPERATION_ENTITY_KIND } from "@/lib/plugins/bundled";
import type { LinkRef } from "@/lib/gui/contract";
import type { Fmt, LoadedModel } from "@/lib/gui/surface";
import type { OperationEvidenceOutcome } from "@/lib/types/domain";
import { isSupportedTimezone } from "@/lib/validation/timezone";
import {
  CONFIRM_BY_LABELS,
  ESCALATE_LABELS,
  FAILURE_WORDS,
  FINDING_LABELS,
  HYPOTHESIS_LABELS,
  OUTCOME_NOTES,
  REFUSAL_WORDS,
  UNKNOWN_FAILURE_WORDS,
  UNKNOWN_REFUSAL_WORDS,
  ZONE_FALLBACK_NOTE,
  wordsFor,
} from "../copy";
import { RESULT_CATEGORIES, RESULT_HYPOTHESES, siteDayResultSchema, type SiteDayResult } from "../site-day-result";
import type { AskState } from "../assistant-run";
import type { Investigation, InvestigationEvidence } from "../types";
import { INVESTIGATION_EXT_SCHEMA, type RecordExt } from "./investigation-ext";
import { investigationExt, readableSnapshot, recordExt } from "./investigation-rows";
import {
  ASSIST_INVESTIGATION_ACTION,
  CANCEL_INVESTIGATION_ACTION,
  CONTINUE_INVESTIGATION_ACTION,
  INVESTIGATIONS_LINK,
  investigationHref,
  investigationsHref,
} from "./names";

/**
 * Every field key the view emits. A section's keys are unique (the kit keys
 * a field by it), and a result holds at most one finding of a category and
 * one hypothesis of a code (evidence § 5), so each is keyed by its code,
 * from the document's closed lists; the entries that limit the answer are
 * one field. Written out, not a prefix: a view an assistant may read names
 * its keys (contribution-schema.ts).
 */
export const INVESTIGATION_KEYS = [
  "status",
  "failure",
  "failure_note",
  "day",
  "zone",
  "zone_note",
  "started",
  "ended",
  "evidence_note",
  "evidence_outcome",
  "evidence_reason",
  "evidence_size",
  "evidence_captured",
  "result_note",
  "result_outcome",
  "escalation",
  "finding_none",
  ...RESULT_CATEGORIES.map((category) => `finding_${category}`),
  ...RESULT_HYPOTHESES.map((code) => `hypothesis_${code}`),
  "unavailable",
] as const;

type Section = LoadedModel<"record">["body"]["sections"][number];
type Field = Section["fields"][number];

export const UNREADABLE_RECORD = "This record could not be read as site-day evidence, so nothing in it is shown.";
export const UNREADABLE_RESULT = "The stored result could not be read as a site-day result, so it is not shown.";

/** The zone to show times in: the window's own, or UTC for one this installation cannot format. */
export const zoneOf = (tz: string) => (isSupportedTimezone(tz) ? tz : "UTC");

/** A citation as a plain pointer: the record's place in the list and the path inside it. */
function pointer(cite: string, ordinals: ReadonlyMap<string, number>): string {
  const hash = cite.indexOf("#");
  const ordinal = ordinals.get(cite.slice(0, hash).toLowerCase());
  return `${ordinal === undefined ? "A record not in this investigation" : `Record ${ordinal}`}: ${cite.slice(hash + 1)}`;
}

const pointers = (cites: readonly string[], ordinals: ReadonlyMap<string, number>) =>
  cites.map((cite) => pointer(cite, ordinals)).join("; ");

/**
 * What the view takes of a stored record, and all it takes: the record's id
 * (to order citations by), its outcome, size and capture time, whether it
 * reads as site-day evidence, for a refused read the closed reason, and the
 * record's ext entry (`ext`, ./investigation-rows.ts), the one place a
 * snapshot's figures, device ids and edge and component ids leave it. The
 * page's own fields show none of them. A citation's path is shown as
 * written, though, and for a meter it ends in the device's id
 * (`/items/meter_outcomes/<id>`), which ADR-007 decision 6 allows in what a
 * model receives (a device id, never `devices.name`). If that boundary comes
 * to refuse device ids, strip the id from `pointer` above and the device ids
 * from the ext.
 */
export type EvidenceShown = {
  id: string;
  outcome: OperationEvidenceOutcome;
  size: number;
  capturedAt: string;
  /** False when the stored content did not parse as `site-day-evidence/1`. */
  readable: boolean;
  /** The refused read's closed reason; null for a read, or a record that does not parse. */
  refusal: string | null;
  /** What the record's snapshot holds, as ext rows; only an id for a record that does not parse. */
  ext: RecordExt;
};

/**
 * The record as the view shows it. The capability hands over `snapshot`
 * already parsed (toEvidence in ../reader.ts), and it is parsed again here,
 * so a snapshot that does not parse is unreadable whoever built the record:
 * the ext is never built from a value this has not checked. If a snapshot
 * ever becomes expensive to parse twice (it is at most 128 KiB), have the
 * reader mark what it parsed rather than skip this.
 */
export function evidenceShown(record: InvestigationEvidence): EvidenceShown {
  const snapshot = readableSnapshot(record.snapshot);
  // A snapshot the ext cannot carry (recordExt) is shown as unreadable too, so the page renders whatever is stored.
  const ext: RecordExt =
    snapshot === null ? { state: "unreadable", evidence: record.id } : recordExt(record.id, record.outcome, snapshot);
  const readable = ext.state === "stored";
  const refusal = readable && snapshot !== null && "read" in snapshot.items ? snapshot.items.read.reason : null;
  return {
    id: record.id,
    outcome: record.outcome,
    size: record.size,
    capturedAt: record.capturedAt,
    readable,
    refusal,
    ext,
  };
}

function evidenceSection(record: EvidenceShown, ordinal: number, tz: string, fmt: Fmt): Section {
  const fields: Field[] = [
    { key: "evidence_outcome", label: "Outcome", value: fmt.status("evidenceOutcome", record.outcome) },
  ];
  if (!record.readable) {
    fields.push({ key: "evidence_reason", label: "Note", value: fmt.text(UNREADABLE_RECORD) });
  } else if (record.refusal !== null) {
    // A refused read: its closed reason, in the evidence document's words.
    fields.push({
      key: "evidence_reason",
      label: "Why it was refused",
      value: fmt.text(wordsFor(REFUSAL_WORDS, record.refusal, UNKNOWN_REFUSAL_WORDS)),
    });
  }
  fields.push(
    { key: "evidence_size", label: "Size", value: fmt.number(record.size, "bytes") },
    { key: "evidence_captured", label: "Captured", value: fmt.datetime(record.capturedAt, tz) }
  );
  return { title: `Record ${ordinal}`, fields };
}

function resultSections(result: SiteDayResult, ordinals: ReadonlyMap<string, number>, fmt: Fmt): Section[] {
  const head: Field[] = [
    { key: "result_outcome", label: "Outcome", value: fmt.status("investigationOutcome", result.outcome) },
    { key: "result_note", label: "What it means", value: fmt.text(OUTCOME_NOTES[result.outcome]) },
  ];
  if (result.escalateTo !== null) {
    head.push({ key: "escalation", label: "Next step", value: fmt.text(ESCALATE_LABELS[result.escalateTo]) });
  }
  const sections: Section[] = [{ title: "Result", fields: head }];

  sections.push({
    title: "Findings",
    fields:
      result.findings.length === 0
        ? [{ key: "finding_none", label: "None", value: fmt.text("The stored readings show nothing to explain.") }]
        : result.findings.map((finding) => ({
            key: `finding_${finding.cat}`,
            label: FINDING_LABELS[finding.cat],
            value: fmt.text(pointers(finding.cites, ordinals)),
          })),
  });

  if (result.hypotheses.length > 0) {
    sections.push({
      title: "Possible causes",
      fields: result.hypotheses.map((hypothesis) => {
        const explains = FINDING_LABELS[result.findings[hypothesis.finding].cat];
        const against =
          hypothesis.against.length > 0 ? ` Contradicted by ${pointers(hypothesis.against, ordinals)}.` : "";
        return {
          key: `hypothesis_${hypothesis.code}`,
          label: HYPOTHESIS_LABELS[hypothesis.code],
          value: fmt.text(
            `Explains: ${explains}. Supported by ${pointers(hypothesis.supports, ordinals)}.${against} ` +
              `To confirm: ${CONFIRM_BY_LABELS[hypothesis.confirmBy]}.`
          ),
        };
      }),
    });
  }

  if (result.unavailable.length > 0) {
    sections.push({
      title: "What limits the answer",
      fields: [
        {
          key: "unavailable",
          label: "Not available",
          value: fmt.text(pointers(result.unavailable.flatMap((entry) => entry.cites), ordinals)),
        },
      ],
    });
  }
  return sections;
}

/**
 * What the page says of a running investigation that holds no result, by what
 * is stored (#133 A3-8). Fixed lines, so the progress of an assisted run
 * needs no new key: they are the values of `evidence_note` and `result_note`,
 * which the view already has, and a reader that pins keys is unaffected.
 *
 * With no record, nothing has been read: Continue reads the day. With a
 * record and no result and the assistant plugin off, no assistant step can be
 * running or can have stopped: the record is left by a start or a continue
 * that failed after its capture, and the line says only that the readings are
 * kept. With a record and no result and the assistant on, the state alone
 * cannot say which of three things holds: the assistant has not been asked
 * yet (a start that asked for it, a plain start or a Continue that captured
 * answers before any run is reserved), its step is in progress (the step runs
 * inside one request of the person's session and leaves nothing to show while
 * it runs), or it stopped before it wrote a result (a limit, a cancelled
 * request, a refusal). All three leave the investigation running with its
 * record, and the page says so in one line with the way out of each, rather
 * than guess or claim that a step is running. What the run record knows is the
 * section `operations.investigation-run`, which an assistant does not read, so
 * this line keeps naming all three.
 */
export const RUNNING_NOTES = {
  nothingCaptured: "Nothing has been captured yet.",
  noResultYet: "Not written yet. Continue reads the day and stores the standard result, or cancel.",
  readingsKept: "Not written yet. The day's readings are kept. Continue stores the standard result, or cancel.",
  assistantPending:
    "Not written yet. The day's readings are kept. The assistant may not have been asked yet, or its step may be in progress or have stopped before writing a result: ask the assistant if it has not been asked, or continue to store the standard result, or cancel.",
} as const;

export function buildInvestigationModel({
  investigation: inv,
  evidence,
  fmt,
  assistant = false,
  ask = "none",
}: {
  investigation: Investigation;
  /** Oldest first, as `getInvestigation` returns them (evidenceShown). */
  evidence: readonly EvidenceShown[];
  fmt: Fmt;
  /**
   * Whether the assistant plugin is on for the organization, so that a
   * running investigation offers Ask the assistant. The loader asks the
   * gate (./investigation.ts); a model built without it never offers it.
   */
  assistant?: boolean;
  /**
   * What the run record says about asking (../assistant-run.ts), read by the
   * loader: Ask the assistant is offered only with the assistant on and
   * `none`. The default is `none`, so a model built without a run record
   * offers it as before.
   */
  ask?: AskState;
}): LoadedModel<"record"> {
  const tz = zoneOf(inv.windowTz);
  const title = `Investigation of ${fmt.date(inv.windowDate).text}`;
  const ordinals = new Map(evidence.map((record, index) => [record.id.toLowerCase(), index + 1] as const));

  const summary: Field[] = [{ key: "status", label: "Status", value: fmt.status("investigationStatus", inv.status) }];
  if (inv.failureCode !== null) {
    summary.push(
      { key: "failure", label: "Why it failed", value: fmt.status("investigationFailure", inv.failureCode) },
      {
        key: "failure_note",
        label: "What happened",
        value: fmt.text(wordsFor(FAILURE_WORDS, inv.failureCode, UNKNOWN_FAILURE_WORDS)),
      }
    );
  }
  summary.push(
    { key: "day", label: "Day", value: fmt.date(inv.windowDate) },
    { key: "zone", label: "Time zone", value: fmt.text(inv.windowTz) }
  );
  if (inv.windowZone === "fallback") {
    summary.push({ key: "zone_note", label: "Time zone note", value: fmt.text(ZONE_FALLBACK_NOTE) });
  }
  summary.push({ key: "started", label: "Started", value: fmt.datetime(inv.createdAt, tz) });
  if (inv.endedAt !== null) summary.push({ key: "ended", label: "Ended", value: fmt.datetime(inv.endedAt, tz) });

  const sections: Section[] = [{ title: "Investigation", fields: summary }];
  if (evidence.length === 0) {
    sections.push({
      title: "Evidence",
      fields: [
        {
          key: "evidence_note",
          label: "Records",
          value: fmt.text(inv.status === "running" ? RUNNING_NOTES.nothingCaptured : "Nothing was captured."),
        },
      ],
    });
  } else {
    evidence.forEach((record, index) => sections.push(evidenceSection(record, index + 1, tz, fmt)));
  }

  if (inv.status === "completed") {
    const parsed = siteDayResultSchema.safeParse(inv.result);
    if (parsed.success) sections.push(...resultSections(parsed.data, ordinals, fmt));
    else sections.push({ title: "Result", fields: [{ key: "result_note", label: "Result", value: fmt.text(UNREADABLE_RESULT) }] });
  } else {
    const note =
      inv.status !== "running"
        ? "None: the investigation ended without a result."
        : evidence.length === 0
          ? RUNNING_NOTES.noResultYet
          : assistant
            ? RUNNING_NOTES.assistantPending
            : RUNNING_NOTES.readingsKept;
    sections.push({ title: "Result", fields: [{ key: "result_note", label: "Result", value: fmt.text(note) }] });
  }

  const back: LinkRef = { id: INVESTIGATIONS_LINK, label: "All investigations", href: investigationsHref(inv.microgridId) };
  return {
    title,
    entity: { kind: OPERATION_ENTITY_KIND, id: inv.id, label: title, href: investigationHref(inv.microgridId, inv.id) },
    links: [back],
    ext: { schema: INVESTIGATION_EXT_SCHEMA, data: investigationExt(evidence.map((record) => record.ext)) },
    // Only a running investigation can be continued or cancelled; the routes
    // refuse an ended one (409 operation_not_running) and the host shows the
    // actions for the person's role and the plugin's state. Asking the
    // assistant is offered first, and only while the assistant plugin is on
    // and the investigation has no run and the organization's cap has room
    // (`ask`, from the run record, ../assistant-run.ts): the database refuses
    // a second run (409 `agent_run_exists`) and one past the cap (409
    // `agent_run_cap_reached`), and the page no longer offers what it would
    // refuse. Continue stays, so a run that stopped is finished with the
    // standard result; the run itself is the section under the page
    // (./investigation-run-model.ts).
    actions:
      inv.status === "running"
        ? [
            ...(assistant && ask === "none" ? [{ action: ASSIST_INVESTIGATION_ACTION.id, params: { id: inv.microgridId, operationId: inv.id } }] : []),
            { action: CONTINUE_INVESTIGATION_ACTION.id, params: { id: inv.microgridId, operationId: inv.id } },
            { action: CANCEL_INVESTIGATION_ACTION.id, params: { id: inv.microgridId, operationId: inv.id } },
          ]
        : [],
    body: { sections },
  };
}
