/**
 * repository.ts — persistence boundary for the ERPNext capability (RFC #494
 * § 4.3, § 14 amendment 10).
 *
 * The capability consumes ONLY these two interfaces; the Supabase
 * implementations live in `infrastructure/`.
 *
 *   - ErpnextRepository runs on the caller's own client: the connection and
 *     the mapping are read under their staff read policies, and a save is
 *     fn_erpnext_save_connection or fn_erpnext_save_mapping, each deciding
 *     its caller by auth.uid() and granted to authenticated alone.
 *   - ErpnextServiceStore runs on the service role, which only it may
 *     reach: it decrypts the connection's secret
 *     (fn_erpnext_connection_secret) and records a test's result
 *     (fn_erpnext_connection_verified), both granted to service_role alone.
 *     The capability calls it only after the composer authorized the person
 *     and the connection was read with the person's own client.
 */
import type { ErpnextConnectionRow, ErpnextPostingRow, ErpnextSyncStateRow, UserRoleRecord } from "@/lib/types/domain";
import type { LineShape, StoredMapping } from "./mapping";
import type { ErpnextDatabaseError } from "./refusals";
import type { PostingKind } from "./source-id";
import type { PostingStatus } from "./sync-repository";

export type ErpnextScope = {
  organizationId: string;
  userId: string;
  roles: UserRoleRecord[];
};

/** A function's answer: its value, or the refusal it raised. */
export type ErpnextOutcome<T> = { data: T; error: null } | { data: null; error: ErpnextDatabaseError };

/** The columns of a connection the capability reads, never its secret. */
export type ErpnextConnectionRecord = Pick<
  ErpnextConnectionRow,
  "org_id" | "base_url" | "company" | "api_key" | "version" | "verified_at" | "verified_version"
>;

export type SaveConnectionValues = {
  baseUrl: string;
  company: string;
  apiKey: string;
  /** Null keeps the saved secret. */
  apiSecret: string | null;
};

/** A whole mapping to save; a list left empty removes every row of its kind. */
export type SaveMappingValues = {
  receivableAccount: string;
  incomeAccount: string;
  /** Null for none, as for every optional name below. */
  taxAccount: string | null;
  energyItem: string;
  serviceChargeItem: string | null;
  lineShape: LineShape;
  customerGroup: string | null;
  territory: string | null;
  customerContact: boolean;
  costCenters: readonly { microgridId: string; costCenter: string }[];
  tierItems: readonly { tier: number; item: string }[];
};

/** The connection as the setup page shows it: what it reads to call the books, and the selection. Never the secret. */
export type SetupConnectionRecord = ErpnextConnectionRecord &
  Pick<ErpnextConnectionRow, "customers_mode" | "invoices_mode" | "cutover_date">;

/** How the erpnext-sync job last went for the organization. */
export type SyncStateRecord = Pick<ErpnextSyncStateRow, "last_attempt_at" | "last_ok_at" | "last_code">;

/** The columns of a posting the pages read. */
export type PostingRecord = Pick<
  ErpnextPostingRow,
  | "id"
  | "kind"
  | "source_id"
  | "attempt_count"
  | "next_retry_at"
  | "last_error_code"
  | "remote_doctype"
  | "remote_name"
  | "connection_version"
  | "create_base_url"
  | "create_company"
  | "customer_posting_id"
  | "updated_at"
  | "retried_at"
> & { kind: PostingKind; status: PostingStatus };

/**
 * The held code of an invoice whose customer posting is blocked or failed
 * (ADR-012 D32): it waits for a person's retry of its customer, not for the
 * job, so the pages count it with what needs attention.
 */
export const HELD_FOR_CUSTOMER = "customer_blocked";

/**
 * The postings page's filters: what needs a person, what waits for the job,
 * what is in the books, and everything. Each is a set of statuses, and
 * `held` says which held postings it takes besides: those held for their
 * customer (`customer`, needing attention) or every other (`other`,
 * waiting). A skipped posting is in `all` alone.
 * fn_erpnext_waiting_count (20261215110000 header item 7) splits held
 * postings the same way; change both together.
 */
export const POSTING_FILTERS = {
  attention: { statuses: ["blocked", "failed"], held: "customer" },
  waiting: { statuses: ["pending"], held: "other" },
  recorded: { statuses: ["drafted", "posted"], held: null },
  all: { statuses: ["pending", "held", "drafted", "posted", "blocked", "failed", "skipped"], held: null },
} as const satisfies Record<string, { statuses: readonly PostingStatus[]; held: "customer" | "other" | null }>;
export type PostingFilter = keyof typeof POSTING_FILTERS;

/** Whether a posting is in a filter, by the rule above. */
export function inPostingFilter(posting: Pick<PostingRecord, "status" | "last_error_code">, show: PostingFilter): boolean {
  const filter = POSTING_FILTERS[show];
  if ((filter.statuses as readonly PostingStatus[]).includes(posting.status)) return true;
  if (posting.status !== "held" || filter.held === null) return false;
  return (posting.last_error_code === HELD_FOR_CUSTOMER) === (filter.held === "customer");
}

/**
 * Where a page of postings starts: after the posting with this change time
 * and id, newest first. `updatedAt` is the database's own text of the time,
 * kept as it came, since a JavaScript Date drops its microseconds and would
 * skip or repeat a posting.
 */
export type PostingCursor = { updatedAt: string; id: string };

export type PostingPageQuery = { show: PostingFilter; after: PostingCursor | null; limit: number };

