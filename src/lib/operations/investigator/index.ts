/**
 * The deterministic investigator (#133 A2-12; A3's second arm): the evidence
 * of one operation in, a `site-day-result/1` document out, by the rules of
 * docs/investigation-evidence.md § 5 and § 7 and docs/investigation-cases.md
 * § 3. A pure function: no clock, no randomness, no model and no database,
 * and it never changes its input.
 *
 * Which evidence it reads. An operation holds at most one successful read
 * and up to three records (E4). With a read, the result is the read's:
 * refused records stored before it were attempts that did not settle the
 * day, and say nothing about it. Without one, the result is the refused
 * records', each cited. Records are taken in evidence-id order, so the result
 * does not depend on the order they are given in. If an operation could hold
 * a second read, revisit: this takes the lowest id.
 *
 * What it accepts. Each record's snapshot is parsed through
 * `siteDayEvidenceSchema` first, as a stored snapshot is only
 * `site-day-evidence/1` once it has been (evidence E7), and a record that
 * does not parse, or whose id is not a uuid, throws `InvalidEvidenceError`
 * naming the record and the first path that failed, never a `TypeError` from
 * deep in a rule; no records at all throws it too, naming no record. A result
 * must cite what is stored, so there is no result to write for evidence that
 * is not a snapshot; a caller holding a
 * `snapshot: null` (`getInvestigation`) fails the investigation instead. The
 * parse also holds each device key to the uuid shape before it becomes a
 * citation token. If the schema ever lets a snapshot through that a rule
 * cannot read, the rules, not this parse, are what to fix.
 *
 * Every citation points into a stored snapshot, built from the snapshot's
 * own keys and indexes, so each resolves; the result function checks it in
 * SQL (`result_citation_invalid`).
 */
import {
  schemaDefect,
  siteDayEvidenceSchema,
  type SiteDayEvidence,
  type SiteDayEvidenceRead,
  type SiteDayEvidenceRefused,
} from "@/lib/metering/site-day-evidence";
import {
  RESULT_CATEGORIES,
  RESULT_HYPOTHESIS_CATEGORY,
  SITE_DAY_RESULT_SCHEMA,
  type ResultOutcome,
  type SiteDayResult,
} from "../site-day-result";
import type { Analysis } from "./analysis";
import { escalationRole } from "./escalation";
import { analyseRead } from "./read-day";
import { analyseRefused } from "./refused-days";

/** One stored evidence record: its id and its snapshot, parsed through `siteDayEvidenceSchema`. */
export type EvidenceRecord = { id: string; snapshot: SiteDayEvidence };

/**
 * Thrown for evidence a result cannot rest on: a record that is not a stored
 * `site-day-evidence/1` snapshot under a uuid id, or no records at all
 * (`evidenceId` is null and `path` is `records`). One class for both, so a
 * step that fails an investigation on it covers every way the evidence can
 * be unusable.
 */
export class InvalidEvidenceError extends Error {
  constructor(
    readonly evidenceId: string | null,
    readonly path: string
  ) {
    super(
      evidenceId === null
        ? `an investigation rests on evidence: no records, at ${path}`
        : `evidence record ${evidenceId} is not a site-day-evidence/1 snapshot, at ${path}`
    );
    this.name = "InvalidEvidenceError";
  }
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** The record with its snapshot parsed; a record that does not parse throws `InvalidEvidenceError`. */
function parsed(record: EvidenceRecord): EvidenceRecord {
  if (typeof record?.id !== "string" || !UUID.test(record.id)) {
    throw new InvalidEvidenceError(String(record?.id), "id");
  }
  const result = siteDayEvidenceSchema.safeParse(record.snapshot);
  if (!result.success) throw new InvalidEvidenceError(record.id, schemaDefect(result.error).path);
  return { id: record.id, snapshot: result.data as SiteDayEvidence };
}

const isRefused = (record: EvidenceRecord): record is { id: string; snapshot: SiteDayEvidenceRefused } =>
  "read" in record.snapshot.items;

export function investigate(records: readonly EvidenceRecord[]): SiteDayResult {
  if (records.length === 0) throw new InvalidEvidenceError(null, "records");
  const sorted = records.map(parsed).sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

  const read = sorted.find((record) => !isRefused(record));
  const used = read ? [read] : sorted;
  const analysis: Analysis = read
    ? analyseRead(read.id, read.snapshot as SiteDayEvidenceRead)
    : analyseRefused(sorted.filter(isRefused));

  // Findings in § 7's order; a hypothesis explains the finding of its code's category.
  const findings = [...analysis.findings].sort(
    (a, b) => RESULT_CATEGORIES.indexOf(a.cat) - RESULT_CATEGORIES.indexOf(b.cat)
  );
  const hypotheses = analysis.hypotheses
    .map((draft) => ({
      ...draft,
      finding: findings.findIndex((f) => f.cat === RESULT_HYPOTHESIS_CATEGORY[draft.code]),
    }))
    .sort((a, b) => a.finding - b.finding);
  const unavailable = analysis.unavailable.map((citation) => ({ cites: [citation] }));

  const commsLoss = hypotheses.find((h) => h.code === "meter_comms_loss");
  const escalateTo = escalationRole({
    categories: new Set(findings.map((f) => f.cat)),
    commsLossContested: (commsLoss?.against.length ?? 0) > 0,
    noDataMin: analysis.noDataMin,
    refusalReasons: analysis.refusalReasons,
  });

  // § 5's outcome: a role escalates; else anything that limits the answer.
  const limited =
    unavailable.length > 0 ||
    hypotheses.some((h) => h.against.length > 0) ||
    used.some((record) => record.snapshot.window.zone === "fallback");
  const outcome: ResultOutcome = escalateTo !== null ? "escalation" : limited ? "evidence_limited" : "answered";

  return { schema: SITE_DAY_RESULT_SCHEMA, outcome, escalateTo, findings, hypotheses, unavailable };
}
