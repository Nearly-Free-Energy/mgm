/**
 * sync-codes.ts — the closed codes the erpnext-sync job records (RFC #494
 * § 6 item 2; the decisions of 14 December 2026 on #494, item 4).
 *
 * A posting's `last_error_code` and an organization's sync state
 * (`erpnext_sync_state.last_code`) hold one of these, never anything the
 * books said in words. Migration 20261215100000 holds both columns to the
 * same lists by CHECK, and src/lib/erpnext/__tests__/sync-codes.test.ts
 * reads the newest migration's two lists and fails while they and these
 * differ: a new code is a new migration and an entry here, in one commit.
 *
 * What each set means for a posting (./sync-posting.ts):
 *
 *   - TRANSIENT: the books could not be reached or answered a server
 *     error. The posting stays pending and is tried again by the first
 *     run at least 15 minutes after the run that tried it began, the wait
 *     doubling to at most 12 hours, and fails for good after its 8th
 *     attempt (fn_erpnext_settle). The organization stops for that run
 *     (./sync-org.ts), since the books are down for its other postings
 *     too, and its sync state records the code. Exactly isTransient
 *     (./errors.ts).
 *   - ORGANIZATION: the books refused the connection or the integration
 *     user's role, or answered in a form MGM does not read. Usually not one
 *     posting's fault: the organization stops for this run and its sync
 *     state records the code, so one fault of the role or the server does
 *     not block every posting. The posting keeps its attempt and waits as
 *     a TRANSIENT one does, failing after its 8th attempt, because the same
 *     answer can come from one document (a record the role may not read, a
 *     source id two documents carry): a refund would have it claimed first,
 *     and stop the organization, on every run. (`erpnext_not_found`
 *     counts here only when a list or an insert answers it, which means the
 *     doctype or the method is missing; a document read by its name that
 *     is gone is `remote_missing`.)
 *   - HELD: the bill cannot be drafted until the mapping names something
 *     it needs, until the bill has its invoice number, or until the
 *     invoice's customer is posted (`customer_blocked`: its customer posting
 *     is blocked or failed, so it needs a person first; the claim holds it,
 *     D32). The posting waits, attempt refunded, and is taken again when
 *     the mapping's version moves, or, for `invoice_not_issued`, when the
 *     bill is numbered, or, for `customer_blocked`, when the customer is
 *     posted again.
 *   - BLOCKED: this posting needs a person: the books refused the record,
 *     the bill cannot be recorded as it is, or what is in the books is not
 *     what MGM holds. Nothing takes it again until the postings page's
 *     retry action (a later pull request) or a person in the books.
 *   - SKIPPED: a bill with nothing to charge (`invoice_empty`), or one now
 *     issued before the cut-over of which nothing was sent (`before_cutover`,
 *     settled by the claim or by fn_erpnext_begin_create, D33, and taken
 *     again if the cut-over moves back); there is nothing to record.
 */
import { ERPNEXT_ERROR_MESSAGES, type ErpnextErrorCode } from "./errors";
import type { MappingRefusal } from "./mapping";

export const ERPNEXT_CODES = Object.keys(ERPNEXT_ERROR_MESSAGES) as ErpnextErrorCode[];

export const TRANSIENT_CODES = ["erpnext_unreachable", "erpnext_timeout", "erpnext_unavailable"] as const;
export type TransientCode = (typeof TRANSIENT_CODES)[number];

/**
 * What fn_erpnext_settle's `retry` takes: a TRANSIENT code, or `mgm_error`,
 * MGM's own step failing for one posting (a reader or a database function
 * refused). Such a posting waits as a transient one does and fails after its
 * 8th attempt, but the organization goes on with its other postings, since
 * nothing says the books are down (D34).
 */
export const RETRY_CODES = [...TRANSIENT_CODES, "mgm_error"] as const;
export type RetryCode = (typeof RETRY_CODES)[number];

export const ORGANIZATION_CODES = [
  "erpnext_unauthorized",
  "erpnext_url_refused",
  "erpnext_redirected",
  "erpnext_forbidden",
  "erpnext_bad_response",
  "erpnext_not_found",
] as const;
export type OrganizationCode = (typeof ORGANIZATION_CODES)[number];

/** The job's own codes for a posting. */
export const JOB_CODES = [
  "total_mismatch",
  "connection_changed",
  "duplicate_unresolved",
  "remote_cancelled",
  "remote_missing",
  "source_missing",
  "customer_missing",
  "attempts_exhausted",
  "invoice_not_issued",
  "customer_blocked",
  "before_cutover",
  "mgm_error",
] as const;
export type JobCode = (typeof JOB_CODES)[number];

