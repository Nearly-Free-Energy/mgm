/**
 * Supabase implementation of `ErpnextRepository` (../repository.ts) on the
 * caller's own client, handed to it by composeErpnext. Nothing here builds a
 * service-role client: that is ./connection-secret.ts alone.
 */
import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import { ERPNEXT_PLUGIN_NAME } from "@/lib/plugins/bundled";
import { isPluginEnabledForOrg } from "@/lib/plugins/state";
import type { StoredMapping } from "../mapping";
import {
  HELD_FOR_CUSTOMER,
  POSTING_FILTERS,
  type ErpnextConnectionRecord,
  type ErpnextOutcome,
  type ErpnextRepository,
  type PostingCounts,
  type PostingFilter,
  type PostingRecord,
  type RetryAnswer,
  type SetupConnectionRecord,
  type SyncStateRecord,
} from "../repository";
import type { PostingKind } from "../source-id";
import type { PostingStatus } from "../sync-repository";
import { outcome } from "./outcome";

export const CONNECTION_COLUMNS = "org_id, base_url, company, api_key, version, verified_at, verified_version";
export const SETUP_CONNECTION_COLUMNS = `${CONNECTION_COLUMNS}, customers_mode, invoices_mode, cutover_date`;

/** The columns of a posting the pages read (PostingRecord). */
export const POSTING_COLUMNS =
  "id, kind, source_id, status, attempt_count, next_retry_at, last_error_code, remote_doctype, remote_name, " +
  "connection_version, create_base_url, create_company, customer_posting_id, updated_at, retried_at";

/**
 * A change time as PostgREST writes it, so a cursor puts it back exactly:
 * the date, the time with up to six decimals, and the offset.
 */
const TIMESTAMP_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2})$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * A filter as a PostgREST `or` clause (POSTING_FILTERS in ../repository.ts):
 * its statuses, and the held postings it takes. A held posting always
 * carries a code (fn_erpnext_settle), but one with none is counted as
 * waiting rather than lost.
 */
function filterClause(show: PostingFilter): string {
  const filter = POSTING_FILTERS[show];
  const parts = [`status.in.(${filter.statuses.join(",")})`];
  if (filter.held === "customer") parts.push(`and(status.eq.held,last_error_code.eq.${HELD_FOR_CUSTOMER})`);
  if (filter.held === "other") {
    parts.push(`and(status.eq.held,or(last_error_code.is.null,last_error_code.neq.${HELD_FOR_CUSTOMER}))`);
  }
  return parts.join(",");
}

type CountAnswer = { count: number | null; error: { code?: string; details?: string | null; message?: string } | null };

function counted(answer: CountAnswer): ErpnextOutcome<number> {
  if (answer.error) return outcome<number>({ data: null, error: answer.error });
  return { data: answer.count ?? 0, error: null };
}

/**
 * The mapping as fn_erpnext_mapping_snapshot hands it: its names and its
 * two lists in one read, under the staff read policies, with a cost centre
 * whose microgrid has moved to another organization left out
 * (20261214120000 header item 2). Every read of the mapping goes through
 * that function, never the tables alone, which would include such a row.
 */
export type MappingRead = {
  version: number;
  receivable_account: string;
  income_account: string;
  tax_account: string | null;
  energy_item: string;
  service_charge_item: string | null;
  line_shape: StoredMapping["lineShape"];
  customer_group: string | null;
  territory: string | null;
  customer_contact: boolean;
  cost_centers: { microgrid_id: string; cost_center: string }[];
  tier_items: { tier: number; item: string }[];
};

export function storedMapping(row: MappingRead): StoredMapping {
  return {
    version: row.version,
    receivableAccount: row.receivable_account,
    incomeAccount: row.income_account,
    taxAccount: row.tax_account,
    energyItem: row.energy_item,
    serviceChargeItem: row.service_charge_item,
    lineShape: row.line_shape,
    customerGroup: row.customer_group,
    territory: row.territory,
    customerContact: row.customer_contact,
    costCenters: Object.fromEntries(row.cost_centers.map((c) => [c.microgrid_id, c.cost_center])),
    tierItems: Object.fromEntries(row.tier_items.map((t) => [t.tier, t.item])),
  };
}

