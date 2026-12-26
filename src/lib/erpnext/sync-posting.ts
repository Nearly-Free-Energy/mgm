/**
 * sync-posting.ts — one posting of the erpnext-sync job (RFC #494 § 5.3,
 * § 7; § 14 amendments 2, 3 and 5; the decisions of 14 December 2026 on
 * #494, item 4).
 *
 * A posting is recorded so that a run cut off at any point makes no
 * duplicate and loses no document (§ 5.3):
 *
 *   1. A posting whose document's name is already recorded is never created
 *      again: the document is read back by its name, and if it is gone the
 *      posting is blocked (`remote_missing`).
 *   2. Otherwise the books are asked first for a document carrying the
 *      posting's source id (findBySourceId), and one found is adopted.
 *   3. Only then is the document created, as a draft: the database is told
 *      first (fn_erpnext_begin_create, which records the connection version
 *      the create goes through and the address and company it is sent to,
 *      and answers `stale` if anything changed since the claim), and the name the books gave is recorded at once
 *      (fn_erpnext_record_remote, which locks the connection row FOR SHARE,
 *      so its address and company cannot change while the name is
 *      written). A create the books refuse as a duplicate is looked for
 *      again and adopted.
 *   4. An invoice's draft is checked against the bill (totalsAgree) after
 *      its name is recorded, so a draft that disagrees is blocked with the
 *      name kept (`total_mismatch`), never left untracked in the books.
 *
 * Nothing is ever submitted: invoices are drafts in `draft` mode, and
 * posting them comes with receipts (§ 14 amendment 1). The client this
 * module is handed has no submit (SyncClient), and its test checks that
 * none is called.
 *
 * A customer is changed in the books only as customerUpdate says (§ 14
 * amendment 2: only a customer carrying this tenant's source id), and its
 * contact details go there only when the mapping turns them on (amendment
 * 3). Customers are refreshed when one of their invoices is created
 * (decision D5 on #494's PR 4); a failed refresh is counted and does not
 * stop the invoice.
 *
 * What the books said leaves this module only as a closed code
 * (./sync-codes.ts). A failure of MGM's own step for one posting (a reader
 * or a database function refusing) settles that posting for a retry with
 * `mgm_error` and the organization goes on with the rest (D34); only a run
 * whose lease has gone stops, since nothing it writes would be accepted.
 */
import type { IssuedInvoice, IssuedInvoiceReader } from "@/lib/billing/issued-invoices";
import type { CustomerAccount, CustomerAccountReader } from "@/lib/community-management/customer-accounts";
import type { CallOptions, ErpnextClient, ErpnextDoc } from "./client";
import { ErpnextError, isTransient } from "./errors";
import { customerFields, customerUpdate, salesInvoiceFields, totalsAgree, type ErpnextMapping } from "./mapping";
import { DOCTYPE_OF, sourceId } from "./source-id";
import { isHeldCode, isOrganizationCode, type BlockedCode, type OrganizationCode, type TransientCode } from "./sync-codes";
import { ErpnextSyncError, type ClaimedPosting, type PostingStatus, type Settlement } from "./sync-repository";
import type { ErpnextSyncContract } from "./sync";

/** The calls a posting makes; an ErpnextClient has them. No submit, and no list beyond findBySourceId. */
export type SyncClient = Pick<ErpnextClient, "getDoc" | "findBySourceId" | "insertDraft" | "update">;

