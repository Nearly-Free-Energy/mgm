/**
 * sync-org.ts — one organization's part of an erpnext-sync run (RFC #494
 * § 4.4, § 5.3; the decisions of 14 December 2026 on #494, items 3 and 4),
 * in that organization's worker scope.
 *
 *  1. begin: the organization goes to the back of the order now, so one
 *     whose part is cut off or fails does not keep its place at the head.
 *  2. The scan: billing's issued invoices of the organization issued on or
 *     after its cut-over date (fn_erpnext_sync_due takes no organization
 *     without one, so customers alone are recorded only for the tenants of
 *     bills since the cut-over: D2), at most
 *     SCAN_PAGES pages from where the last run's scan stopped, each page
 *     handed to fn_erpnext_enqueue, which records the postings they owe
 *     (a customer for the bill's tenant while customers are on, an invoice
 *     while invoices are) and skips a bill issued before the cut-over as it
 *     stands now. A short page ends the scan and the next run starts again
 *     from the first bill (D12: each run rereads the bills since the
 *     cut-over, at most 2,000 of them).
 *  3. Nothing claimable: done, without calling the books.
 *  4. The stored mapping (none: `mapping_required`, D3), the secret, bound
 *     to the connection `due` read (none: `connection_changed`), the
 *     mapping checked against the books (decision 3: before each run), and
 *     `mgm_source_id` checked to be still a unique Data field on Customer
 *     and Sales Invoice, as the connection test checks it
 *     (checkSourceIdFields; a finding: `source_id_invalid`, D35), since
 *     nothing being created twice rests on it. A check that fails or finds
 *     anything touches no posting.
 *  5. Customers, then invoices, CLAIM at a time (the claim itself skips an
 *     invoice now before the cut-over of which nothing was sent, and holds
 *     one whose customer posting needs a person: D32, D33), each posting within its
 *     own deadline (./sync-posting.ts), until nothing is left, the lease's
 *     deadline or a cap comes, the books refuse the connection or the
 *     role (a code of ORGANIZATION_CODES: the posting waits with its
 *     attempt counted and the organization stops), or the books cannot be
 *     reached or fail on their side (a TRANSIENT code: the posting is
 *     settled for a retry and the organization stops, so an outage spends
 *     one posting's attempt and not the rest of the run on its others). What was claimed and not
 *     started is released with its attempt refunded
 *     (fn_erpnext_release_unstarted).
 *  6. mark: how the part ended, as a closed code (SYNC_STATE_CODES), and
 *     where the scan stopped.
 */
import type { IssuedInvoice, IssuedInvoiceReader } from "@/lib/billing/issued-invoices";
import type { CustomerAccountReader } from "@/lib/community-management/customer-accounts";
import type { ErpnextClient, ErpnextConnection } from "./client";
import { checkSourceIdFields } from "./connection-test";
import { ErpnextError } from "./errors";
import { checkMapping, type MappingCheckClient } from "./mapping-check";
import { toErpnextMapping } from "./mapping";
import type { PostingKind } from "./source-id";
import type { SyncStateCode } from "./sync-codes";
import { syncPosting, type SyncClient, type SyncCounts } from "./sync-posting";
import { ErpnextSyncError, type ClaimedPosting, type DueOrganization } from "./sync-repository";
import { SYNC_LIMITS, SYNC_TIMING, type ErpnextSyncContract } from "./sync";

/** What one organization's worker scope gives the run. */
export type OrganizationServices = {
  issuedInvoices: Pick<IssuedInvoiceReader, "list" | "get">;
  customerAccounts: Pick<CustomerAccountReader, "get">;
  sync: ErpnextSyncContract;
};

/** The calls the job makes to the books: a posting's, the mapping check's list and the source id check's doctype meta. */
export type OrganizationClient = SyncClient & MappingCheckClient & Pick<ErpnextClient, "doctypeMeta">;
export type MakeSyncClient = (connection: ErpnextConnection, timeoutMs: number) => OrganizationClient;

export type OrganizationDeps = {
  org: DueOrganization;
  services: OrganizationServices;
  makeClient: MakeSyncClient;
  /** Milliseconds since the epoch at which the run's time bound ends. */
  deadline: number;
  now: () => number;
  counts: SyncCounts;
  /** Postings the run may still start; this part takes from it. */
  budget: { remaining: number };
  billUrl?: (invoice: IssuedInvoice) => string | undefined;
};

export type OrganizationOutcome =
  /** The part ran, to the end or to a stop it recorded as `code`. */
  | { status: "done"; code: SyncStateCode | null }
  /** The plugin went off before the secret was read: nothing was recorded. */
  | { status: "plugin_off" };

function logged(step: string, error: unknown): void {
  const code = error instanceof ErpnextSyncError ? error.code : null;
  console.error("[erpnext] sync step failed", {
    step,
    name: error instanceof Error ? error.name : typeof error,
    code,
  });
}

