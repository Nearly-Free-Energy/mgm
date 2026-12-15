/**
 * What the ERPNext pages say about a posting and about the job's last run
 * (RFC #494 § 6.2, § 6.3): fixed copy for every closed code a posting or
 * the sync state may record (POSTING_CODES and SYNC_STATE_CODES in
 * ../sync-codes.ts), never anything the books said in words. A new code
 * fails __tests__/posting-copy.test.ts until it has its words here.
 *
 * Pure: no server-only import, no clock, no I/O.
 */
import { STATUS_MAPS } from "@/lib/gui/status-maps";
import { ERPNEXT_ERROR_MESSAGES } from "../errors";
import { HELD_FOR_CUSTOMER, postingKindOn, type PostingRecord } from "../repository";
import type { PostingCode, SyncStateCode } from "../sync-codes";
import type { PostingStatus } from "../sync-repository";

export const POSTING_CODE_MESSAGES: Readonly<Record<PostingCode, string>> = {
  ...ERPNEXT_ERROR_MESSAGES,
  total_mismatch: "The books' total differs from MGM's bill, so the draft is not trusted.",
  connection_changed: "MGM may have created it in the books the connection named before.",
  duplicate_unresolved: "The books refused it as a duplicate, and MGM could not find the record that holds its id.",
  remote_cancelled:
    "It was cancelled in ERPNext. While it stays cancelled a retry only blocks it again; once it is deleted there, a retry finds it gone.",
  remote_missing: "The books no longer hold the document MGM recorded.",
  source_missing: "Its record is no longer in MGM.",
  customer_missing: "Its customer is no longer in the books.",
  attempts_exhausted: "The books did not answer in 8 tries.",
  invoice_not_issued: "The bill has no invoice number yet.",
  invoice_not_ready: "The bill cannot be recorded as it stands.",
  currency_mismatch: "The bill's currency is not the company's in ERPNext.",
  cost_center_unmapped: "The mapping names no cost centre for its microgrid.",
  tax_account_unmapped: "The bill has tax and the mapping names no tax account.",
  service_charge_item_unmapped: "The bill has a service charge and the mapping names no service charge item.",
  tier_rate_unknown: "A tier's rate could not be read from the bill.",
  invoice_empty: "The bill has nothing to charge.",
  customer_blocked: "Its customer needs attention, so the invoice waits for it.",
  before_cutover: "Its bill is before the cut-over date, so it is not recorded.",
  // No promise of another try: the words also stand for a failed posting, which waits
  // for a person's retry; the pending reason adds when the job tries again.
  mgm_error: "MGM's own step failed for it.",
};

export const SYNC_STOP_MESSAGES: Readonly<Record<SyncStateCode, string>> = {
  ...ERPNEXT_ERROR_MESSAGES,
  mapping_required: "No account mapping is saved.",
  mapping_invalid: "The books cannot take what the mapping names. Test the connection to see what.",
  source_id_invalid:
    "Customer or Sales Invoice in the books no longer has MGM's source id as a unique field. Test the connection to see what.",
  connection_changed: "The connection changed while the run read it.",
  stale: "The selection, connection or mapping changed while the run worked.",
  incomplete: "The run's time ran out; the rest waits for the next run.",
  organization_failed: "MGM's own step failed; the next run tries again.",
};

/** The last-run codes that are not a problem a person must look at. */
export const QUIET_SYNC_CODES: ReadonlySet<SyncStateCode> = new Set(["incomplete", "stale"]);

const statusLabel = (status: PostingStatus) => STATUS_MAPS.erpnextPosting[status]?.label ?? status;

/** The posting's record as the page needs it to explain the posting. */
export type ReasonContext = {
  /** The connection now, or null when none is saved. */
  connection: {
    base_url: string;
    company: string;
    verified: boolean;
    customers_mode: string;
    invoices_mode: string;
    cutover_date: string | null;
  } | null;
  /** For an invoice: its customer posting, if any. */
  customer: { status: PostingStatus; named: boolean } | null;
  /** For an invoice: its bill's issue date, when MGM still holds the bill. */
  issueDate: string | null;
};

/** Whether a create of unknown result went to books other than those the connection names now. */
export function sentToOtherBooks(posting: PostingRecord, connection: ReasonContext["connection"]): boolean {
  if (!connection || posting.remote_name !== null || posting.connection_version === null) return false;
  return posting.create_base_url !== connection.base_url || posting.create_company !== connection.company;
}