/** The tallies of a run (mgm_worker_runs.counts): numbers only, keyed by what they count. */
export type SyncCounts = {
  organizations: number;
  organizations_skipped: number;
  organizations_failed: number;
  organizations_mapping_invalid: number;
  /** Organizations whose books no longer carry `mgm_source_id` as a unique Data field (D35). */
  organizations_source_id_invalid: number;
  bills_scanned: number;
  bills_before_cutover: number;
  scan_truncated: number;
  customers_enqueued: number;
  invoices_enqueued: number;
  claimed: number;
  released_unstarted: number;
  customers_created: number;
  customers_adopted: number;
  customers_updated: number;
  /** Updates the books refused or that failed; the customer is still recorded. */
  customers_update_failed: number;
  /** Postings MGM's own step failed for, settled for a retry with `mgm_error` (also in `retried` or `failed`). */
  posting_errors: number;
  invoices_drafted: number;
  invoices_adopted: number;
  /** Invoices held because their customer posting needs a person (also in `held`). */
  invoices_customer_blocked: number;
  /** Invoices skipped because their bill is now before the cut-over (also in `skipped`). */
  invoices_before_cutover: number;
  held: number;
  skipped: number;
  blocked: number;
  retried: number;
  failed: number;
  released: number;
};

export function emptySyncCounts(): SyncCounts {
  return {
    organizations: 0,
    organizations_skipped: 0,
    organizations_failed: 0,
    organizations_mapping_invalid: 0,
    organizations_source_id_invalid: 0,
    bills_scanned: 0,
    bills_before_cutover: 0,
    scan_truncated: 0,
    customers_enqueued: 0,
    invoices_enqueued: 0,
    claimed: 0,
    released_unstarted: 0,
    customers_created: 0,
    customers_adopted: 0,
    customers_updated: 0,
    customers_update_failed: 0,
    posting_errors: 0,
    invoices_drafted: 0,
    invoices_adopted: 0,
    invoices_customer_blocked: 0,
    invoices_before_cutover: 0,
    held: 0,
    skipped: 0,
    blocked: 0,
    retried: 0,
    failed: 0,
    released: 0,
  };
}

/** What became of a posting, for the organization's loop. */
export type PostingResult =
  /** Settled, whatever its outcome; go on. */
  | { kind: "done" }
  /** The books refused the connection or the role: the posting waits, its attempt counted; stop the organization. */
  | { kind: "stop"; code: OrganizationCode }
  /** Something changed since the claim: the posting was released; stop the organization. */
  | { kind: "stale" }
  /** The books could not be reached or failed on their side: the posting was settled for a retry; stop the organization. */
  | { kind: "unreachable"; code: TransientCode };

export type PostingDeps = {
  organizationId: string;
  posting: ClaimedPosting;
  kind: "customer" | "sales_invoice";
  mapping: ErpnextMapping;
  /** The connection the run read and sends to. */
  books: { baseUrl: string; company: string; connectionVersion: number };
  client: SyncClient;
  sync: ErpnextSyncContract;
  issuedInvoices: Pick<IssuedInvoiceReader, "get">;
  customerAccounts: Pick<CustomerAccountReader, "get">;
  /** The bill's page in MGM, for the invoice's remarks; undefined leaves it out. */
  billUrl?: (invoice: IssuedInvoice) => string | undefined;
  /** Ends every call of this posting at its deadline (SYNC_TIMING.POSTING_MS). */
  signal?: AbortSignal;
  counts: SyncCounts;
};

/** The refusal of every job function once the run's lease has gone (fn_worker_lease_live). */
const LEASE_LOST = "worker_lease_not_live";

const CUSTOMER_FIELDS = ["customer_name", "customer_type", "tax_id"] as const;
const INVOICE_FIELDS = ["docstatus", "currency", "net_total", "total_taxes_and_charges", "grand_total"] as const;

/** Carries the result of a posting a nested step has already settled. */
class Settled extends Error {
  constructor(readonly result: PostingResult) {
    super("settled");
  }
}

function count(counts: SyncCounts, status: PostingStatus): void {
  if (status === "held") counts.held += 1;
  else if (status === "skipped") counts.skipped += 1;
  else if (status === "blocked") counts.blocked += 1;
  else if (status === "failed") counts.failed += 1;
}