/** Every refusal salesInvoiceFields answers (./mapping.ts). */
export const MAPPING_REFUSALS = [
  "invoice_not_ready",
  "currency_mismatch",
  "cost_center_unmapped",
  "tax_account_unmapped",
  "service_charge_item_unmapped",
  "tier_rate_unknown",
  "invoice_empty",
] as const satisfies readonly MappingRefusal[];

/** Every code a posting may record, in the order the migration lists them. */
export const POSTING_CODES = [...ERPNEXT_CODES, ...JOB_CODES, ...MAPPING_REFUSALS] as const;
export type PostingCode = ErpnextErrorCode | JobCode | MappingRefusal;

export const HELD_CODES = [
  "cost_center_unmapped",
  "tax_account_unmapped",
  "service_charge_item_unmapped",
  "tier_rate_unknown",
  "invoice_not_issued",
  "customer_blocked",
] as const satisfies readonly PostingCode[];
export type HeldCode = (typeof HELD_CODES)[number];

export const SKIPPED_CODES = ["invoice_empty", "before_cutover"] as const satisfies readonly PostingCode[];
export type SkippedCode = (typeof SKIPPED_CODES)[number];

export const BLOCKED_CODES = [
  "erpnext_rejected",
  "invoice_not_ready",
  "currency_mismatch",
  "source_missing",
  "customer_missing",
  "duplicate_unresolved",
  "total_mismatch",
  "remote_cancelled",
  "remote_missing",
  "connection_changed",
] as const satisfies readonly PostingCode[];
export type BlockedCode = (typeof BLOCKED_CODES)[number];

/**
 * What an organization's sync state records about its last run
 * (`erpnext_sync_state.last_code`): null when its part ran to the end, or
 * why it stopped:
 *   - mapping_required: no mapping is saved;
 *   - mapping_invalid: the books cannot use the saved mapping
 *     (checkMapping found something), so no posting was touched;
 *   - source_id_invalid: Customer or Sales Invoice no longer carries
 *     `mgm_source_id` as a unique Data field (checkSourceIdFields), which
 *     no duplicate rests on, so no posting was touched (D35);
 *   - connection_changed: the connection changed since the run read it,
 *     so its secret was not sent;
 *   - stale: the plugin, a mode, the connection or the mapping changed
 *     while the run worked;
 *   - incomplete: the run's time bound or a cap came first; the rest waits
 *     for the next run;
 *   - organization_failed: MGM's own step failed;
 *   - an ORGANIZATION or a TRANSIENT code, from the mapping check or a
 *     posting: the books' answer that stopped it.
 */
export const SYNC_STATE_CODES = [
  "mapping_required",
  "mapping_invalid",
  "source_id_invalid",
  "connection_changed",
  "stale",
  "incomplete",
  "organization_failed",
  ...ERPNEXT_CODES,
] as const;
export type SyncStateCode = (typeof SYNC_STATE_CODES)[number];

export function isOrganizationCode(code: ErpnextErrorCode): code is OrganizationCode {
  return (ORGANIZATION_CODES as readonly string[]).includes(code);
}

export function isHeldCode(code: PostingCode): code is HeldCode {
  return (HELD_CODES as readonly string[]).includes(code);
}

/**
 * The DETAIL codes the job's own database functions raise (migrations
 * 20261215100000 and 20261215110000). No person sees them: they come back to the job's route
 * only, which logs the code and counts the organization failed, so they
 * have no entry in ERPNEXT_REFUSALS (./refusals.ts), whose test reads every
 * code the ERPNext migrations raise and places each in one list or the
 * other.
 */
export const SYNC_DATABASE_CODES = [
  "erpnext_sync_due_arguments",
  "erpnext_sync_begin_arguments",
  "erpnext_enqueue_arguments",
  "erpnext_enqueue_foreign",
  "erpnext_claim_arguments",
  "erpnext_begin_create_arguments",
  "erpnext_record_remote_arguments",
  "erpnext_settle_arguments",
  "erpnext_release_unstarted_arguments",
  "erpnext_customer_missing_arguments",
  "erpnext_create_refused_arguments",
  "erpnext_sync_mark_arguments",
  "erpnext_posting_not_found",
  "erpnext_posting_not_claimed",
  "erpnext_posting_settled",
  "erpnext_posting_unrecorded",
  "erpnext_remote_conflict",
  "erpnext_sync_not_configured",
] as const;
