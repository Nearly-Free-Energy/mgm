/**
 * The erpnext-sync job's database calls (RFC #494 § 4.4, § 5.3; migration
 * 20261215100000): the ten worker functions, each of which checks a live
 * lease of the job's worker and its run before it reads or writes anything
 * (fn_worker_lease_live), and the two reads with no lease check, the stored
 * mapping and the connection's secret (../sync-repository.ts says why).
 *
 * The client is the job route's own (src/app/api/workers/erpnext-sync/
 * route.ts), the only one the functions are granted to, and every call
 * names the leased worker and run, so nothing here is a person's. This
 * module builds no client (import-boundary.test.ts), converts between the
 * database's rows and the job's types, and keeps nothing a database error
 * said but its DETAIL, and that only when it has a code's shape (refused).
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import type { WorkerLease } from "@/lib/runtime/worker-lease";
import type { StoredMapping } from "../mapping";
import {
  ErpnextSyncError,
  type BeginCreateAnswer,
  type ClaimRow,
  type CustomerMissingAnswer,
  type DueOrganization,
  type EnqueueAnswer,
  type ErpnextSyncRepository,
  type PostingStatus,
  type RecordRemoteAnswer,
} from "../sync-repository";
import { storedMapping, type MappingRead } from "./supabase-repository";

type RpcError = { message: string; details?: string | null } | null;

/**
 * The shape of the DETAIL codes the job's functions and the lease check
 * raise (lower case, digits and underscores). Postgres's own DETAIL for
 * any other error (a foreign key's "Key (org_id)=(…) is not present …", a
 * check's "Failing row contains (…)") and PostgREST's free text do not
 * have it, and can quote values.
 */
const DETAIL_CODE = /^[a-z][a-z0-9_]{0,63}$/;

function refused(step: string, error: NonNullable<RpcError>): ErpnextSyncError {
  // Only a DETAIL that is a code is kept: anything else can quote values.
  const code = typeof error.details === "string" && DETAIL_CODE.test(error.details) ? error.details : null;
  return new ErpnextSyncError(`erpnext-sync ${step} failed`, code);
}

function rows<T>(step: string, answer: { data: unknown; error: RpcError }): T[] {
  if (answer.error) throw refused(step, answer.error);
  if (answer.data === null || answer.data === undefined) return [];
  return (Array.isArray(answer.data) ? answer.data : [answer.data]) as T[];
}

function single<T>(step: string, answer: { data: unknown; error: RpcError }): T {
  if (answer.error) throw refused(step, answer.error);
  return answer.data as T;
}

type DueRow = {
  org_id: string;
  base_url: string;
  company: string;
  api_key: string;
  connection_version: number;
  customers_mode: "off" | "on";
  invoices_mode: "off" | "draft";
  cutover_date: string;
  scan_after_id: string | null;
  claimable: number;
};

type ClaimDbRow = {
  disposition: "claimed" | "skipped" | "held" | "blocked" | "failed" | "stale";
  posting_id: string | null;
  source_id: string | null;
  attempt_count: number | null;
  remote_name: string | null;
  create_connection_version: number | null;
  customer_remote_name: string | null;
  error_code: string | null;
};

function claimRow(row: ClaimDbRow): ClaimRow {
  switch (row.disposition) {
    case "stale":
      return { disposition: "stale" };
    case "skipped":
      return { disposition: "skipped", postingId: row.posting_id!, errorCode: "before_cutover" };
    case "held":
      return { disposition: "held", postingId: row.posting_id!, errorCode: "customer_blocked" };
    case "blocked":
      return { disposition: "blocked", postingId: row.posting_id!, errorCode: "connection_changed" };
    case "failed":
      return { disposition: "failed", postingId: row.posting_id!, errorCode: "attempts_exhausted" };
    case "claimed":
      return {
        disposition: "claimed",
        postingId: row.posting_id!,
        sourceId: row.source_id!,
        attemptCount: row.attempt_count ?? 0,
        remoteName: row.remote_name,
        createConnectionVersion: row.create_connection_version,
        customerRemoteName: row.customer_remote_name,
      };
  }
  throw new ErpnextSyncError("erpnext-sync claim answered an unknown disposition", null);
}