export type PostingPage = {
  postings: PostingRecord[];
  /** Each listed invoice's customer posting, by its id: its status and whether it names a document. */
  customers: Record<string, { status: PostingStatus; named: boolean }>;
  /** Where the next page starts; null on the last. */
  next: PostingCursor | null;
};

/** How many of the organization's postings are in each filter, and how many name a document in the books. */
export type PostingCounts = {
  /** The Needs attention filter's count, every kind's: the sum of `attentionByKind`. */
  attention: number;
  /**
   * The Needs attention filter's count by kind, so a page can leave out a
   * kind that is off (attentionOn), whose postings nobody can retry until it
   * is on again (fn_erpnext_retry_posting, erpnext_retry_mode_off; ADR-012 D38).
   */
  attentionByKind: Readonly<Record<PostingKind, number>>;
  waiting: number;
  recorded: number;
  skipped: number;
  named: number;
  /** With `waitingBefore`: the waiting postings of the given kinds last changed before then. */
  waitingBefore: number | null;
};

export type PostingCountOptions = { waitingBefore?: string; waitingKinds?: readonly PostingKind[] };

/** The modes of a connection, as the pages read them. */
export type PostingModes = { customers_mode: string; invoices_mode: string };

/**
 * Whether a kind of posting is on: customers while `customers_mode` is on,
 * invoices while `invoices_mode` is not off. fn_erpnext_retry_posting
 * refuses a posting of a kind that is off (erpnext_retry_mode_off) by the
 * same rule (20261215110000 header item 3); if it changes, change this.
 */
export function postingKindOn(kind: PostingKind, modes: PostingModes | null): boolean {
  if (!modes) return false;
  return kind === "customer" ? modes.customers_mode === "on" : modes.invoices_mode !== "off";
}

/**
 * The postings that need attention of the kinds that are on: what the
 * erpnext.attention watcher and the setup page's notice count (ADR-012
 * D38). One of a kind that is off still shows in the Needs attention
 * filter and its count, but no one can retry it until its kind is on.
 */
export function attentionOn(counts: Pick<PostingCounts, "attentionByKind">, modes: PostingModes | null): number {
  return (Object.keys(counts.attentionByKind) as PostingKind[])
    .filter((kind) => postingKindOn(kind, modes))
    .reduce((n, kind) => n + counts.attentionByKind[kind], 0);
}

export type SaveSelectionValues = {
  customersMode: "off" | "on";
  invoicesMode: "off" | "draft";
  /** Null for none. */
  cutoverDate: string | null;
};

/** What fn_erpnext_retry_posting answers (20261215110000 header item 3f). */
export type RetryAnswer = {
  outcome: "retried" | "unchanged";
  status: "pending";
  waits_for: "plugins" | "connection_test" | "mapping" | "customer" | "cutover" | "backoff" | null;
};

export interface ErpnextRepository {
  /** ERPNext's plugin state for the organization; throws when it cannot be read. */
  isPluginEnabled(organizationId: string): Promise<boolean>;
  /** The organization's connection, or null when none is saved or the caller may not read it. */
  readConnection(organizationId: string): Promise<ErpnextOutcome<ErpnextConnectionRecord | null>>;
  saveConnection(organizationId: string, values: SaveConnectionValues): Promise<ErpnextOutcome<ErpnextConnectionRecord>>;
  /** The organization's mapping, or null when none is saved or the caller may not read it. */
  readMapping(organizationId: string): Promise<ErpnextOutcome<StoredMapping | null>>;
  /** Saves the whole mapping; answers the version it now has, unchanged when nothing changed. */
  saveMapping(organizationId: string, values: SaveMappingValues): Promise<ErpnextOutcome<{ version: number }>>;
  /** The connection with its selection, or null when none is saved or the caller may not read it. */
  readSetupConnection(organizationId: string): Promise<ErpnextOutcome<SetupConnectionRecord | null>>;
  /** When the mapping last changed, or null when none is saved. */
  readMappingChangedAt(organizationId: string): Promise<ErpnextOutcome<string | null>>;
  /** The job's record of the organization's last run, or null before its first. */
  readSyncState(organizationId: string): Promise<ErpnextOutcome<SyncStateRecord | null>>;
  listPostings(organizationId: string, query: PostingPageQuery): Promise<ErpnextOutcome<PostingPage>>;
  countPostings(organizationId: string, options: PostingCountOptions): Promise<ErpnextOutcome<PostingCounts>>;
  /** One posting of the organization, or null. */
  getPosting(organizationId: string, postingId: string): Promise<ErpnextOutcome<PostingRecord | null>>;
  saveSelection(organizationId: string, values: SaveSelectionValues): Promise<ErpnextOutcome<SetupConnectionRecord>>;
  retryPosting(organizationId: string, postingId: string): Promise<ErpnextOutcome<RetryAnswer>>;
}

export interface ErpnextServiceStore {
  /**
   * The connection's decrypted secret, or null when the stored connection no
   * longer has this version, address and key.
   */
  readSecret(
    organizationId: string,
    connection: Pick<ErpnextConnectionRecord, "version" | "base_url" | "api_key">
  ): Promise<ErpnextOutcome<string | null>>;
  /** Records a test's result for the version tested, with the person who ran it as the actor. */
  recordVerification(
    organizationId: string,
    version: number,
    ok: boolean,
    actorUserId: string
  ): Promise<ErpnextOutcome<ErpnextConnectionRecord>>;
}
