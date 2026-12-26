/**
 * sync-repository.ts — the erpnext-sync job's database boundary (RFC #494
 * § 4.4, § 5.3; migration 20261215100000).
 *
 * The job consumes only this interface; the Supabase implementation is
 * ./infrastructure/sync-repository.ts, on the job route's service client
 * with the leased worker and run. Every step but the two reads at the end
 * is a worker function that checks the run's live lease first
 * (fn_worker_lease_live) and is granted to service_role alone (RFC #398
 * open question 1, option (a), decided for this job):
 *
 *   due              fn_erpnext_sync_due: the organizations a run takes
 *   begin            fn_erpnext_sync_begin: an organization to the back of the order
 *   enqueue          fn_erpnext_enqueue: the postings a page of bills owes
 *   claim            fn_erpnext_claim: postings due, held for this run
 *   beginCreate      fn_erpnext_begin_create: just before each insert
 *   recordRemote     fn_erpnext_record_remote: the document's name in the books
 *   settle           fn_erpnext_settle: a posting's outcome, or
 *                    fn_erpnext_create_refused for `create_refused`
 *   releaseUnstarted fn_erpnext_release_unstarted: claimed, not started
 *   customerMissing  fn_erpnext_customer_missing: an invoice's customer gone from the books
 *   mark             fn_erpnext_sync_mark: how the organization's part ended
 *
 * and two reads with no lease check: the stored mapping (a select on the
 * service client) and the connection's secret (fn_erpnext_connection_secret,
 * bound to the version, address and key `due` read; decision D10 on #494's
 * PR 4: a decrypt writes nothing, and the service-role key is the boundary
 * either way).
 */
import type { StoredMapping } from "./mapping";
import type { PostingKind } from "./source-id";
import type { BlockedCode, HeldCode, OrganizationCode, RetryCode, SkippedCode, SyncStateCode } from "./sync-codes";

/** A database call that failed or was refused; `code` is the DETAIL it raised, or null. */
export class ErpnextSyncError extends Error {
  constructor(
    message: string,
    readonly code: string | null
  ) {
    super(message);
    this.name = "ErpnextSyncError";
  }
}

/** One organization a run takes, as fn_erpnext_sync_due answered it. Never the secret. */
export type DueOrganization = {
  orgId: string;
  baseUrl: string;
  company: string;
  apiKey: string;
  connectionVersion: number;
  customersMode: "off" | "on";
  invoicesMode: "off" | "draft";
  /**
   * The day posting starts from. fn_erpnext_sync_due takes no organization
   * without one, which fn_erpnext_save_selection requires whenever a mode
   * is on (D2).
   */
  cutoverDate: string;
  /** Where the last run's scan of bills stopped; null starts from the first. */
  scanAfterId: string | null;
  /** Postings a claim would take now, by the claim's own rule. */
  claimable: number;
};

export type EnqueueAnswer = {
  customersAdded: number;
  invoicesAdded: number;
  /** Bills issued before the cut-over as it stands now, or never issued. */
  skippedBeforeCutover: number;
  /** Postings a claim would take now. */
  claimable: number;
};

/**
 * One row of fn_erpnext_claim: a posting claimed for this run, a posting
 * the claim settled itself (an invoice now before the cut-over of which
 * nothing was sent, `skipped`; an invoice whose customer posting is blocked
 * or failed, `held`; the repair guard's `blocked`; an exhausted posting's
 * `failed`), or `stale`: the connection or the mapping is not the one the
 * run read, so nothing was claimed.
 */
export type ClaimRow =
  | {
      disposition: "claimed";
      postingId: string;
      /** The MGM record: a tenant's id for a customer, a bill's for an invoice. */
      sourceId: string;
      attemptCount: number;
      /** The document's name in the books, when an earlier attempt recorded it. */
      remoteName: string | null;
      /**
       * Set when an earlier create had an unknown result: the connection
       * version it was sent through, moved by the claim to the current one
       * when it was sent to the same books (ADR-012 D4); null if none was.
       */
      createConnectionVersion: number | null;
      /** An invoice's customer, as the books name it. */
      customerRemoteName: string | null;
    }
  | { disposition: "skipped"; postingId: string; errorCode: "before_cutover" }
  | { disposition: "held"; postingId: string; errorCode: "customer_blocked" }
  | { disposition: "blocked"; postingId: string; errorCode: "connection_changed" }
  | { disposition: "failed"; postingId: string; errorCode: "attempts_exhausted" }
  | { disposition: "stale" };

export type ClaimedPosting = Extract<ClaimRow, { disposition: "claimed" }>;

/** `skipped`: the invoice's bill is now before the cut-over, and the posting was settled so. */
export type BeginCreateAnswer = "ok" | "stale" | "blocked" | "skipped";
export type RecordRemoteAnswer = "recorded" | "blocked";
/** Whether fn_erpnext_customer_missing blocked the customer posting; the invoice waits either way. */
export type CustomerMissingAnswer = "blocked" | "unchanged";

/**
 * What fn_erpnext_settle takes: an outcome and the code it needs. One more,
 * `create_refused`, goes to fn_erpnext_create_refused instead (migration
 * 20261215110000 header item 6): the books refused the insert itself
 * (`erpnext_rejected`), so the posting is blocked with that code and is no
 * longer a create of unknown result.
 */
export type Settlement =
  | { outcome: "posted"; postedTotal: number | null }
  | { outcome: "drafted"; postedTotal: number }
  | { outcome: "retry"; code: RetryCode }
  | { outcome: "blocked"; code: BlockedCode }
  | { outcome: "held"; code: HeldCode }
  | { outcome: "skipped"; code: SkippedCode }
  | { outcome: "release"; code: OrganizationCode | null }
  | { outcome: "create_refused" };

/** The status a posting has after fn_erpnext_settle. */
export type PostingStatus = "pending" | "held" | "drafted" | "posted" | "blocked" | "failed" | "skipped";

export interface ErpnextSyncRepository {
  due(limit: number): Promise<DueOrganization[]>;
  begin(organizationId: string): Promise<void>;
  enqueue(organizationId: string, billIds: readonly string[]): Promise<EnqueueAnswer>;
  claim(
    organizationId: string,
    kind: PostingKind,
    connectionVersion: number,
    mappingVersion: number,
    limit: number
  ): Promise<ClaimRow[]>;
  beginCreate(postingId: string, connectionVersion: number): Promise<BeginCreateAnswer>;
  recordRemote(postingId: string, remoteName: string, books: { baseUrl: string; company: string }): Promise<RecordRemoteAnswer>;
  settle(postingId: string, settlement: Settlement): Promise<PostingStatus>;
  releaseUnstarted(postingIds: readonly string[]): Promise<number>;
  /**
   * An invoice this run holds whose customer the books no longer hold by
   * `customerRemoteName`: the customer posting is blocked `remote_missing`,
   * and the invoice settled to wait for it (`customer_missing`).
   */
  customerMissing(postingId: string, customerRemoteName: string): Promise<CustomerMissingAnswer>;
  mark(organizationId: string, code: SyncStateCode | null, scanAfterId: string | null): Promise<void>;
  /** The organization's stored mapping, or null when none is saved. */
  readMapping(organizationId: string): Promise<StoredMapping | null>;
  /**
   * The connection's decrypted secret, or null when the stored connection no
   * longer has this version, address and key. Throws ErpnextSyncError with
   * code `erpnext_disabled` while the plugin is off.
   */
  readSecret(
    organizationId: string,
    connection: { version: number; baseUrl: string; apiKey: string }
  ): Promise<string | null>;
}
