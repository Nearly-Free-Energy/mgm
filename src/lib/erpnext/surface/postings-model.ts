/**
 * postings-model.ts — what MGM owes an organization's books and where each
 * stands, as a `collection` view model (`erpnext.postings`, RFC #494 § 6.3;
 * the decisions of 14 December 2026 on #494, item 5; ADR-012 D19, D20).
 *
 * Pure: no server-only import, no I/O; the clock is passed in. One row per
 * posting: the record (a tenant's customer, or a bill's invoice), its status
 * and why (./posting-copy.ts, closed codes in fixed words), its tenant, its
 * document's name in the books, when it last changed (UTC) and its
 * attempts. Filters, each with its count: needs attention (the default;
 * an invoice held for its customer included, ADR-012 D36), waiting,
 * recorded, all. Newest change first, 50 a page.
 *
 * A row offers `erpnext.retry-posting` ("Retry now") only where the retry
 * function would take it: failed or blocked, while its kind is on, and not
 * a create of unknown
 * result sent to books the connection no longer names (whose reason says to
 * point the connection back). It links "Open in ERPNext" only where a
 * document's name is recorded and the books still hold it (not
 * `remote_missing`). Nothing else: a posting is never edited or deleted
 * from MGM.
 */
import type { EntityRef } from "@/lib/gui/contract";
import type { Fmt, LoadedModel } from "@/lib/gui/surface";
import type { ErpnextSetup } from "../capability";
import { POSTING_FILTERS, type PostingCounts, type PostingFilter, type PostingPage, type PostingRecord } from "../repository";
import {
  DOCUMENT_LINK,
  POSTING_ENTITY_KIND,
  RETRY_POSTING_ACTION,
  documentHref,
  postingsHref,
  setupLink,
} from "./names";
import { postingReason, sentToOtherBooks, type ReasonContext } from "./posting-copy";
import { encodeCursor } from "./postings-query";
import type { BillLabel, TenantLabel } from "./labels";

export const POSTINGS_KEYS = ["record", "status", "reason", "tenant", "document", "updated", "attempts"] as const;
export const POSTINGS_TITLE = "Postings";
export const POSTINGS_PAGE_SIZE = 50;

const FILTER_LABELS: Readonly<Record<PostingFilter, string>> = {
  attention: "Needs attention",
  waiting: "Waiting",
  recorded: "Recorded",
  all: "All",
};

const EMPTY: Readonly<Record<PostingFilter, { title: string; text: string }>> = {
  attention: { title: "Nothing needs attention", text: "Every posting is recorded, or waiting for the next run." },
  waiting: { title: "Nothing is waiting", text: "The job has taken everything due." },
  recorded: { title: "Nothing is recorded yet", text: "Customers and invoices show here once the job records them in ERPNext." },
  all: {
    title: "Nothing to record yet",
    text: "Once customers or invoices are turned on, and a bill is issued on or after the cut-over date, what MGM owes the books shows here.",
  },
};

const filterCount = (show: PostingFilter, c: PostingCounts) =>
  show === "all" ? c.attention + c.waiting + c.recorded + c.skipped : c[show];

/** Whether the retry function would take the posting (20261215110000 header item 3). */
export function retryOffered(posting: PostingRecord, connection: ReasonContext["connection"]): boolean {
  if (!connection) return false;
  const needsAttention = posting.status === "failed" || posting.status === "blocked";
  const kindOn = posting.kind === "customer" ? connection.customers_mode === "on" : connection.invoices_mode !== "off";
  return needsAttention && kindOn && !sentToOtherBooks(posting, connection);
}

/** Whether the posting's document opens in the books. */
export const documentLinked = (posting: PostingRecord) =>
  posting.remote_name !== null && posting.remote_doctype !== null && posting.last_error_code !== "remote_missing";