export async function syncPosting(deps: PostingDeps): Promise<PostingResult> {
  const { posting, sync, counts } = deps;
  const options: CallOptions = deps.signal ? { signal: deps.signal } : {};

  const settle = async (settlement: Settlement): Promise<PostingResult> => {
    const status = await sync.settle(posting.postingId, settlement);
    if (settlement.outcome === "retry") {
      if (status === "failed") counts.failed += 1;
      else counts.retried += 1;
    } else if (settlement.outcome === "release") {
      // An organization-level code keeps the attempt (fn_erpnext_settle), so its 8th fails.
      if (status === "failed") counts.failed += 1;
      else counts.released += 1;
    } else {
      count(counts, status);
    }
    return { kind: "done" };
  };
  const block = (code: BlockedCode) => settle({ outcome: "blocked", code });

  /** Records the document's name; false when the connection's books changed (the posting is then blocked). */
  const recordRemote = async (name: string): Promise<boolean> => {
    const answer = await sync.recordRemote(posting.postingId, name, { baseUrl: deps.books.baseUrl, company: deps.books.company });
    if (answer === "blocked") {
      counts.blocked += 1;
      return false;
    }
    return true;
  };

  /**
   * Just before a create; a result other than "ok" has settled the posting
   * (blocked, or skipped for a bill now before the cut-over) or must release
   * it (stale).
   */
  const beginCreate = async (): Promise<PostingResult | null> => {
    const answer = await sync.beginCreate(posting.postingId, deps.books.connectionVersion);
    if (answer === "ok") return null;
    if (answer === "blocked") {
      counts.blocked += 1;
      return { kind: "done" };
    }
    if (answer === "skipped") {
      counts.skipped += 1;
      counts.invoices_before_cutover += 1;
      return { kind: "done" };
    }
    await sync.settle(posting.postingId, { outcome: "release", code: null });
    counts.released += 1;
    return { kind: "stale" };
  };

  /**
   * Creates a draft; a duplicate is looked for again and adopted, or blocks
   * the posting. A 4xx refusal of the insert (`erpnext_rejected`) means the
   * books created nothing, so the posting is blocked as no longer a create of
   * unknown result (fn_erpnext_create_refused): otherwise, once the
   * connection named other books, nothing could retry it.
   */
  const create = async (doctype: string, fields: Record<string, unknown>, source: string, lookFields: readonly string[]) => {
    try {
      return { doc: await deps.client.insertDraft(doctype, fields, options), adopted: false };
    } catch (error) {
      if (error instanceof ErpnextError && error.code === "erpnext_rejected") {
        throw new Settled(await settle({ outcome: "create_refused" }));
      }
      if (!(error instanceof ErpnextError) || error.code !== "erpnext_duplicate") throw error;
      const found = await deps.client.findBySourceId(doctype, source, lookFields, options);
      if (!found) throw new Settled(await block("duplicate_unresolved"));
      return { doc: found, adopted: true };
    }
  };

  /** A document by its recorded name; gone blocks the posting. */
  const readRecorded = async (doctype: string, name: string): Promise<ErpnextDoc> => {
    try {
      return await deps.client.getDoc(doctype, name, options);
    } catch (error) {
      if (error instanceof ErpnextError && error.code === "erpnext_not_found") throw new Settled(await block("remote_missing"));
      throw error;
    }
  };

  /** customerUpdate's fields, written; a refusal is counted and the posting goes on. */
  const refresh = async (existing: ErpnextDoc, account: CustomerAccount, source: string): Promise<void> => {
    const fields = customerUpdate(existing, account, source);
    if (!fields) return;
    try {
      await deps.client.update(DOCTYPE_OF.customer, existing.name, fields, options);
      counts.customers_updated += 1;
    } catch (error) {
      if (!(error instanceof ErpnextError)) throw error;
      counts.customers_update_failed += 1;
    }
  };

  /**
   * The posting's tenant or bill is no longer the organization's. A create
   * of unknown result may have reached the books before it went, so the
   * document is looked for by the posting's own source id first, and its
   * name recorded if it is there: a document in the books whose name MGM
   * never recorded escapes fn_erpnext_save_connection's in-use check
   * (amendment 6).
   */
  async function sourceMissing(fields: readonly string[]): Promise<PostingResult> {
    if (posting.remoteName === null && posting.createConnectionVersion !== null) {
      const source = sourceId(deps.organizationId, deps.kind, posting.sourceId);
      const found = await deps.client.findBySourceId(DOCTYPE_OF[deps.kind], source, fields, options);
      if (found && !(await recordRemote(found.name))) return { kind: "done" };
    }
    return block("source_missing");
  }

  async function customer(): Promise<PostingResult> {
    const [account] = await deps.customerAccounts.get([posting.sourceId], { withContact: deps.mapping.customerContact });
    if (!account || account.tenantId !== posting.sourceId) return sourceMissing(CUSTOMER_FIELDS);
    const source = sourceId(deps.organizationId, "customer", account.tenantId);

    if (posting.remoteName !== null) {
      const existing = await readRecorded(DOCTYPE_OF.customer, posting.remoteName);
      await refresh(existing, account, source);
      return settle({ outcome: "posted", postedTotal: null });
    }

    const found = await deps.client.findBySourceId(DOCTYPE_OF.customer, source, CUSTOMER_FIELDS, options);
    if (found) {
      if (!(await recordRemote(found.name))) return { kind: "done" };
      counts.customers_adopted += 1;
      await refresh(found, account, source);
      return settle({ outcome: "posted", postedTotal: null });
    }

    const begun = await beginCreate();
    if (begun) return begun;
    const { doc, adopted } = await create(DOCTYPE_OF.customer, customerFields(account, deps.mapping, source), source, CUSTOMER_FIELDS);
    if (!(await recordRemote(doc.name))) return { kind: "done" };
    if (adopted) counts.customers_adopted += 1;
    else counts.customers_created += 1;
    return settle({ outcome: "posted", postedTotal: null });
  }

  /**
   * D5: the invoice's customer, read and updated as customerUpdate says,
   * before its invoice is created. A customer the books no longer hold is
   * blocked `remote_missing`, for a person, and the invoice waits for it
   * (fn_erpnext_customer_missing): a posted customer is never due again, so
   * blocking the invoice alone would leave every invoice of the tenant
   * blocked against the same missing name.
   */
  async function refreshCustomer(invoice: IssuedInvoice, customerName: string): Promise<PostingResult | null> {
    let existing: ErpnextDoc;
    try {
      existing = await deps.client.getDoc(DOCTYPE_OF.customer, customerName, options);
    } catch (error) {
      if (!(error instanceof ErpnextError)) throw error;
      if (error.code === "erpnext_not_found") {
        if ((await sync.customerMissing(posting.postingId, customerName)) === "blocked") counts.blocked += 1;
        counts.released += 1;
        return { kind: "done" };
      }
      if (isTransient(error.code)) throw error;
      counts.customers_update_failed += 1;
      return null;
    }
    const [account] = await deps.customerAccounts.get([invoice.tenantId], { withContact: deps.mapping.customerContact });
    if (account) await refresh(existing, account, sourceId(deps.organizationId, "customer", account.tenantId));
    return null;
  }

  async function totals(invoice: IssuedInvoice, doc: ErpnextDoc, source: string): Promise<PostingResult> {
    const docstatus = doc.docstatus;
    // A docstatus Frappe never answers is this document's, not the organization's.
    if (docstatus !== 0 && docstatus !== 1 && docstatus !== 2) return block("erpnext_rejected");
    if (docstatus === 2) return block("remote_cancelled");
    if (!totalsAgree(invoice, doc, source)) return block("total_mismatch");
    // D8: a draft someone submitted in the books, whose totals agree, is posted.
    if (docstatus === 1) return settle({ outcome: "posted", postedTotal: invoice.total });
    return settle({ outcome: "drafted", postedTotal: invoice.total });
  }

  async function invoice(): Promise<PostingResult> {
    const [bill] = await deps.issuedInvoices.get([posting.sourceId]);
    if (!bill || bill.id !== posting.sourceId) return sourceMissing(INVOICE_FIELDS);
    const source = sourceId(deps.organizationId, "sales_invoice", bill.id);

    if (posting.remoteName !== null) {
      return totals(bill, await readRecorded(DOCTYPE_OF.sales_invoice, posting.remoteName), source);
    }

    // A create of unknown result may have reached the books before the bill
    // could be refused here, so a refusal looks for it first.
    const lookFirst = async (): Promise<ErpnextDoc | null> =>
      deps.client.findBySourceId(DOCTYPE_OF.sales_invoice, source, INVOICE_FIELDS, options);
    const adopt = async (found: ErpnextDoc): Promise<PostingResult> => {
      if (!(await recordRemote(found.name))) return { kind: "done" };
      counts.invoices_adopted += 1;
      return totals(bill, found, source);
    };

    if (bill.readiness !== "ready") {
      if (posting.createConnectionVersion !== null) {
        const found = await lookFirst();
        if (found) return adopt(found);
      }
      if (bill.readiness === "not_issued") return settle({ outcome: "held", code: "invoice_not_issued" });
      return block("invoice_not_ready");
    }

    const customerName = posting.customerRemoteName;
    if (customerName === null) return block("customer_missing");
    const mapped = salesInvoiceFields({
      invoice: bill,
      mapping: deps.mapping,
      customer: customerName,
      source,
      billUrl: deps.billUrl?.(bill),
    });
    if (!mapped.ok) {
      if (posting.createConnectionVersion !== null) {
        const found = await lookFirst();
        if (found) return adopt(found);
      }
      if (mapped.code === "invoice_empty") return settle({ outcome: "skipped", code: "invoice_empty" });
      if (isHeldCode(mapped.code)) return settle({ outcome: "held", code: mapped.code });
      return block(mapped.code as BlockedCode);
    }

    const found = await lookFirst();
    if (found) return adopt(found);

    const refused = await refreshCustomer(bill, customerName);
    if (refused) return refused;
    const begun = await beginCreate();
    if (begun) return begun;
    const { doc, adopted } = await create(DOCTYPE_OF.sales_invoice, mapped.fields, source, INVOICE_FIELDS);
    if (!(await recordRemote(doc.name))) return { kind: "done" };
    if (adopted) counts.invoices_adopted += 1;
    else counts.invoices_drafted += 1;
    return totals(bill, doc, source);
  }

  /**
   * MGM's own step failed for this posting (D34): a reader or a database
   * function refused, or a bug. The posting waits as a retry does, its
   * attempt counted and failed after the 8th, and the organization goes on
   * with its other postings. A run whose lease has gone, or whose settle is
   * refused too, throws as before, so its organization is counted failed.
   */
  async function mgmError(error: unknown): Promise<PostingResult> {
    if (error instanceof ErpnextSyncError && error.code === LEASE_LOST) throw error;
    console.error("[erpnext] sync posting failed", {
      name: error instanceof Error ? error.name : typeof error,
      code: error instanceof ErpnextSyncError ? error.code : null,
    });
    try {
      await settle({ outcome: "retry", code: "mgm_error" });
    } catch {
      throw error;
    }
    counts.posting_errors += 1;
    return { kind: "done" };
  }

  try {
    return deps.kind === "customer" ? await customer() : await invoice();
  } catch (error) {
    if (error instanceof Settled) return error.result;
    if (!(error instanceof ErpnextError)) return mgmError(error);
    const code = error.code;
    if (isTransient(code)) {
      // The books are down for every posting of the organization, not this
      // one's: the loop stops rather than spend the others' attempts and
      // the run's time on them.
      await settle({ outcome: "retry", code: code as TransientCode });
      return { kind: "unreachable", code: code as TransientCode };
    }
    if (isOrganizationCode(code)) {
      // The organization stops for this run; the posting keeps its attempt
      // and waits, so one that always draws this answer (a record its role
      // may not read) fails after its 8th attempt instead of being claimed
      // first, and stopping the organization, on every run.
      await settle({ outcome: "release", code });
      return { kind: "stop", code };
    }
    if (code === "erpnext_duplicate") return block("duplicate_unresolved");
    return block("erpnext_rejected");
  }
}