export async function syncOrganization(deps: OrganizationDeps): Promise<OrganizationOutcome> {
  const { org, services, counts, now } = deps;
  const { sync } = services;
  const pastDeadline = () => now() >= deps.deadline;

  await sync.begin();

  let cursor = org.scanAfterId;
  let unstarted: ClaimedPosting[] = [];
  const releaseUnstarted = async () => {
    if (unstarted.length === 0) return;
    const ids = unstarted.map((p) => p.postingId);
    unstarted = [];
    counts.released_unstarted += await sync.releaseUnstarted(ids);
  };
  const stop = async (code: SyncStateCode | null): Promise<OrganizationOutcome> => {
    await sync.mark(code, cursor);
    return { status: "done", code };
  };

  try {
    return await work();
  } catch (error) {
    // MGM's own step failed: what was claimed and not started goes back, the
    // state says so, and the run counts the organization as failed.
    try {
      await releaseUnstarted();
    } catch (release) {
      logged("release_unstarted", release);
    }
    try {
      await sync.mark("organization_failed", cursor);
    } catch (mark) {
      logged("mark", mark);
    }
    throw error;
  }

  async function work(): Promise<OrganizationOutcome> {
    // 2. The scan.
    let claimable = org.claimable;
    let ended = false;
    for (let page = 0; page < SYNC_LIMITS.SCAN_PAGES && !pastDeadline(); page++) {
      const bills = await services.issuedInvoices.list({
        issuedOnOrAfter: org.cutoverDate,
        ...(cursor ? { afterId: cursor } : {}),
        limit: SYNC_LIMITS.SCAN_PAGE,
      });
      counts.bills_scanned += bills.length;
      if (bills.length > 0) {
        const answer = await sync.enqueue(bills.map((bill) => bill.id));
        counts.customers_enqueued += answer.customersAdded;
        counts.invoices_enqueued += answer.invoicesAdded;
        counts.bills_before_cutover += answer.skippedBeforeCutover;
        claimable = answer.claimable;
      }
      if (bills.length < SYNC_LIMITS.SCAN_PAGE) {
        cursor = null;
        ended = true;
        break;
      }
      cursor = bills[bills.length - 1].id;
    }
    if (!ended) counts.scan_truncated += 1;

    // 3. Nothing to do: the books are not called.
    if (claimable === 0) return stop(null);

    // 4. The mapping, the secret and the check.
    const stored = await sync.readMapping();
    if (!stored) return stop("mapping_required");
    let secret: string | null;
    try {
      secret = await sync.readSecret({
        version: org.connectionVersion,
        baseUrl: org.baseUrl,
        apiKey: org.apiKey,
      });
    } catch (error) {
      if (error instanceof ErpnextSyncError && error.code === "erpnext_disabled") return { status: "plugin_off" };
      throw error;
    }
    if (secret === null) return stop("connection_changed");
    if (pastDeadline()) return stop("incomplete");

    const client = deps.makeClient(
      { baseUrl: org.baseUrl, apiKey: org.apiKey, apiSecret: secret },
      SYNC_TIMING.CALL_MS
    );
    // One deadline for both checks (SYNC_TIMING.MAPPING_CHECK_MS).
    const signal = AbortSignal.timeout(SYNC_TIMING.MAPPING_CHECK_MS);
    const check = await checkMapping(client, { company: org.company, mapping: stored, signal });
    if (check.error) return stop(check.error.code);
    if (check.findings.length > 0 || check.companyCurrency === null) {
      counts.organizations_mapping_invalid += 1;
      return stop("mapping_invalid");
    }
    let sourceIdFindings: string[];
    try {
      sourceIdFindings = await checkSourceIdFields(client, { signal });
    } catch (error) {
      if (error instanceof ErpnextError) return stop(error.code);
      throw error;
    }
    if (sourceIdFindings.length > 0) {
      counts.organizations_source_id_invalid += 1;
      return stop("source_id_invalid");
    }
    const mapping = toErpnextMapping(stored, org.company, check.companyCurrency);

    // 5. Customers before invoices, so an invoice finds its customer posted.
    const kinds: PostingKind[] = [];
    if (org.customersMode === "on") kinds.push("customer");
    if (org.invoicesMode !== "off") kinds.push("sales_invoice");

    let worked = 0;
    let incomplete = false;
    kinds: for (const kind of kinds) {
      for (;;) {
        const limit = Math.min(SYNC_LIMITS.CLAIM, SYNC_LIMITS.PER_ORGANIZATION - worked, deps.budget.remaining);
        if (pastDeadline() || limit <= 0) {
          incomplete = true;
          break kinds;
        }
        const rows = await sync.claim(kind, org.connectionVersion, mapping.version, limit);
        if (rows.some((row) => row.disposition === "stale")) return await stop("stale");
        if (rows.length === 0) break;
        worked += rows.length;
        for (const row of rows) {
          if (row.disposition === "blocked") counts.blocked += 1;
          else if (row.disposition === "failed") counts.failed += 1;
          else if (row.disposition === "held") {
            counts.held += 1;
            counts.invoices_customer_blocked += 1;
          } else if (row.disposition === "skipped") {
            counts.skipped += 1;
            counts.invoices_before_cutover += 1;
          }
        }
        unstarted = rows.filter((row): row is ClaimedPosting => row.disposition === "claimed");
        counts.claimed += unstarted.length;
        while (unstarted.length > 0) {
          if (pastDeadline()) {
            await releaseUnstarted();
            incomplete = true;
            break kinds;
          }
          const posting = unstarted.shift()!;
          deps.budget.remaining -= 1;
          const result = await syncPosting({
            organizationId: org.orgId,
            posting,
            kind,
            mapping,
            books: {
              baseUrl: org.baseUrl,
              company: org.company,
              connectionVersion: org.connectionVersion,
            },
            client,
            sync,
            issuedInvoices: services.issuedInvoices,
            customerAccounts: services.customerAccounts,
            billUrl: deps.billUrl,
            signal: AbortSignal.timeout(SYNC_TIMING.POSTING_MS),
            counts,
          });
          if (result.kind === "stop" || result.kind === "unreachable") {
            await releaseUnstarted();
            return await stop(result.code);
          }
          if (result.kind === "stale") {
            await releaseUnstarted();
            return await stop("stale");
          }
        }
        if (rows.length < limit) break;
      }
    }

    return stop(incomplete ? "incomplete" : null);
  }
}