const codeMessage = (code: string | null): string | null =>
  code !== null && Object.hasOwn(POSTING_CODE_MESSAGES, code) ? POSTING_CODE_MESSAGES[code as PostingCode] : null;

/** "HH:MM UTC" of an ISO time. */
export const utcTime = (iso: string) => `${new Date(iso).toISOString().slice(11, 16)} UTC`;

/**
 * Why a posting is where it is, in one or two sentences: its status's
 * meaning, its code's words, and what it waits for.
 */
export function postingReason(posting: PostingRecord, ctx: ReasonContext, now: Date): string {
  const code = codeMessage(posting.last_error_code);
  const invoice = posting.kind === "sales_invoice";
  const kindOff = ctx.connection !== null && !postingKindOn(posting.kind, ctx.connection);
  // A blocked or failed posting of a kind that is off offers no Retry now, since
  // fn_erpnext_retry_posting refuses it (erpnext_retry_mode_off); its reason says why (ADR-012 D38).
  const retryWhenOn = !kindOff
    ? ""
    : invoice
      ? " Invoices are off; it can be retried once they are on again."
      : " Customers are off; it can be retried once they are on again.";
  switch (posting.status) {
    case "pending":
    case "held": {
      if (kindOff) return invoice ? "Invoices are off; it waits until they are on." : "Customers are off; it waits until they are on.";
      if (ctx.connection && !ctx.connection.verified) return "Waits for the connection to pass its test.";
      if (invoice && ctx.issueDate !== null && (ctx.connection?.cutover_date == null || ctx.issueDate < ctx.connection.cutover_date)) {
        // Skipped by the claim only when nothing of it was sent; otherwise the job
        // looks for it in the books first (fn_erpnext_posting_due, ADR-012 D33).
        return posting.remote_name === null && posting.connection_version === null
          ? "Its bill is before the cut-over date; the next run skips it."
          : "Its bill is before the cut-over date, but it was sent to ERPNext; the next run looks for it there first.";
      }
      if (invoice && (ctx.customer?.status === "blocked" || ctx.customer?.status === "failed")) {
        // Held customer_blocked, or about to be (ADR-012 D32).
        return "Its customer needs attention. Retry the customer; this invoice goes on by itself once the customer is recorded.";
      }
      if (invoice && !(ctx.customer?.status === "posted" && ctx.customer.named)) {
        return `Waiting for its customer (${ctx.customer ? statusLabel(ctx.customer.status).toLowerCase() : "not listed yet"}).`;
      }
      if (posting.status === "held") {
        // Held for its customer, which is recorded by now: fn_erpnext_posting_due makes it
        // due, and the next claim takes it (ADR-012 D32), whatever the mapping does.
        if (posting.last_error_code === HELD_FOR_CUSTOMER) return "Its customer is recorded; the next run, within 15 minutes, drafts it.";
        const until = posting.last_error_code === "invoice_not_issued" ? "the bill is numbered" : "the mapping changes";
        return `${code ?? "Held."} Waits until ${until}.`;
      }
      if (posting.next_retry_at && new Date(posting.next_retry_at) > now) {
        return `${code ? `${code} ` : ""}Trying again after ${utcTime(posting.next_retry_at)}.`;
      }
      return "Waiting for the next run, within 15 minutes.";
    }
    case "drafted":
      return "A draft in ERPNext. A person submits it there.";
    case "posted":
      return invoice ? "Submitted in ERPNext." : "Recorded in ERPNext.";
    case "skipped":
      if (posting.last_error_code === "before_cutover") {
        return ctx.issueDate !== null
          ? `Its bill is before the cut-over date; not recorded. Moving the cut-over to ${ctx.issueDate} or earlier records it.`
          : "Its bill is before the cut-over date; not recorded. Moving the cut-over earlier records it.";
      }
      return "Nothing to charge; not recorded.";
    case "blocked":
      if (sentToOtherBooks(posting, ctx.connection)) {
        return `${code ?? ""} Point the connection back to those books to retry it.${retryWhenOn}`.trim();
      }
      return `${code ?? "Needs attention."}${retryWhenOn}`;
    case "failed":
      return `${
        posting.last_error_code === "attempts_exhausted" || code === null
          ? "The books did not answer in 8 tries."
          : `${code} Tried 8 times.`
      }${retryWhenOn}`;
  }
}
