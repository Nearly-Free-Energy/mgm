/**
 * sync.ts — the ERPNext plugin's steps in the erpnext-sync job's worker
 * scope (RFC #494 § 4.4, § 5.3): what ErpnextPlugin provides there as
 * `erpnextSync`, in place of the capability, which needs a person.
 *
 * It is the job's repository (./sync-repository.ts) bound to the scope's
 * organization: every step that names an organization names this one, and
 * a step on a posting is allowed only for a posting this scope claimed, so
 * one organization's scope cannot write another's postings. It answers
 * nothing once its scope has ended.
 *
 * The limits and timings of a run are here too, beside the steps they
 * bound; the route's test pins them against its maxDuration and the lease.
 */
import type { StoredMapping } from "./mapping";
import type { PostingKind } from "./source-id";
import type { SyncStateCode } from "./sync-codes";
import type {
  BeginCreateAnswer,
  ClaimRow,
  CustomerMissingAnswer,
  EnqueueAnswer,
  ErpnextSyncRepository,
  PostingStatus,
  RecordRemoteAnswer,
  Settlement,
} from "./sync-repository";

/**
 * How much one run takes. A run reads at most ORGANIZATIONS organizations,
 * claims CLAIM postings at a time, works at most PER_ORGANIZATION postings
 * of one organization and PER_RUN of all of them, and scans at most
 * SCAN_PAGES pages of SCAN_PAGE bills of an organization (2,000 bills; the
 * rest of a longer history waits for the next run, from where the scan
 * stopped). What does not fit waits for the next run, 15 minutes on.
 */
export const SYNC_LIMITS = Object.freeze({
  ORGANIZATIONS: 20,
  CLAIM: 5,
  PER_ORGANIZATION: 50,
  PER_RUN: 150,
  SCAN_PAGE: 500,
  SCAN_PAGES: 4,
});

/**
 * How long the books may take (RFC #494 § 14 amendment 8). Each call has
 * its own limit, a posting's calls together have another, and so do the
 * mapping check and the source id check after it, together
 * (MAPPING_CHECK_MS); a posting or a mapping check starts only before the
 * lease's deadline, so the longest work in flight at the deadline is the
 * longer of the two. Every one is below the lease's margin
 * (WORKER_LEASE_MARGIN_SECONDS): a call still running when the lease ends
 * would have its write refused by fn_worker_lease_live. The route's
 * maxDuration lies above the time bound plus that work and below the
 * lease's end; its route.test.ts pins both. If one changes, revisit the
 * others.
 */
export const SYNC_TIMING = Object.freeze({
  CALL_MS: 8_000,
  POSTING_MS: 20_000,
  MAPPING_CHECK_MS: 20_000,
});

export interface ErpnextSyncContract {
  readonly organizationId: string;
  begin(): Promise<void>;
  enqueue(billIds: readonly string[]): Promise<EnqueueAnswer>;
  claim(kind: PostingKind, connectionVersion: number, mappingVersion: number, limit: number): Promise<ClaimRow[]>;
  beginCreate(postingId: string, connectionVersion: number): Promise<BeginCreateAnswer>;
  recordRemote(postingId: string, remoteName: string, books: { baseUrl: string; company: string }): Promise<RecordRemoteAnswer>;
  settle(postingId: string, settlement: Settlement): Promise<PostingStatus>;
  releaseUnstarted(postingIds: readonly string[]): Promise<number>;
  customerMissing(postingId: string, customerRemoteName: string): Promise<CustomerMissingAnswer>;
  mark(code: SyncStateCode | null, scanAfterId: string | null): Promise<void>;
  readMapping(): Promise<StoredMapping | null>;
  readSecret(connection: { version: number; baseUrl: string; apiKey: string }): Promise<string | null>;
}

export class ErpnextSync implements ErpnextSyncContract {
  private readonly claimed = new Set<string>();

  constructor(
    private readonly repository: ErpnextSyncRepository,
    readonly organizationId: string,
    private readonly isActive: () => boolean
  ) {}

  private live(): void {
    if (!this.isActive()) throw new Error("The ERPNext job's scope has ended");
  }

  private own(postingId: string): void {
    this.live();
    if (!this.claimed.has(postingId)) throw new Error("The posting is not one this scope claimed");
  }

  async begin(): Promise<void> {
    this.live();
    return this.repository.begin(this.organizationId);
  }

  async enqueue(billIds: readonly string[]): Promise<EnqueueAnswer> {
    this.live();
    return this.repository.enqueue(this.organizationId, billIds);
  }

  async claim(kind: PostingKind, connectionVersion: number, mappingVersion: number, limit: number): Promise<ClaimRow[]> {
    this.live();
    const rows = await this.repository.claim(this.organizationId, kind, connectionVersion, mappingVersion, limit);
    for (const row of rows) if (row.disposition === "claimed") this.claimed.add(row.postingId);
    return rows;
  }

  async beginCreate(postingId: string, connectionVersion: number): Promise<BeginCreateAnswer> {
    this.own(postingId);
    return this.repository.beginCreate(postingId, connectionVersion);
  }

  async recordRemote(postingId: string, remoteName: string, books: { baseUrl: string; company: string }): Promise<RecordRemoteAnswer> {
    this.own(postingId);
    return this.repository.recordRemote(postingId, remoteName, books);
  }

  async settle(postingId: string, settlement: Settlement): Promise<PostingStatus> {
    this.own(postingId);
    return this.repository.settle(postingId, settlement);
  }

  async releaseUnstarted(postingIds: readonly string[]): Promise<number> {
    for (const id of postingIds) this.own(id);
    if (postingIds.length === 0) return 0;
    return this.repository.releaseUnstarted(postingIds);
  }

  async customerMissing(postingId: string, customerRemoteName: string): Promise<CustomerMissingAnswer> {
    this.own(postingId);
    return this.repository.customerMissing(postingId, customerRemoteName);
  }

  async mark(code: SyncStateCode | null, scanAfterId: string | null): Promise<void> {
    this.live();
    return this.repository.mark(this.organizationId, code, scanAfterId);
  }

  async readMapping(): Promise<StoredMapping | null> {
    this.live();
    return this.repository.readMapping(this.organizationId);
  }

  async readSecret(connection: { version: number; baseUrl: string; apiKey: string }): Promise<string | null> {
    this.live();
    return this.repository.readSecret(this.organizationId, connection);
  }
}