export function createErpnextSyncRepository(
  supabase: SupabaseClient,
  lease: Pick<WorkerLease, "workerId" | "runId">
): ErpnextSyncRepository {
  const run = { _worker: lease.workerId, _run: lease.runId };

  return {
    async due(limit) {
      const answer = await supabase.rpc("fn_erpnext_sync_due", { ...run, _limit: limit });
      return rows<DueRow>("due", answer).map(
        (row): DueOrganization => ({
          orgId: row.org_id,
          baseUrl: row.base_url,
          company: row.company,
          apiKey: row.api_key,
          connectionVersion: row.connection_version,
          customersMode: row.customers_mode,
          invoicesMode: row.invoices_mode,
          cutoverDate: row.cutover_date,
          scanAfterId: row.scan_after_id,
          claimable: row.claimable,
        })
      );
    },

    async begin(organizationId) {
      const answer = await supabase.rpc("fn_erpnext_sync_begin", { ...run, _org: organizationId });
      if (answer.error) throw refused("begin", answer.error);
    },

    async enqueue(organizationId, billIds) {
      const answer = await supabase.rpc("fn_erpnext_enqueue", { ...run, _org: organizationId, _bills: [...billIds] });
      const [row] = rows<{ customers_added: number; invoices_added: number; skipped_before_cutover: number; claimable: number }>(
        "enqueue",
        answer
      );
      if (!row) throw new ErpnextSyncError("erpnext-sync enqueue answered nothing", null);
      const added: EnqueueAnswer = {
        customersAdded: row.customers_added,
        invoicesAdded: row.invoices_added,
        skippedBeforeCutover: row.skipped_before_cutover,
        claimable: row.claimable,
      };
      return added;
    },

    async claim(organizationId, kind, connectionVersion, mappingVersion, limit) {
      const answer = await supabase.rpc("fn_erpnext_claim", {
        ...run,
        _org: organizationId,
        _kind: kind,
        _connection_version: connectionVersion,
        _mapping_version: mappingVersion,
        _limit: limit,
      });
      return rows<ClaimDbRow>("claim", answer).map(claimRow);
    },

    async beginCreate(postingId, connectionVersion) {
      const answer = await supabase.rpc("fn_erpnext_begin_create", {
        ...run,
        _posting: postingId,
        _connection_version: connectionVersion,
      });
      return single<BeginCreateAnswer>("begin_create", answer);
    },

    async recordRemote(postingId, remoteName, books) {
      const answer = await supabase.rpc("fn_erpnext_record_remote", {
        ...run,
        _posting: postingId,
        _remote_name: remoteName,
        _base_url: books.baseUrl,
        _company: books.company,
      });
      return single<RecordRemoteAnswer>("record_remote", answer);
    },

    async settle(postingId, settlement) {
      if (settlement.outcome === "create_refused") {
        const refusedAnswer = await supabase.rpc("fn_erpnext_create_refused", { ...run, _posting: postingId });
        return single<PostingStatus>("create_refused", refusedAnswer);
      }
      const code = "code" in settlement ? settlement.code : null;
      const postedTotal = "postedTotal" in settlement ? settlement.postedTotal : null;
      const answer = await supabase.rpc("fn_erpnext_settle", {
        ...run,
        _posting: postingId,
        _outcome: settlement.outcome,
        _code: code,
        _posted_total: postedTotal,
      });
      return single<PostingStatus>("settle", answer);
    },

    async releaseUnstarted(postingIds) {
      const answer = await supabase.rpc("fn_erpnext_release_unstarted", { ...run, _postings: [...postingIds] });
      return single<number>("release_unstarted", answer);
    },

    async customerMissing(postingId, customerRemoteName) {
      const answer = await supabase.rpc("fn_erpnext_customer_missing", {
        ...run,
        _posting: postingId,
        _remote_name: customerRemoteName,
      });
      return single<CustomerMissingAnswer>("customer_missing", answer);
    },

    async mark(organizationId, code, scanAfterId) {
      const answer = await supabase.rpc("fn_erpnext_sync_mark", {
        ...run,
        _org: organizationId,
        _code: code,
        _scan_after_id: scanAfterId,
      });
      if (answer.error) throw refused("mark", answer.error);
    },

    async readMapping(organizationId): Promise<StoredMapping | null> {
      // Through fn_erpnext_mapping_snapshot, as every read of the mapping
      // goes (20261214120000 header item 2): it leaves out a cost centre
      // whose microgrid has moved to another organization, which a read of
      // the tables alone would include. The function takes the organization.
      const answer = await supabase.rpc("fn_erpnext_mapping_snapshot", { _org_id: organizationId });
      if (answer.error) throw refused("read_mapping", answer.error);
      const read = answer.data as unknown as MappingRead | null;
      return read ? storedMapping(read) : null;
    },

    async readSecret(organizationId, connection) {
      const answer = await supabase.rpc("fn_erpnext_connection_secret", {
        _org_id: organizationId,
        _version: connection.version,
        _base_url: connection.baseUrl,
        _api_key: connection.apiKey,
      });
      if (answer.error) throw refused("read_secret", answer.error);
      return (answer.data as string | null) ?? null;
    },
  };
}