export function buildPostingsModel({
  organizationId,
  show,
  page,
  counts,
  setup,
  tenants,
  bills,
  now,
  fmt,
}: {
  organizationId: string;
  show: PostingFilter;
  page: PostingPage;
  counts: PostingCounts;
  setup: ErpnextSetup;
  /** The tenants the page names, by id (./labels.ts). */
  tenants: ReadonlyMap<string, TenantLabel>;
  /** The bills the page's invoices are for, by id (./labels.ts). */
  bills: ReadonlyMap<string, BillLabel>;
  now: Date;
  fmt: Fmt;
}): LoadedModel<"collection"> {
  const connection = setup.connection;

  const rows = page.postings.map((p) => {
    const invoice = p.kind === "sales_invoice";
    const bill = invoice ? bills.get(p.source_id) ?? null : null;
    const tenantId = invoice ? bill?.tenantId ?? null : p.source_id;
    const tenant = tenantId ? tenants.get(tenantId) ?? null : null;
    const label = invoice
      ? bill
        ? bill.invoiceNumber
          ? `Invoice ${bill.invoiceNumber}`
          : "Invoice (not numbered yet)"
        : "Invoice no longer in MGM"
      : tenant
        ? `Customer · ${tenant.name}`
        : "Customer no longer in MGM";
    const tenantRef: EntityRef | null =
      tenant && tenantId
        ? { kind: "tenant", id: tenantId, label: tenant.name, href: `/microgrids/${tenant.microgridId}/setup/tenants/${tenantId}` }
        : null;
    const ctx: ReasonContext = {
      connection,
      customer: invoice && p.customer_posting_id ? page.customers[p.customer_posting_id] ?? null : null,
      issueDate: bill?.issueDate ?? null,
    };
    return {
      id: p.id,
      entity: { kind: POSTING_ENTITY_KIND, id: p.id, label },
      cells: {
        record: fmt.text(label),
        status: fmt.status("erpnextPosting", p.status),
        reason: fmt.text(postingReason(p, ctx, now)),
        tenant: tenantRef ? fmt.ref(tenantRef) : fmt.empty(),
        document: p.remote_name && documentLinked(p) ? fmt.text(p.remote_name) : fmt.empty(),
        updated: fmt.datetime(p.updated_at, "UTC"),
        attempts: fmt.number(p.attempt_count),
      },
      actions: retryOffered(p, connection)
        ? [{ action: RETRY_POSTING_ACTION.id, params: { id: organizationId, postingId: p.id }, label: RETRY_POSTING_ACTION.title }]
        : [],
      ...(documentLinked(p)
        ? { links: [{ id: DOCUMENT_LINK, label: "Open in ERPNext", href: documentHref(organizationId, p.id) }] }
        : {}),
    };
  });

  const total = filterCount("all", counts);
  const filters =
    total === 0
      ? undefined
      : (Object.keys(POSTING_FILTERS) as PostingFilter[]).map((f) => ({
          label: FILTER_LABELS[f],
          href: postingsHref(organizationId, { show: f }),
          count: filterCount(f, counts),
          current: f === show,
        }));

  return {
    title: POSTINGS_TITLE,
    subtitle:
      "What MGM owes the organization's books in ERPNext, and where each stands. Retry now sends a posting that needs attention back to the next run; nothing here edits or deletes anything in ERPNext.",
    actions: [],
    links: [setupLink(organizationId)],
    body: {
      columns: [
        { key: "record", label: "Record", type: "text", priority: 1 },
        { key: "status", label: "Status", type: "status", priority: 1 },
        { key: "reason", label: "Why", type: "text", priority: 1 },
        { key: "tenant", label: "Tenant", type: "ref", priority: 2 },
        { key: "document", label: "In ERPNext", type: "text", priority: 3 },
        { key: "updated", label: "Changed (UTC)", type: "datetime", priority: 3 },
        { key: "attempts", label: "Attempts", type: "number", priority: 3 },
      ],
      rows,
      ...(filters ? { filters } : {}),
      ...(page.next ? { next: postingsHref(organizationId, { show, after: encodeCursor(page.next) }) } : {}),
      // With no postings at all, say how they appear, whatever the filter.
      empty: total === 0 ? EMPTY.all : EMPTY[show],
    },
  };
}
