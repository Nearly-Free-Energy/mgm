/**
 * The `site-day-result/1` document (docs/investigation-evidence.md § 5): its
 * closed lists, its schema, and the structural check the write-result step
 * runs before it calls the database. The deterministic investigator
 * (`./investigator`, A2-12) builds values of `SiteDayResult`.
 *
 * The schema is not the authority: `fn_operation_result` (20261126210000)
 * holds the same closed lists, the same pairing of a hypothesis code with the
 * category it explains and the same outcome rule, and also what only the
 * database can see: that each citation names a record of the operation and
 * resolves in it, and the operation's window zone. A result this accepts can
 * still be refused with `result_shape_invalid` or `result_citation_invalid`.
 * `__tests__/site-day-result-sql.test.ts` reads the lists out of the newest
 * migration that defines the shape function and fails when they differ from
 * these, so the two cannot drift. If § 5 gains a key, code or category, that
 * is `site-day-result/2`, in both places.
 *
 * Pure: no clock, no database, no server-only import.
 */
import { z } from "zod";

export const SITE_DAY_RESULT_SCHEMA = "site-day-result/1" as const;

export const RESULT_OUTCOMES = ["answered", "evidence_limited", "escalation"] as const;
export const RESULT_ESCALATE_TO = ["field_technician", "ems_vendor", "mgm_maintainer"] as const;
/** § 7's categories. */
export const RESULT_CATEGORIES = [
  "dark_known_cut",
  "dark_low_battery",
  "no_data",
  "meter_no_reading",
  "meter_backwards",
  "unreadable_timestamps",
  "source_unreadable",
  "meter_unreadable",
  "refusal",
] as const;
export const RESULT_HYPOTHESES = [
  "gateway_or_link_down",
  "meter_comms_loss",
  "meter_counter_reset_or_replaced",
  "gap_from_unreadable_timestamps",
] as const;
export const RESULT_CONFIRM_BY = ["field_check", "ems_vendor", "provider_history"] as const;

export type ResultOutcome = (typeof RESULT_OUTCOMES)[number];
export type ResultRole = (typeof RESULT_ESCALATE_TO)[number];
export type ResultCategory = (typeof RESULT_CATEGORIES)[number];
export type ResultHypothesisCode = (typeof RESULT_HYPOTHESES)[number];

/**
 * The category each hypothesis code may explain (§ 5, § 7): the database
 * refuses a hypothesis whose `finding` is of another category. If § 7 gives a
 * code a second category, change this, the migration's CASE and the test
 * that compares them together.
 */
export const RESULT_HYPOTHESIS_CATEGORY = {
  gateway_or_link_down: "no_data",
  gap_from_unreadable_timestamps: "no_data",
  meter_comms_loss: "meter_no_reading",
  meter_counter_reset_or_replaced: "meter_backwards",
} as const satisfies Record<ResultHypothesisCode, ResultCategory>;

/** § 5: a list holds at most 20 citations and a result at most 120. */
export const RESULT_MAX_LIST = 20;
export const RESULT_MAX_CITATIONS = 120;

/** An evidence id, '#', and a pointer into the snapshot's items of one to five tokens (§ 5). */
export const RESULT_CITATION_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}#\/items(?:\/[A-Za-z0-9_-]{1,64}){1,5}$/;

const citations = (min: number) =>
  z.array(z.string().regex(RESULT_CITATION_RE)).min(min).max(RESULT_MAX_LIST);

const finding = z.strictObject({ cat: z.enum(RESULT_CATEGORIES), cites: citations(1) });
const hypothesis = z.strictObject({
  code: z.enum(RESULT_HYPOTHESES),
  finding: z.number().int().min(0).max(RESULT_CATEGORIES.length - 1),
  supports: citations(1),
  against: citations(0),
  confirmBy: z.enum(RESULT_CONFIRM_BY),
});
const unavailable = z.strictObject({ cites: citations(1) });

export const siteDayResultSchema = z
  .strictObject({
    schema: z.literal(SITE_DAY_RESULT_SCHEMA),
    outcome: z.enum(RESULT_OUTCOMES),
    escalateTo: z.enum(RESULT_ESCALATE_TO).nullable(),
    findings: z.array(finding).max(RESULT_CATEGORIES.length),
    hypotheses: z.array(hypothesis).max(RESULT_HYPOTHESES.length),
    unavailable: z.array(unavailable),
  })
  .superRefine((result, ctx) => {
    const problem = (message: string) => ctx.addIssue({ code: "custom", message });
    if (new Set(result.findings.map((f) => f.cat)).size !== result.findings.length) {
      problem("a category has one finding");
    }
    if (new Set(result.hypotheses.map((h) => h.code)).size !== result.hypotheses.length) {
      problem("a hypothesis code appears once");
    }
    if (result.hypotheses.some((h) => h.finding >= result.findings.length)) {
      problem("a hypothesis explains a finding of the result");
    } else if (
      result.hypotheses.some((h) => result.findings[h.finding].cat !== RESULT_HYPOTHESIS_CATEGORY[h.code])
    ) {
      problem("a hypothesis explains a finding of its own category");
    }
    if ((result.outcome === "escalation") !== (result.escalateTo !== null)) {
      problem("an escalation names a role, and only an escalation does");
    }
    // The database's outcome rule, as far as the result alone shows it: it
    // also reads the operation's window zone, which this cannot.
    if (
      result.outcome === "answered" &&
      (result.unavailable.length > 0 || result.hypotheses.some((h) => h.against.length > 0))
    ) {
      problem("an answer has nothing unavailable and no contested hypothesis");
    }
    const total =
      result.findings.reduce((n, f) => n + f.cites.length, 0) +
      result.hypotheses.reduce((n, h) => n + h.supports.length + h.against.length, 0) +
      result.unavailable.reduce((n, u) => n + u.cites.length, 0);
    if (total > RESULT_MAX_CITATIONS) problem("a result holds at most 120 citations");
  });

export type SiteDayResult = z.infer<typeof siteDayResultSchema>;
export type ResultFinding = z.infer<typeof finding>;
export type ResultHypothesis = z.infer<typeof hypothesis>;
export type ResultUnavailable = z.infer<typeof unavailable>;

/** The reason a result fails the structural check, never a value it holds: a path and zod's issue code. */
export function siteDayResultProblem(result: unknown): string | null {
  const parsed = siteDayResultSchema.safeParse(result);
  if (parsed.success) return null;
  const issue = parsed.error.issues[0];
  const where = issue.path.map((part) => (typeof part === "number" ? "[]" : String(part))).join("/") || "/";
  return `${where} (${issue.code})`;
}
