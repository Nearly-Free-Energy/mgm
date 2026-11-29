/**
 * A structural check of a `site-day-result/1` document
 * (docs/investigation-evidence.md § 5), run by the write-result step before
 * it calls the database.
 *
 * No result schema existed in the codebase when this step was written (the
 * deterministic investigator that produces results is A2-12), so this is the
 * minimal one: the closed keys and lists of § 5, the citation grammar and the
 * caps, which keeps an obviously malformed result from a round trip. It is
 * NOT the authority: `fn_operation_result` (20261126210000) holds the same
 * closed lists and also the outcome rule, which category each hypothesis code
 * may explain, that every finding cites an item, and that each citation
 * resolves within the operation's evidence; the database decides, and a
 * result this accepts can still be refused with `result_shape_invalid` or
 * `result_citation_invalid`. When A2-12 adds the investigator's own result
 * type and schema, this file is replaced by it, and the lists below are
 * compared with the migration's by that PR's tests. If § 5 gains a key, code
 * or category, that is `site-day-result/2`, in both places.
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

/** § 5: a list holds at most 20 citations and a result at most 120. */
export const RESULT_MAX_LIST = 20;
export const RESULT_MAX_CITATIONS = 120;

/** An evidence id, '#', and a pointer into the snapshot's items of one to five tokens (§ 5). */
const CITATION_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}#\/items(?:\/[A-Za-z0-9_-]{1,64}){1,5}$/;

const citations = (min: number) =>
  z.array(z.string().regex(CITATION_RE)).min(min).max(RESULT_MAX_LIST);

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
    }
    const total =
      result.findings.reduce((n, f) => n + f.cites.length, 0) +
      result.hypotheses.reduce((n, h) => n + h.supports.length + h.against.length, 0) +
      result.unavailable.reduce((n, u) => n + u.cites.length, 0);
    if (total > RESULT_MAX_CITATIONS) problem("a result holds at most 120 citations");
  });

export type SiteDayResult = z.infer<typeof siteDayResultSchema>;

/** The reason a result fails the structural check, never a value it holds: a path and zod's issue code. */
export function siteDayResultProblem(result: unknown): string | null {
  const parsed = siteDayResultSchema.safeParse(result);
  if (parsed.success) return null;
  const issue = parsed.error.issues[0];
  const where = issue.path.map((part) => (typeof part === "number" ? "[]" : String(part))).join("/") || "/";
  return `${where} (${issue.code})`;
}