export function createSupabaseErpnextRepository(supabase: SupabaseClient): ErpnextRepository {
  return {
    isPluginEnabled: (organizationId) => isPluginEnabledForOrg(supabase, organizationId, ERPNEXT_PLUGIN_NAME),

    async readConnection(organizationId) {
      // Under the staff read policy: the caller's own organization only.
      const answer = await supabase
        .from("erpnext_connections")
        .select(CONNECTION_COLUMNS)
        .eq("org_id", organizationId)
        .maybeSingle<ErpnextConnectionRecord>();
      return outcome<ErpnextConnectionRecord | null>(answer, { nullable: true });
    },

    async saveConnection(organizationId, values) {
      const answer = await supabase.rpc("fn_erpnext_save_connection", {
        _org_id: organizationId,
        _base_url: values.baseUrl,
        _company: values.company,
        _api_key: values.apiKey,
        // Left out of the call, not sent as null, when the person typed no
        // new secret: the function's default keeps the saved one.
        ...(values.apiSecret === null ? {} : { _api_secret: values.apiSecret }),
      });
      const saved = outcome<ErpnextConnectionRecord>(answer);
      if (saved.error) return saved;
      const { org_id, base_url, company, api_key, version, verified_at, verified_version } = saved.data;
      return { data: { org_id, base_url, company, api_key, version, verified_at, verified_version }, error: null };
    },

    async readMapping(organizationId) {
      // Under the staff read policies: the caller's own organization only,
      // NULL for none saved or one the caller does not reach.
      const answer = await supabase.rpc("fn_erpnext_mapping_snapshot", { _org_id: organizationId });
      const read = outcome<MappingRead | null>(
        { data: answer.data as unknown as MappingRead | null, error: answer.error },
        { nullable: true }
      );
      if (read.error) return read;
      return { data: read.data ? storedMapping(read.data) : null, error: null };
    },

    async readSetupConnection(organizationId) {
      const answer = await supabase
        .from("erpnext_connections")
        .select(SETUP_CONNECTION_COLUMNS)
        .eq("org_id", organizationId)
        .maybeSingle<SetupConnectionRecord>();
      return outcome<SetupConnectionRecord | null>(answer, { nullable: true });
    },

    async readMappingChangedAt(organizationId) {
      const answer = await supabase
        .from("erpnext_mappings")
        .select("updated_at")
        .eq("org_id", organizationId)
        .maybeSingle<{ updated_at: string }>();
      const read = outcome<{ updated_at: string } | null>(answer, { nullable: true });
      if (read.error) return read;
      return { data: read.data?.updated_at ?? null, error: null };
    },

    async readSyncState(organizationId) {
      const answer = await supabase
        .from("erpnext_sync_state")
        .select("last_attempt_at, last_ok_at, last_code")
        .eq("org_id", organizationId)
        .maybeSingle<SyncStateRecord>();
      return outcome<SyncStateRecord | null>(answer, { nullable: true });
    },

    async listPostings(organizationId, query) {
      // Filtered by organization here: a super admin's read policy shows every organization's postings.
      let request = supabase
        .from("erpnext_postings")
        .select(POSTING_COLUMNS)
        .eq("org_id", organizationId)
        .or(filterClause(query.show));
      const after = query.after;
      if (after && TIMESTAMP_RE.test(after.updatedAt) && UUID_RE.test(after.id)) {
        // Newest first by change time, then id: the rows after the cursor's.
        request = request.or(
          `updated_at.lt."${after.updatedAt}",and(updated_at.eq."${after.updatedAt}",id.lt.${after.id})`
        );
      }
      const answer = await request
        .order("updated_at", { ascending: false })
        .order("id", { ascending: false })
        .limit(query.limit + 1)
        .returns<PostingRecord[]>();
      const read = outcome<PostingRecord[]>(answer);
      if (read.error) return read;
      const postings = read.data.slice(0, query.limit);
      const last = postings[postings.length - 1];
      const next = read.data.length > query.limit && last ? { updatedAt: last.updated_at, id: last.id } : null;

      const customerIds = [...new Set(postings.map((p) => p.customer_posting_id).filter((v): v is string => v !== null))];
      const customers: Record<string, { status: PostingStatus; named: boolean }> = {};
      if (customerIds.length > 0) {
        const linked = await supabase
          .from("erpnext_postings")
          .select("id, status, remote_name")
          .eq("org_id", organizationId)
          .in("id", customerIds)
          .returns<{ id: string; status: PostingStatus; remote_name: string | null }[]>();
        const rows = outcome(linked);
        if (rows.error) return rows;
        for (const row of rows.data) customers[row.id] = { status: row.status, named: row.remote_name !== null };
      }
      return { data: { postings, customers, next }, error: null };
    },

    async countPostings(organizationId, options) {
      const count = (show: PostingFilter | "skipped", kind?: PostingKind) => {
        const query = supabase
          .from("erpnext_postings")
          .select("id", { count: "exact", head: true })
          .eq("org_id", organizationId)
          .or(show === "skipped" ? "status.eq.skipped" : filterClause(show));
        return kind === undefined ? query : query.eq("kind", kind);
      };
      const named = supabase
        .from("erpnext_postings")
        .select("id", { count: "exact", head: true })
        .eq("org_id", organizationId)
        .not("remote_name", "is", null);
      const kinds = options.waitingKinds ?? [];
      // Only what waits for the job: an invoice whose bill is before the
      // cut-over is skipped, and one held for its customer waits for a
      // person, so both are left out (fn_erpnext_waiting_count,
      // 20261215110000 header item 7), read with the caller's own client.
      const waitingBefore =
        options.waitingBefore !== undefined && kinds.length > 0
          ? supabase
              .rpc("fn_erpnext_waiting_count", { _org_id: organizationId, _before: options.waitingBefore, _kinds: [...kinds] })
              .then((answer) => outcome<number>(answer))
          : null;
      // Attention by kind, so the watcher and the notice can leave out a kind
      // that is off (attentionOn, ADR-012 D38); the filter's count is their sum.
      const answers = await Promise.all([
        count("attention", "customer"),
        count("attention", "sales_invoice"),
        count("waiting"),
        count("recorded"),
        count("skipped"),
        named,
      ]);
      const values: number[] = [];
      for (const answer of answers) {
        const n = counted(answer);
        if (n.error) return n;
        values.push(n.data);
      }
      let before: number | undefined;
      if (waitingBefore) {
        const n = await waitingBefore;
        if (n.error) return n;
        before = n.data;
      }
      const [attentionCustomers, attentionInvoices, waiting, recorded, skipped, namedCount] = values;
      const counts: PostingCounts = {
        attention: attentionCustomers + attentionInvoices,
        attentionByKind: { customer: attentionCustomers, sales_invoice: attentionInvoices },
        waiting,
        recorded,
        skipped,
        named: namedCount,
        waitingBefore: options.waitingBefore === undefined ? null : (before ?? 0),
      };
      return { data: counts, error: null };
    },

    async getPosting(organizationId, postingId) {
      const answer = await supabase
        .from("erpnext_postings")
        .select(POSTING_COLUMNS)
        .eq("org_id", organizationId)
        .eq("id", postingId)
        .maybeSingle<PostingRecord>();
      return outcome<PostingRecord | null>(answer, { nullable: true });
    },

    async saveSelection(organizationId, values) {
      const answer = await supabase.rpc("fn_erpnext_save_selection", {
        _org_id: organizationId,
        _customers_mode: values.customersMode,
        _invoices_mode: values.invoicesMode,
        // Left out for none: the function's default is no date.
        ...(values.cutoverDate === null ? {} : { _cutover_date: values.cutoverDate }),
      });
      const saved = outcome<SetupConnectionRecord>(answer);
      if (saved.error) return saved;
      const { org_id, base_url, company, api_key, version, verified_at, verified_version, customers_mode, invoices_mode, cutover_date } =
        saved.data;
      return {
        data: { org_id, base_url, company, api_key, version, verified_at, verified_version, customers_mode, invoices_mode, cutover_date },
        error: null,
      };
    },

    async retryPosting(organizationId, postingId) {
      const answer = await supabase.rpc("fn_erpnext_retry_posting", { _org_id: organizationId, _posting_id: postingId });
      const rows = outcome<RetryAnswer[]>(answer as { data: RetryAnswer[] | null; error: CountAnswer["error"] });
      if (rows.error) return rows;
      const [row] = rows.data;
      if (!row) return { data: null, error: { message: "The database returned no value" } };
      return { data: row, error: null };
    },

    async saveMapping(organizationId, values) {
      const answer = await supabase.rpc("fn_erpnext_save_mapping", {
        _org_id: organizationId,
        _receivable_account: values.receivableAccount,
        _income_account: values.incomeAccount,
        _tax_account: values.taxAccount,
        _energy_item: values.energyItem,
        _service_charge_item: values.serviceChargeItem,
        _line_shape: values.lineShape,
        _customer_group: values.customerGroup,
        _territory: values.territory,
        _customer_contact: values.customerContact,
        _cost_centers: values.costCenters.map((c) => ({ microgrid_id: c.microgridId, cost_center: c.costCenter })),
        _tier_items: values.tierItems.map((t) => ({ tier: t.tier, item: t.item })),
      });
      const saved = outcome<{ version: number }>(answer);
      if (saved.error) return saved;
      return { data: { version: saved.data.version }, error: null };
    },
  };
}
