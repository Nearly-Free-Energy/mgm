/**
 * erpnext_sync.test.ts (migration 20261215100000; RFC #494 § 4.4, § 5.3,
 * § 14 amendments 6 and 8; the decisions of 14 December 2026 on #494, item
 * 4)
 *
 * The ERPNext plugin's job, against a live local Supabase:
 *   - definitions and privileges: the job (fn_worker_job_spec, its worker
 *     and 'created' event, its cron entry, the tick's refusal while Vault
 *     lacks its URL); the ten worker functions SECURITY DEFINER, owned by
 *     postgres, search_path pinned, executable by service_role alone; the
 *     tick and the shared predicate by no API role; erpnext_sync_state read
 *     by staff only and written by no API role;
 *   - through the database API: anon, a signed-in person and an agent token
 *     refused the worker functions; the service role refused without a
 *     live lease of the job's worker (a settled run, another job's worker,
 *     an expired lease), and its malformed arguments refused before the
 *     lease is asked;
 *   - each function's rules, through the job's repository
 *     (createErpnextSyncRepository) on the service client with a real
 *     lease: what is due and in what order; enqueue's postings, its
 *     refusals and the cut-over; the claim's rule (customers first, the
 *     cut-over, held postings, the repair guard, exhausted postings, the
 *     run and its lease, SKIP LOCKED, stale versions); begin_create;
 *     record_remote, including a person's save of a new address waiting
 *     for it and then refused as in use (amendment 6); settle's outcomes and
 *     backoff; release_unstarted; sync_mark;
 *   - end to end through the job's TypeScript (runErpnextSync in
 *     composeWorker scopes, with fake books): customers and invoices
 *     recorded, a bill not yet numbered held, and the run settled.
 *
 * Self-fixturing; honors `SKIP_RLS_TESTS=1` for runs without local Supabase.
 */

import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  assertEnvironmentReady,
  shouldSkip,
  serviceClient,
  cleanupTestData,
  createTestUser,
  clientAs,
  mintAgentJwt,
  runAsDatabaseOwner,
  runAsDatabaseOwnerInBackground,
  raceAgainstHeldTransaction,
  testAnonKey,
  type TestUser,
} from "./rls.helpers";
import { leaseWorkerRun, settleWorkerRun, type WorkerLease } from "@/lib/runtime/worker-lease";
import { ERPNEXT_SYNC_JOB } from "@/lib/runtime/worker-jobs";
import { composeWorker } from "@/lib/runtime/worker";
import { BillingPlugin } from "@/lib/billing/compose";
import { CommunityManagementPlugin } from "@/lib/community-management/compose";
import { ErpnextPlugin } from "@/lib/erpnext/compose";
import { createErpnextSyncRepository } from "@/lib/erpnext/infrastructure/sync-repository";
import { runErpnextSync, type WithSyncOrganization } from "@/lib/erpnext/sync-run";
import type { ErpnextSyncRepository } from "@/lib/erpnext/sync-repository";
import { FakeBooks } from "@/lib/erpnext/__tests__/sync-fakes";

const skip = shouldSkip();
const desc = skip ? describe.skip : describe;

if (skip) {
  console.log("[erpnext_sync] SKIP_RLS_TESTS=1 — skipping suite.");
}

const id = (group: number, n: number) => `e2950000-0000-4000-80${String(group).padStart(2, "0")}-${String(n).padStart(12, "0")}`;

const F = {
  orgA: id(0, 1),
  orgB: id(0, 2),
  orgOff: id(0, 3),
  orgBillingOff: id(0, 4),
  orgCmOff: id(0, 5),
  orgUnverified: id(0, 6),
  orgModesOff: id(0, 7),
  commA: id(1, 1),
  commABare: id(1, 2),
  commB: id(1, 3),
  mgA: id(2, 1),
  mgABare: id(2, 2),
  mgB: id(2, 3),
  rateA: id(3, 1),
  rateABare: id(3, 2),
  rateB: id(3, 3),
  tA1: id(5, 1),
  tA2: id(5, 2),
  tABare: id(5, 3),
  tB: id(5, 4),
  pA: id(6, 1),
  pABare: id(6, 2),
  pADraft: id(6, 3),
  pB: id(6, 4),
  bA1: id(7, 1),
  bA2: id(7, 2),
  bABare: id(7, 3),
  bADraft: id(7, 4),
  bB: id(7, 5),
};
const ORGS = [F.orgA, F.orgB, F.orgOff, F.orgBillingOff, F.orgCmOff, F.orgUnverified, F.orgModesOff];

const STAMP = Date.now();
const EMAIL = {
  managerA: `erp-sync-a-${STAMP}@test.local`,
  managerB: `erp-sync-b-${STAMP}@test.local`,
  tenant: `erp-sync-t-${STAMP}@test.local`,
};

const BOOKS = { baseUrl: "https://books.example.test", company: "Example Co" };
const FUNCTIONS = [
  "fn_erpnext_sync_due(uuid,uuid,integer)",
  "fn_erpnext_sync_begin(uuid,uuid,uuid)",
  "fn_erpnext_enqueue(uuid,uuid,uuid,uuid[])",
  "fn_erpnext_claim(uuid,uuid,uuid,text,integer,integer,integer)",
  "fn_erpnext_begin_create(uuid,uuid,uuid,integer)",
  "fn_erpnext_record_remote(uuid,uuid,uuid,text,text,text)",
  "fn_erpnext_settle(uuid,uuid,uuid,text,text,numeric)",
  "fn_erpnext_release_unstarted(uuid,uuid,uuid[])",
  "fn_erpnext_customer_missing(uuid,uuid,uuid,text)",
  "fn_erpnext_sync_mark(uuid,uuid,uuid,text,uuid)",
];

let svc: SupabaseClient;
let managerA: TestUser;
let managerB: TestUser;
let tenantUser: TestUser;
let issueDate: string;
let workerId: string;

type RpcError = { code?: string; message?: string; details?: string } | null;
type Posting = {
  id: string;
  kind: string;
  source_id: string;
  status: string;
  attempt_count: number;
  run_id: string | null;
  lease_expires_at: string | null;
  connection_version: number | null;
  create_base_url: string | null;
  create_company: string | null;
  mapping_version: number | null;
  customer_posting_id: string | null;
  remote_name: string | null;
  last_error_code: string | null;
  next_retry_at: string | null;
  posted_total: number | null;
};

// ── Helpers ─────────────────────────────────────────────────────────────

function ownerRows<T>(sql: string): T[] {
  const result = runAsDatabaseOwner(sql);
  if (!result.ok) throw new Error(`[erpnext_sync] owner query failed: ${result.output}`);
  const parsed = JSON.parse(result.stdout) as T[] | { rows?: T[] };
  return Array.isArray(parsed) ? parsed : (parsed.rows ?? []);
}

/** Runs statements as the owner, in one DO block (one statement for the CLI). */
function ownerExec(sql: string): void {
  const result = runAsDatabaseOwner(`DO $owner$ BEGIN\n${sql.trim().replace(/;+$/, "")};\nEND $owner$`);
  if (!result.ok) throw new Error(`[erpnext_sync] owner statement failed: ${result.output}`);
}

function expectRefused(error: RpcError, code: string, detail: string) {
  expect(error?.details, JSON.stringify(error)).toBe(detail);
  expect(error?.code).toBe(code);
}

function expectDenied(error: RpcError) {
  expect(
    error?.code === "42501" || error?.code === "PGRST202" || error?.message?.toLowerCase().includes("permission denied"),
    JSON.stringify(error),
  ).toBe(true);
}

async function insertOrThrow(table: string, rows: Record<string, unknown> | Record<string, unknown>[]): Promise<void> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { error } = await svc.from(table).insert(rows as any);
  if (error) throw new Error(`[erpnext_sync] fixture insert failed on ${table}: ${error.message}`);
}

async function close(client: SupabaseClient, periodId: string): Promise<void> {
  const review = await client.rpc("fn_billing_period_close_review", { _period_id: periodId });
  if (review.error) throw new Error(review.error.message);
  const r = review.data as { digest: string; acknowledgements: string[] };
  const closed = await client.rpc("fn_close_billing_period", { _period_id: periodId, _digest: r.digest, _acknowledged: r.acknowledgements });
  if (closed.error) throw new Error(`[erpnext_sync] close failed: ${closed.error.message}`);
}

/** Ends any open run of the job's worker, then leases a fresh one. */
async function lease(): Promise<WorkerLease> {
  ownerExec(
    `UPDATE public.mgm_worker_runs SET outcome = 'failed', ended_at = now(), error_code = 'test_cleared'
      WHERE worker_id = '${workerId}' AND outcome IS NULL`,
  );
  const answer = await leaseWorkerRun(svc, ERPNEXT_SYNC_JOB);
  if (answer.status !== "leased") throw new Error(`[erpnext_sync] no lease: ${answer.status}`);
  return answer.lease;
}

function endRun(run: Pick<WorkerLease, "runId">): void {
  ownerExec(
    `UPDATE public.mgm_worker_runs SET outcome = 'failed', ended_at = now(), error_code = 'test_cleared'
      WHERE id = '${run.runId}' AND outcome IS NULL`,
  );
}

function rpcArgs(l: WorkerLease) {
  return { _worker: l.workerId, _run: l.runId };
}

async function postings(orgId = F.orgA): Promise<Posting[]> {
  const { data, error } = await svc.from("erpnext_postings").select("*").eq("org_id", orgId).order("kind").order("source_id");
  if (error) throw new Error(error.message);
  return data as Posting[];
}

async function posting(kind: string, sourceId: string): Promise<Posting> {
  const { data, error } = await svc.from("erpnext_postings").select("*").eq("org_id", F.orgA).eq("kind", kind).eq("source_id", sourceId).single();
  if (error) throw new Error(error.message);
  return data as Posting;
}

/** The connection and mapping of orgA as the tests start from, every posting and sync state of the fixtures gone. */
function resetA(): void {
  ownerExec(`
    DELETE FROM public.erpnext_postings WHERE org_id IN (${ORGS.map((o) => `'${o}'`).join(", ")});
    DELETE FROM public.erpnext_sync_state WHERE org_id IN (${ORGS.map((o) => `'${o}'`).join(", ")});
    UPDATE public.erpnext_connections
       SET base_url = '${BOOKS.baseUrl}', company = '${BOOKS.company}', api_key = 'key1', version = 1,
           verified_at = now(), verified_version = 1, customers_mode = 'on', invoices_mode = 'draft',
           cutover_date = '${issueDate}'
     WHERE org_id = '${F.orgA}';
    UPDATE public.erpnext_mappings SET version = 1 WHERE org_id = '${F.orgA}';
    INSERT INTO public.mgm_plugins (org_id, plugin_name, version, enabled)
    VALUES ('${F.orgA}', 'erpnext', '0.1.0', true)
    ON CONFLICT (org_id, plugin_name) DO UPDATE SET enabled = true;
  `);
}

/** Enqueues orgA's three closed bills and records the three customers as posted. */
async function customersPosted(repo: ErpnextSyncRepository): Promise<void> {
  await repo.enqueue(F.orgA, [F.bA1, F.bA2, F.bABare]);
  const rows = await repo.claim(F.orgA, "customer", 1, 1, 10);
  for (const row of rows) {
    if (row.disposition !== "claimed") throw new Error("not claimed");
    await repo.recordRemote(row.postingId, `CUST-${row.sourceId.slice(-4)}`, BOOKS);
    await repo.settle(row.postingId, { outcome: "posted", postedTotal: null });
  }
}

/** Books that also answer the mapping check's lists, for the fixture's mapping. */
class CheckedBooks extends FakeBooks {
  async list(doctype: string, query?: { filters?: Record<string, unknown> }): Promise<Record<string, unknown>[]> {
    const filter = query?.filters?.name;
    const names = Array.isArray(filter) ? (filter[1] as string[]) : typeof filter === "string" ? [filter] : [];
    switch (doctype) {
      case "Company":
        return [{ name: BOOKS.company, default_currency: "UGX" }];
      case "Account":
        return names.map((name) => ({
          name,
          company: BOOKS.company,
          is_group: 0,
          disabled: 0,
          root_type: name.startsWith("Sales") ? "Income" : "Asset",
          account_type: name.startsWith("Debtors") ? "Receivable" : name.startsWith("VAT") ? "Tax" : null,
          account_currency: "UGX",
        }));
      case "Item":
        return names.map((name) => ({ name, disabled: 0, is_sales_item: 1, has_variants: 0, is_stock_item: 0, stock_uom: "kWh" }));
      case "Cost Center":
        return names.map((name) => ({ name, company: BOOKS.company, is_group: 0, disabled: 0 }));
      default:
        return [];
    }
  }
}

async function cleanupFixtures(): Promise<void> {
  await cleanupTestData({ orgIds: ORGS, userEmails: Object.values(EMAIL) });
}

// Each owner statement goes through the CLI, about half a second each.
desc("20261215100000_erpnext_sync.sql", { timeout: 60_000 }, () => {
  beforeAll(async () => {
    if (skip) return;
    await assertEnvironmentReady();
    svc = await serviceClient();
    await cleanupFixtures();

    await insertOrThrow(
      "organizations",
      ORGS.map((orgId, i) => ({ id: orgId, name: `ERPNext Sync Org ${i}` })),
    );
    await insertOrThrow("communities", [
      { id: F.commA, org_id: F.orgA, name: "Sync Comm A", invoice_prefix: "ESA", invoice_config: {} },
      { id: F.commABare, org_id: F.orgA, name: "Sync Comm A bare", invoice_prefix: null, invoice_config: {} },
      { id: F.commB, org_id: F.orgB, name: "Sync Comm B", invoice_prefix: "ESB", invoice_config: {} },
    ]);
    await insertOrThrow("microgrids", [
      { id: F.mgA, community_id: F.commA, name: "Sync MG A", currency: "UGX" },
      { id: F.mgABare, community_id: F.commABare, name: "Sync MG A bare", currency: "UGX" },
      { id: F.mgB, community_id: F.commB, name: "Sync MG B", currency: "UGX" },
    ]);
    const tariff = (rid: string, mg: string) => ({
      id: rid,
      microgrid_id: mg,
      tiers: [{ label: "T1", min_kwh: 1, max_kwh: null, rate_per_kwh: 500 }],
      service_charge: 1000,
      tax_rate: 0.18,
    });
    await insertOrThrow("rate_schedules", [tariff(F.rateA, F.mgA), tariff(F.rateABare, F.mgABare), tariff(F.rateB, F.mgB)]);
    await insertOrThrow("tenants", { id: F.tA1, microgrid_id: F.mgA, display_name: "Sync Tenant One", primary_phone: "+256700000911" });
    await insertOrThrow("tenants", { id: F.tA2, microgrid_id: F.mgA, display_name: "Sync Tenant Two", primary_phone: "+256700000912" });
    await insertOrThrow("tenants", { id: F.tABare, microgrid_id: F.mgABare, display_name: "Sync Tenant Bare", primary_phone: "+256700000913" });
    await insertOrThrow("tenants", { id: F.tB, microgrid_id: F.mgB, display_name: "Sync Tenant B", primary_phone: "+256700000914" });
    await insertOrThrow("billing_periods", [
      { id: F.pA, microgrid_id: F.mgA, start_date: "2026-11-01", end_date: "2026-11-30" },
      { id: F.pABare, microgrid_id: F.mgABare, start_date: "2026-11-01", end_date: "2026-11-30" },
      { id: F.pADraft, microgrid_id: F.mgA, start_date: "2026-12-01", end_date: "2026-12-31" },
      { id: F.pB, microgrid_id: F.mgB, start_date: "2026-11-01", end_date: "2026-11-30" },
    ]);
    // 10 kWh at 500 = 5,000; + 1,000 service = 6,000 net; 18% = 1,080; 7,080.
    const bill = (bid: string, period: string, tenant: string) => ({
      id: bid,
      billing_period_id: period,
      tenant_id: tenant,
      usage_kwh: 10,
      start_kwh: 0,
      end_kwh: 10,
      total_amount: 7080,
      tier_breakdown: [{ label: "T1", kwh: 10, amount: 5000 }],
    });
    await insertOrThrow("billing_line_items", [
      bill(F.bA1, F.pA, F.tA1),
      bill(F.bA2, F.pA, F.tA2),
      bill(F.bABare, F.pABare, F.tABare),
      bill(F.bADraft, F.pADraft, F.tA1),
      bill(F.bB, F.pB, F.tB),
    ]);

    managerA = await createTestUser({ email: EMAIL.managerA, role: "org_manager", scopeId: F.orgA });
    managerB = await createTestUser({ email: EMAIL.managerB, role: "org_manager", scopeId: F.orgB });
    tenantUser = await createTestUser({ email: EMAIL.tenant, role: "tenant", scopeType: "tenant", scopeId: F.tA1 });
    await close(managerA.client, F.pA);
    await close(managerA.client, F.pABare);
    await close(managerB.client, F.pB);

    const { data: issued } = await svc.from("billing_line_items").select("issue_date").eq("id", F.bA1).single();
    issueDate = (issued as { issue_date: string }).issue_date;

    const plugin = (org: string, name: string, enabled: boolean) =>
      `INSERT INTO public.mgm_plugins (org_id, plugin_name, version, enabled) VALUES ('${org}', '${name}', '0.1.0', ${enabled})
       ON CONFLICT (org_id, plugin_name) DO UPDATE SET enabled = ${enabled};`;
    const connection = (org: string, o: { verified?: boolean; customers?: string; invoices?: string; cutover?: string | null } = {}) =>
      `INSERT INTO public.erpnext_connections (org_id, base_url, company, api_key, version, verified_at, verified_version,
         customers_mode, invoices_mode, cutover_date)
       VALUES ('${org}', '${BOOKS.baseUrl}', '${BOOKS.company}', 'key1', 1,
         ${o.verified === false ? "NULL, NULL" : "now(), 1"}, '${o.customers ?? "on"}', '${o.invoices ?? "off"}',
         ${o.cutover === null ? "NULL" : `'${o.cutover ?? issueDate}'`});
       INSERT INTO public.erpnext_connection_secrets (org_id, secret_encrypted)
       VALUES ('${org}', public.fn_ems_encrypt_secret('s3cret-value'));`;
    ownerExec(`
      ${plugin(F.orgA, "erpnext", true)}
      ${plugin(F.orgB, "erpnext", true)}
      ${plugin(F.orgBillingOff, "erpnext", true)}
      ${plugin(F.orgBillingOff, "billing", false)}
      ${plugin(F.orgCmOff, "erpnext", true)}
      ${plugin(F.orgCmOff, "community-management", false)}
      ${plugin(F.orgUnverified, "erpnext", true)}
      ${plugin(F.orgModesOff, "erpnext", true)}
      ${connection(F.orgA, { invoices: "draft", cutover: issueDate })}
      ${connection(F.orgB)}
      ${connection(F.orgOff)}
      ${connection(F.orgBillingOff)}
      ${connection(F.orgCmOff)}
      ${connection(F.orgUnverified, { verified: false, customers: "off" })}
      ${connection(F.orgModesOff, { customers: "off" })}
      UPDATE public.erpnext_connections SET customers_mode = 'on' WHERE org_id = '${F.orgUnverified}';
      INSERT INTO public.erpnext_mappings (org_id, receivable_account, income_account, tax_account, energy_item,
        service_charge_item, line_shape)
      VALUES ('${F.orgA}', 'Debtors - EC', 'Sales - EC', 'VAT - EC', 'ELEC', 'SERVICE', 'quantity');
      INSERT INTO public.erpnext_mapping_cost_centers (org_id, microgrid_id, cost_center)
      VALUES ('${F.orgA}', '${F.mgA}', 'Site A - EC'), ('${F.orgA}', '${F.mgABare}', 'Site A bare - EC');
    `);
    workerId = ownerRows<{ id: string }>(`SELECT id FROM public.mgm_workers WHERE job = 'erpnext-sync' AND org_id IS NULL`)[0].id;
  }, 120_000);

  afterAll(async () => {
    if (skip) return;
    ownerExec(
      `UPDATE public.mgm_worker_runs SET outcome = 'failed', ended_at = now(), error_code = 'test_cleared'
        WHERE worker_id = (SELECT id FROM public.mgm_workers WHERE job = 'erpnext-sync') AND outcome IS NULL`,
    );
    await cleanupFixtures();
  }, 60_000);

  beforeEach(() => {
    if (!skip) resetA();
  });

  // ── Definitions and privileges ─────────────────────────────────────────

  it("defines the job: its spec, its one worker with a 'created' event, and its cron entry every 15 minutes", () => {
    expect(ownerRows(`SELECT (public.fn_worker_job_spec('erpnext-sync')).*`)).toEqual([
      { plugin: "erpnext", scope: "installation", kind: "application", failure_limit: 4, while_off: "skip" },
    ]);
    expect(
      ownerRows(`SELECT w.scope_type, w.org_id, w.label,
                        (SELECT count(*)::int FROM public.mgm_worker_events e
                          WHERE e.worker_id = w.id AND e.action = 'created' AND e.actor_user_id IS NULL) AS created
                   FROM public.mgm_workers w WHERE w.job = 'erpnext-sync'`),
    ).toEqual([{ scope_type: "installation", org_id: null, label: "ERPNext: record customers and invoices", created: 1 }]);
    expect(ownerRows(`SELECT schedule, command FROM cron.job WHERE jobname = 'mgm-erpnext-sync'`)).toEqual([
      { schedule: "*/15 * * * *", command: "SELECT public.fn_erpnext_sync_tick()" },
    ]);
  });

  it("the tick refuses while Vault has no URL for the route", () => {
    expect(ownerRows<{ n: number }>(`SELECT count(*)::int AS n FROM vault.decrypted_secrets WHERE name = 'mgm_erpnext_sync_url'`)).toEqual([{ n: 0 }]);
    const result = runAsDatabaseOwner(`SELECT public.fn_erpnext_sync_tick()`);
    expect(result.ok).toBe(false);
    expect(result.output).toContain("erpnext_sync_not_configured");
  });

  it("the ten worker functions are SECURITY DEFINER, owned by postgres, search_path pinned, and executable by service_role alone; the tick and the predicate by no API role", () => {
    const roles = ["anon", "authenticated", "service_role", "mgm_agent"];
    const rows = ownerRows<{ fn: string; definer: boolean; owner: string; config: string | null; roles: string | null }>(
      [...FUNCTIONS, "fn_erpnext_sync_tick()", "fn_erpnext_posting_due(erpnext_postings,integer,date)"]
        .map(
          (fn) => `SELECT '${fn}' AS fn, p.prosecdef AS definer, pg_get_userbyid(p.proowner) AS owner,
                          array_to_string(p.proconfig, ',') AS config,
                          (SELECT string_agg(r, ',' ORDER BY r) FROM unnest(ARRAY[${roles.map((r) => `'${r}'`).join(", ")}]) AS r
                            WHERE has_function_privilege(r, p.oid, 'EXECUTE')) AS roles
                     FROM pg_proc p WHERE p.oid = 'public.${fn}'::regprocedure`,
        )
        .join(" UNION ALL "),
    );
    for (const row of rows) {
      expect(row.owner, row.fn).toBe("postgres");
      expect(row.config, row.fn).toContain("search_path=public, pg_temp");
      if (row.fn.startsWith("fn_erpnext_posting_due")) {
        expect(row.definer, row.fn).toBe(false);
        expect(row.roles, row.fn).toBeNull();
      } else if (row.fn.startsWith("fn_erpnext_sync_tick")) {
        expect(row.definer, row.fn).toBe(true);
        expect(row.roles, row.fn).toBeNull();
      } else {
        expect(row.definer, row.fn).toBe(true);
        expect(row.roles, row.fn).toBe("service_role");
      }
    }
    expect(rows).toHaveLength(FUNCTIONS.length + 2);
    // The claim skips rows another transaction holds.
    expect(ownerRows<{ def: string }>(`SELECT pg_get_functiondef('public.${FUNCTIONS[3]}'::regprocedure) AS def`)[0].def).toContain(
      "FOR NO KEY UPDATE OF p SKIP LOCKED",
    );
  });

  it("erpnext_sync_state is read by staff of the organization only and written by no API role", async () => {
    const l = await lease();
    const repo = createErpnextSyncRepository(svc, l);
    await repo.mark(F.orgA, "incomplete", F.bA2);
    expect((await managerA.client.from("erpnext_sync_state").select("org_id, last_code, scan_after_id")).data).toEqual([
      { org_id: F.orgA, last_code: "incomplete", scan_after_id: F.bA2 },
    ]);
    expect((await managerB.client.from("erpnext_sync_state").select("org_id").eq("org_id", F.orgA)).data ?? []).toEqual([]);
    expect((await tenantUser.client.from("erpnext_sync_state").select("org_id")).data ?? []).toEqual([]);
    expectDenied((await clientAs(await mintAgentJwt(managerA.userId)).from("erpnext_sync_state").select("org_id")).error);
    for (const client of [managerA.client, svc]) {
      expectDenied((await client.from("erpnext_sync_state").update({ last_code: null }).eq("org_id", F.orgA).select("org_id")).error);
      expectDenied((await client.from("erpnext_sync_state").insert({ org_id: F.orgB, last_attempt_at: new Date().toISOString() })).error);
    }
    endRun(l);
  });

  // ── Through the database API ───────────────────────────────────────────

  it("refuses anon, a signed-in person and an agent token every worker function", async () => {
    const l = await lease();
    const callers = [clientAs(testAnonKey()!), managerA.client, clientAs(await mintAgentJwt(managerA.userId))];
    for (const client of callers) {
      expectDenied((await client.rpc("fn_erpnext_sync_due", { ...rpcArgs(l), _limit: 10 })).error);
      expectDenied((await client.rpc("fn_erpnext_claim", { ...rpcArgs(l), _org: F.orgA, _kind: "customer", _connection_version: 1, _mapping_version: 1, _limit: 1 })).error);
      expectDenied((await client.rpc("fn_erpnext_settle", { ...rpcArgs(l), _posting: F.bA1, _outcome: "release" })).error);
    }
    endRun(l);
  });

  it("refuses the service role without a live lease of the job's worker, and malformed arguments first", async () => {
    const l = await lease();
    // Malformed: refused before the lease is asked.
    expectRefused((await svc.rpc("fn_erpnext_sync_due", { ...rpcArgs(l), _limit: 0 })).error, "22023", "erpnext_sync_due_arguments");
    expectRefused(
      (await svc.rpc("fn_erpnext_claim", { ...rpcArgs(l), _org: F.orgA, _kind: "invoice", _connection_version: 1, _mapping_version: 1, _limit: 1 })).error,
      "22023",
      "erpnext_claim_arguments",
    );
    // Another job's worker.
    const monitoring = ownerRows<{ id: string }>(`SELECT id FROM public.mgm_workers WHERE job = 'monitoring-evaluate'`)[0].id;
    expectRefused((await svc.rpc("fn_erpnext_sync_due", { _worker: monitoring, _run: l.runId, _limit: 10 })).error, "55000", "worker_lease_not_live");
    // A settled run.
    endRun(l);
    for (const [fn, args] of [
      ["fn_erpnext_sync_due", { _limit: 10 }],
      ["fn_erpnext_sync_begin", { _org: F.orgA }],
      ["fn_erpnext_enqueue", { _org: F.orgA, _bills: [F.bA1] }],
      ["fn_erpnext_claim", { _org: F.orgA, _kind: "customer", _connection_version: 1, _mapping_version: 1, _limit: 1 }],
      ["fn_erpnext_begin_create", { _posting: F.bA1, _connection_version: 1 }],
      ["fn_erpnext_record_remote", { _posting: F.bA1, _remote_name: "X", _base_url: BOOKS.baseUrl, _company: BOOKS.company }],
      ["fn_erpnext_settle", { _posting: F.bA1, _outcome: "release" }],
      ["fn_erpnext_release_unstarted", { _postings: [F.bA1] }],
      ["fn_erpnext_customer_missing", { _posting: F.bA1, _remote_name: "X" }],
      ["fn_erpnext_sync_mark", { _org: F.orgA, _code: null, _scan_after_id: null }],
    ] as const) {
      expectRefused((await svc.rpc(fn, { ...rpcArgs(l), ...args })).error, "55000", "worker_lease_not_live");
    }
    // An expired lease.
    const expired = ownerRows<{ id: string }>(
      `INSERT INTO public.mgm_worker_runs (worker_id, started_at, lease_expires_at)
       VALUES ('${workerId}', now() - interval '10 minutes', now() - interval '1 minute') RETURNING id`,
    )[0].id;
    expectRefused((await svc.rpc("fn_erpnext_sync_due", { _worker: workerId, _run: expired, _limit: 10 })).error, "55000", "worker_lease_not_live");
    endRun({ runId: expired });
  });

  // ── What is due ─────────────────────────────────────────────────────────

  it("takes only organizations with a verified connection, a mode on and ERPNext, billing and community management on, attempted longest ago first", async () => {
    const l = await lease();
    const repo = createErpnextSyncRepository(svc, l);
    const ours = async () => (await repo.due(100)).filter((o) => ORGS.includes(o.orgId));
    const first = await ours();
    expect(first.map((o) => o.orgId)).toEqual([F.orgA, F.orgB]);
    expect(first[0]).toMatchObject({
      baseUrl: BOOKS.baseUrl,
      company: BOOKS.company,
      apiKey: "key1",
      connectionVersion: 1,
      customersMode: "on",
      invoicesMode: "draft",
      cutoverDate: issueDate,
      scanAfterId: null,
      claimable: 0,
    });
    expect(first[0]).not.toHaveProperty("secret");
    // begin moves an organization to the back.
    await repo.begin(F.orgA);
    expect((await ours()).map((o) => o.orgId)).toEqual([F.orgB, F.orgA]);
    // Claimable postings are counted by the claim's rule: customers now, invoices once their customer is posted.
    await repo.enqueue(F.orgA, [F.bA1, F.bA2]);
    expect((await ours()).find((o) => o.orgId === F.orgA)?.claimable).toBe(2);
    // No cut-over date, no organization (D2): fn_erpnext_save_selection requires one whenever a mode is on.
    ownerExec(`UPDATE public.erpnext_connections SET cutover_date = NULL WHERE org_id = '${F.orgB}'`);
    expect((await ours()).map((o) => o.orgId)).toEqual([F.orgA]);
    ownerExec(`UPDATE public.erpnext_connections SET cutover_date = '${issueDate}' WHERE org_id = '${F.orgB}'`);
    endRun(l);
  });

  // ── Enqueue ─────────────────────────────────────────────────────────────

  it("enqueues a customer for each bill's tenant and an invoice linked to it, once", async () => {
    const l = await lease();
    const repo = createErpnextSyncRepository(svc, l);
    expect(await repo.enqueue(F.orgA, [F.bA1, F.bA2, F.bABare])).toEqual({
      customersAdded: 3,
      invoicesAdded: 3,
      skippedBeforeCutover: 0,
      claimable: 3,
    });
    expect(await repo.enqueue(F.orgA, [F.bA1, F.bA2, F.bABare])).toEqual({
      customersAdded: 0,
      invoicesAdded: 0,
      skippedBeforeCutover: 0,
      claimable: 3,
    });
    const customer = await posting("customer", F.tA1);
    expect(await posting("sales_invoice", F.bA1)).toMatchObject({ status: "pending", attempt_count: 0, customer_posting_id: customer.id });
    expect(await posting("sales_invoice", F.bABare)).toMatchObject({ customer_posting_id: (await posting("customer", F.tABare)).id });
    endRun(l);
  });

  it("refuses another organization's bill or a bill of an open period", async () => {
    const l = await lease();
    for (const bill of [F.bB, F.bADraft]) {
      expectRefused(
        (await svc.rpc("fn_erpnext_enqueue", { ...rpcArgs(l), _org: F.orgA, _bills: [F.bA1, bill] })).error,
        "22023",
        "erpnext_enqueue_foreign",
      );
    }
    expect(await postings()).toEqual([]);
    endRun(l);
  });

  it("skips a bill issued before the cut-over as it stands now, records only customers while invoices are off, and nothing while the plugin is off", async () => {
    const l = await lease();
    const repo = createErpnextSyncRepository(svc, l);
    ownerExec(`UPDATE public.erpnext_connections SET cutover_date = '${issueDate}'::date + 1 WHERE org_id = '${F.orgA}'`);
    expect(await repo.enqueue(F.orgA, [F.bA1, F.bA2])).toMatchObject({ customersAdded: 0, invoicesAdded: 0, skippedBeforeCutover: 2 });

    ownerExec(`UPDATE public.erpnext_connections SET cutover_date = '${issueDate}', invoices_mode = 'off' WHERE org_id = '${F.orgA}'`);
    expect(await repo.enqueue(F.orgA, [F.bA1])).toMatchObject({ customersAdded: 1, invoicesAdded: 0 });
    expect((await postings()).map((p) => p.kind)).toEqual(["customer"]);

    ownerExec(`UPDATE public.mgm_plugins SET enabled = false WHERE org_id = '${F.orgA}' AND plugin_name = 'erpnext'`);
    expect(await repo.enqueue(F.orgA, [F.bA2])).toEqual({ customersAdded: 0, invoicesAdded: 0, skippedBeforeCutover: 0, claimable: 0 });
    expect(await postings()).toHaveLength(1);
    endRun(l);
  });

  // ── The claim ───────────────────────────────────────────────────────────

  it("claims customers for this run, with its lease, counting the attempt; an invoice only once its customer is posted", async () => {
    const l = await lease();
    const repo = createErpnextSyncRepository(svc, l);
    await repo.enqueue(F.orgA, [F.bA1, F.bA2]);
    expect(await repo.claim(F.orgA, "sales_invoice", 1, 1, 10)).toEqual([]);
    const claimed = await repo.claim(F.orgA, "customer", 1, 1, 10);
    expect(claimed.map((r) => r.disposition)).toEqual(["claimed", "claimed"]);
    const leaseRow = ownerRows<{ lease_expires_at: string }>(`SELECT lease_expires_at FROM public.mgm_worker_runs WHERE id = '${l.runId}'`)[0];
    for (const p of (await postings()).filter((p) => p.kind === "customer")) {
      expect(p).toMatchObject({ status: "pending", attempt_count: 1, run_id: l.runId, mapping_version: 1 });
      expect(Date.parse(p.lease_expires_at!)).toBe(Date.parse(leaseRow.lease_expires_at));
    }
    // A live claim is not taken again.
    expect(await repo.claim(F.orgA, "customer", 1, 1, 10)).toEqual([]);
    // Posted, the customers let their invoices be claimed, each answered with its customer's name.
    for (const row of claimed) {
      if (row.disposition !== "claimed") continue;
      await repo.recordRemote(row.postingId, `CUST-${row.sourceId.slice(-4)}`, BOOKS);
      await repo.settle(row.postingId, { outcome: "posted", postedTotal: null });
    }
    const invoices = await repo.claim(F.orgA, "sales_invoice", 1, 1, 10);
    expect(invoices).toHaveLength(2);
    for (const row of invoices) {
      expect(row).toMatchObject({ disposition: "claimed", remoteName: null, createConnectionVersion: null });
      if (row.disposition === "claimed") expect(row.customerRemoteName).toMatch(/^CUST-/);
    }
    endRun(l);
  });

  it("answers stale for another connection or mapping version or an unverified connection, and nothing while the plugin or the mode is off", async () => {
    const l = await lease();
    const repo = createErpnextSyncRepository(svc, l);
    await repo.enqueue(F.orgA, [F.bA1]);
    expect(await repo.claim(F.orgA, "customer", 2, 1, 5)).toEqual([{ disposition: "stale" }]);
    expect(await repo.claim(F.orgA, "customer", 1, 2, 5)).toEqual([{ disposition: "stale" }]);
    ownerExec(`UPDATE public.erpnext_connections SET verified_at = NULL, verified_version = NULL WHERE org_id = '${F.orgA}'`);
    expect(await repo.claim(F.orgA, "customer", 1, 1, 5)).toEqual([{ disposition: "stale" }]);
    resetA();
    await repo.enqueue(F.orgA, [F.bA1]);
    ownerExec(`UPDATE public.erpnext_connections SET invoices_mode = 'off', customers_mode = 'off' WHERE org_id = '${F.orgA}'`);
    expect(await repo.claim(F.orgA, "customer", 1, 1, 5)).toEqual([]);
    resetA();
    await repo.enqueue(F.orgA, [F.bA1]);
    ownerExec(`UPDATE public.mgm_plugins SET enabled = false WHERE org_id = '${F.orgA}' AND plugin_name = 'erpnext'`);
    expect(await repo.claim(F.orgA, "customer", 1, 1, 5)).toEqual([]);
    expect((await postings()).every((p) => p.attempt_count === 0 && p.run_id === null)).toBe(true);
    endRun(l);
  });

  it("skips an invoice never sent whose bill is now before the cut-over, claims one sent before so the job looks for it, and takes a skipped one again once the cut-over moves back (D33)", async () => {
    const l = await lease();
    const repo = createErpnextSyncRepository(svc, l);
    await customersPosted(repo);
    const sent = await posting("sales_invoice", F.bA2);
    ownerExec(`
      UPDATE public.erpnext_postings SET status = 'held', last_error_code = 'cost_center_unmapped', mapping_version = 1
       WHERE org_id = '${F.orgA}' AND source_id = '${F.bABare}';
      UPDATE public.erpnext_postings SET connection_version = 1, create_base_url = '${BOOKS.baseUrl}', create_company = '${BOOKS.company}'
       WHERE id = '${sent.id}';
      UPDATE public.erpnext_connections SET cutover_date = '${issueDate}'::date + 1 WHERE org_id = '${F.orgA}';
    `);
    const due = ownerRows<{ claimable: number }>(
      `SELECT count(*)::int AS claimable FROM public.erpnext_postings p
        WHERE p.org_id = '${F.orgA}' AND public.fn_erpnext_posting_due(p, 1, '${issueDate}'::date + 1)`,
    );
    expect(due).toEqual([{ claimable: 3 }]);
    const rows = await repo.claim(F.orgA, "sales_invoice", 1, 1, 10);
    const by = new Map(rows.map((r) => [(r as { postingId: string }).postingId, r]));
    for (const bill of [F.bA1, F.bABare]) {
      const p = await posting("sales_invoice", bill);
      expect(by.get(p.id)).toEqual({ disposition: "skipped", postingId: p.id, errorCode: "before_cutover" });
      expect(p).toMatchObject({ status: "skipped", last_error_code: "before_cutover", attempt_count: 0, run_id: null });
    }
    expect(by.get(sent.id)).toMatchObject({ disposition: "claimed", createConnectionVersion: 1 });
    await repo.releaseUnstarted([sent.id]);
    // Skipped, they are not due while the cut-over stays where it is.
    expect(await repo.claim(F.orgA, "sales_invoice", 1, 1, 10)).toHaveLength(1);
    await repo.releaseUnstarted([sent.id]);
    ownerExec(`UPDATE public.erpnext_connections SET cutover_date = '${issueDate}' WHERE org_id = '${F.orgA}'`);
    const again = await repo.claim(F.orgA, "sales_invoice", 1, 1, 10);
    expect(again.map((r) => r.disposition)).toEqual(["claimed", "claimed", "claimed"]);
    endRun(l);
  });

  it("holds an invoice whose customer posting is blocked or failed, counts it once, and takes it again once the customer is posted (D32)", async () => {
    const l = await lease();
    const repo = createErpnextSyncRepository(svc, l);
    await customersPosted(repo);
    const c1 = await posting("customer", F.tA1);
    const c2 = await posting("customer", F.tA2);
    ownerExec(`
      UPDATE public.erpnext_postings SET status = 'blocked', last_error_code = 'erpnext_rejected' WHERE id = '${c1.id}';
      UPDATE public.erpnext_postings SET status = 'failed', last_error_code = 'attempts_exhausted' WHERE id = '${c2.id}';
    `);
    const rows = await repo.claim(F.orgA, "sales_invoice", 1, 1, 10);
    const i1 = await posting("sales_invoice", F.bA1);
    const i2 = await posting("sales_invoice", F.bA2);
    expect(rows).toEqual(
      expect.arrayContaining([
        { disposition: "held", postingId: i1.id, errorCode: "customer_blocked" },
        { disposition: "held", postingId: i2.id, errorCode: "customer_blocked" },
      ]),
    );
    for (const p of [i1, i2]) {
      expect(p).toMatchObject({ status: "held", last_error_code: "customer_blocked", attempt_count: 0, run_id: null, mapping_version: 1 });
    }
    for (const r of rows) if (r.disposition === "claimed") await repo.releaseUnstarted([r.postingId]);
    // Not taken again while the customer needs a person, nor when the mapping changes.
    ownerExec(`UPDATE public.erpnext_mappings SET version = 2 WHERE org_id = '${F.orgA}'`);
    const held = (await repo.claim(F.orgA, "sales_invoice", 1, 2, 10)).map((r) => (r as { postingId: string }).postingId);
    expect(held).not.toContain(i1.id);
    expect(held).not.toContain(i2.id);
    for (const id of held) await repo.releaseUnstarted([id]);
    // Posted again (a person's retry and the run after it), the customer lets its invoice be claimed.
    ownerExec(`UPDATE public.erpnext_postings SET status = 'posted', last_error_code = NULL WHERE id = '${c1.id}'`);
    const again = await repo.claim(F.orgA, "sales_invoice", 1, 2, 10);
    expect(again).toContainEqual(expect.objectContaining({ disposition: "claimed", postingId: i1.id }));
    expect(again.map((r) => (r as { postingId: string }).postingId)).not.toContain(i2.id);
    endRun(l);
  });

  it("takes a held posting again once the mapping changes, and one held for its number once the bill is numbered", async () => {
    const l = await lease();
    const repo = createErpnextSyncRepository(svc, l);
    await customersPosted(repo);
    const rows = await repo.claim(F.orgA, "sales_invoice", 1, 1, 10);
    for (const row of rows) {
      if (row.disposition !== "claimed") continue;
      const code = row.sourceId === F.bA1 ? "cost_center_unmapped" : "invoice_not_issued";
      expect(await repo.settle(row.postingId, { outcome: "held", code })).toBe("held");
    }
    // bA2 is numbered, so its invoice_not_issued is released; the bare bill is not; bA1 waits for the mapping.
    let again = await repo.claim(F.orgA, "sales_invoice", 1, 1, 10);
    expect(again.map((r) => (r.disposition === "claimed" ? r.sourceId : r.disposition))).toEqual([F.bA2]);
    expect(await posting("sales_invoice", F.bA2)).toMatchObject({ attempt_count: 1 });
    ownerExec(`UPDATE public.erpnext_mappings SET version = 2 WHERE org_id = '${F.orgA}'`);
    again = await repo.claim(F.orgA, "sales_invoice", 1, 2, 10);
    expect(again.map((r) => (r.disposition === "claimed" ? r.sourceId : r.disposition)).sort()).toEqual([F.bA1, F.bABare].sort());
    endRun(l);
  });

  it("blocks a posting whose create of unknown result went to other books, moves one sent to the same books through an older version, and fails one whose attempts are used (D4)", async () => {
    const l = await lease();
    const repo = createErpnextSyncRepository(svc, l);
    await customersPosted(repo);
    ownerExec(`
      UPDATE public.erpnext_postings SET connection_version = 1, create_base_url = 'https://old.example.test', create_company = '${BOOKS.company}'
       WHERE org_id = '${F.orgA}' AND source_id = '${F.bA1}';
      UPDATE public.erpnext_postings SET connection_version = 1, create_base_url = '${BOOKS.baseUrl}', create_company = '${BOOKS.company}',
             last_error_code = 'erpnext_timeout'
       WHERE org_id = '${F.orgA}' AND source_id = '${F.bA2}';
      UPDATE public.erpnext_postings SET attempt_count = 8 WHERE org_id = '${F.orgA}' AND source_id = '${F.bABare}';
      UPDATE public.erpnext_connections SET api_key = 'rotated', version = 2, verified_version = 2 WHERE org_id = '${F.orgA}';
    `);
    const rows = await repo.claim(F.orgA, "sales_invoice", 2, 1, 10);
    const by = Object.fromEntries(
      rows.map((r) => [r.disposition === "stale" ? "stale" : (r as { postingId: string }).postingId, r]),
    );
    expect(by[(await posting("sales_invoice", F.bA1)).id]).toMatchObject({ disposition: "blocked", errorCode: "connection_changed" });
    // A new key alone: the same books, so it is claimed at the current version, for the job's lookup to adopt.
    expect(by[(await posting("sales_invoice", F.bA2)).id]).toMatchObject({ disposition: "claimed", createConnectionVersion: 2 });
    expect(by[(await posting("sales_invoice", F.bABare)).id]).toMatchObject({ disposition: "failed" });
    expect(await posting("sales_invoice", F.bA1)).toMatchObject({ status: "blocked", last_error_code: "connection_changed", run_id: null });
    expect(await posting("sales_invoice", F.bA2)).toMatchObject({ status: "pending", connection_version: 2, run_id: l.runId });
    expect(await posting("sales_invoice", F.bABare)).toMatchObject({ status: "failed", last_error_code: "attempts_exhausted" });
    endRun(l);
  });

  it("after an insert times out and the same secret is saved and tested again, claims the posting for adoption, not blocks it (D4)", async () => {
    const l = await lease();
    const repo = createErpnextSyncRepository(svc, l);
    await repo.enqueue(F.orgA, [F.bA1]);
    const [row] = await repo.claim(F.orgA, "customer", 1, 1, 1);
    if (row?.disposition !== "claimed") throw new Error("not claimed");
    expect(await repo.beginCreate(row.postingId, 1)).toBe("ok");
    expect(await posting("customer", F.tA1)).toMatchObject({
      connection_version: 1,
      create_base_url: BOOKS.baseUrl,
      create_company: BOOKS.company,
    });
    // The insert timed out: its result is unknown.
    expect(await repo.settle(row.postingId, { outcome: "retry", code: "erpnext_timeout" })).toBe("pending");

    // After the outage a person saves the same secret again and tests the connection.
    const saved = await managerA.client.rpc("fn_erpnext_save_connection", {
      _org_id: F.orgA,
      _base_url: BOOKS.baseUrl,
      _company: BOOKS.company,
      _api_key: "key1",
      _api_secret: "s3cret-value",
    });
    expect(saved.error).toBeNull();
    expect(saved.data).toMatchObject({ version: 2, verified_version: null });
    const verified = await svc.rpc("fn_erpnext_connection_verified", { _org_id: F.orgA, _version: 2, _ok: true, _actor: managerA.userId });
    expect(verified.error).toBeNull();
    ownerExec(`UPDATE public.erpnext_postings SET next_retry_at = NULL WHERE org_id = '${F.orgA}'`);

    // Claimed at the new version, not blocked; the lookup by source id then adopts the document.
    const [again] = await repo.claim(F.orgA, "customer", 2, 1, 1);
    expect(again).toMatchObject({ disposition: "claimed", postingId: row.postingId, createConnectionVersion: 2, remoteName: null });
    expect(await posting("customer", F.tA1)).toMatchObject({ status: "pending", connection_version: 2, last_error_code: "erpnext_timeout" });
    expect(await repo.recordRemote(row.postingId, "CUST-ADOPTED", BOOKS)).toBe("recorded");
    expect(await repo.settle(row.postingId, { outcome: "posted", postedTotal: null })).toBe("posted");
    expect(await posting("customer", F.tA1)).toMatchObject({ status: "posted", remote_name: "CUST-ADOPTED" });
    endRun(l);
  });

  it("skips a posting another transaction holds, without waiting for it", async () => {
    const l = await lease();
    const repo = createErpnextSyncRepository(svc, l);
    await repo.enqueue(F.orgA, [F.bA1, F.bA2]);
    const held = await posting("customer", F.tA1);
    const key = 980_001;
    const other = await posting("customer", F.tA2);
    // The holder keeps its row locked until the claim below has claimed the other posting,
    // not for a fixed time, so a slow runner cannot let the lock go before the claim.
    const holder = runAsDatabaseOwnerInBackground(
      `DO $h$
       DECLARE deadline timestamptz := clock_timestamp() + interval '30 seconds';
       BEGIN
         PERFORM 1 FROM public.erpnext_postings WHERE id = '${held.id}' FOR UPDATE;
         PERFORM pg_advisory_xact_lock(${key});
         LOOP
           EXIT WHEN EXISTS (SELECT 1 FROM public.erpnext_postings WHERE id = '${other.id}' AND run_id IS NOT NULL);
           IF clock_timestamp() > deadline THEN RAISE EXCEPTION 'holder: the claim never came'; END IF;
           PERFORM pg_sleep(0.05);
         END LOOP;
       END $h$`,
    );
    for (let i = 0; i < 100; i++) {
      const probe = ownerRows<{ held: number }>(
        `SELECT count(*)::int AS held FROM pg_locks WHERE locktype = 'advisory' AND objid = ${key} AND granted`,
      );
      if (probe[0]?.held === 1) break;
      if (holder.finished()) throw new Error(`[erpnext_sync] holder ended before taking its lock: ${(await holder.done).output}`);
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    const started = Date.now();
    const rows = await repo.claim(F.orgA, "customer", 1, 1, 10);
    expect(Date.now() - started).toBeLessThan(3_000);
    expect(rows.map((r) => (r.disposition === "claimed" ? r.sourceId : r.disposition))).toEqual([F.tA2]);
    const done = await holder.done;
    expect(done.ok, done.output).toBe(true);
    endRun(l);
  }, 60_000);

  // ── begin_create ────────────────────────────────────────────────────────

  it("begin_create records the version a create goes through, and answers stale when anything changed since the claim, billing or community management turned off included", async () => {
    const l = await lease();
    const repo = createErpnextSyncRepository(svc, l);
    await customersPosted(repo);
    const [row] = await repo.claim(F.orgA, "sales_invoice", 1, 1, 1);
    if (row.disposition !== "claimed") throw new Error("not claimed");
    const changes = [
      `UPDATE public.mgm_plugins SET enabled = false WHERE org_id = '${F.orgA}' AND plugin_name = 'erpnext'`,
      `INSERT INTO public.mgm_plugins (org_id, plugin_name, version, enabled) VALUES ('${F.orgA}', 'billing', '0.1.0', false)
       ON CONFLICT (org_id, plugin_name) DO UPDATE SET enabled = false`,
      `INSERT INTO public.mgm_plugins (org_id, plugin_name, version, enabled) VALUES ('${F.orgA}', 'community-management', '0.1.0', false)
       ON CONFLICT (org_id, plugin_name) DO UPDATE SET enabled = false`,
      `UPDATE public.erpnext_connections SET invoices_mode = 'off' WHERE org_id = '${F.orgA}'`,
      `UPDATE public.erpnext_connections SET verified_at = NULL, verified_version = NULL WHERE org_id = '${F.orgA}'`,
      `UPDATE public.erpnext_connections SET version = 2, verified_version = 2 WHERE org_id = '${F.orgA}'`,
    ];
    for (const change of changes) {
      ownerExec(change);
      expect(await repo.beginCreate(row.postingId, 1), change).toBe("stale");
      ownerExec(`
        UPDATE public.erpnext_connections SET version = 1, verified_at = now(), verified_version = 1, invoices_mode = 'draft',
               cutover_date = '${issueDate}' WHERE org_id = '${F.orgA}';
        UPDATE public.mgm_plugins SET enabled = true WHERE org_id = '${F.orgA}' AND plugin_name IN ('erpnext', 'billing', 'community-management');
      `);
    }
    expect((await posting("sales_invoice", row.sourceId)).connection_version).toBeNull();
    expect(await repo.beginCreate(row.postingId, 1)).toBe("ok");
    // The version, and the books it sends to.
    expect(await posting("sales_invoice", row.sourceId)).toMatchObject({
      connection_version: 1,
      create_base_url: BOOKS.baseUrl,
      create_company: BOOKS.company,
    });
    // Its bill now before the cut-over: skipped, not left pending (D33).
    const [next] = await repo.claim(F.orgA, "sales_invoice", 1, 1, 1);
    if (next?.disposition !== "claimed") throw new Error("not claimed");
    ownerExec(`UPDATE public.erpnext_connections SET cutover_date = '${issueDate}'::date + 1 WHERE org_id = '${F.orgA}'`);
    expect(await repo.beginCreate(next.postingId, 1)).toBe("skipped");
    expect(await posting("sales_invoice", next.sourceId)).toMatchObject({
      status: "skipped",
      last_error_code: "before_cutover",
      run_id: null,
      connection_version: null,
    });
    ownerExec(`UPDATE public.erpnext_connections SET cutover_date = '${issueDate}' WHERE org_id = '${F.orgA}'`);
    // A posting this run does not hold is refused.
    const other = (await postings()).find((p) => p.kind === "sales_invoice" && p.run_id === null && p.status === "pending")!;
    expectRefused(
      (await svc.rpc("fn_erpnext_begin_create", { ...rpcArgs(l), _posting: other.id, _connection_version: 1 })).error,
      "55000",
      "erpnext_posting_not_claimed",
    );
    endRun(l);
  });

  it("begin_create blocks a posting whose earlier create went through another version to other books, and records the books of one sent to the same", async () => {
    const l = await lease();
    const repo = createErpnextSyncRepository(svc, l);
    await customersPosted(repo);
    const [row, same] = await repo.claim(F.orgA, "sales_invoice", 1, 1, 2);
    if (row.disposition !== "claimed" || same.disposition !== "claimed") throw new Error("not claimed");
    // Earlier creates under a version the connection no longer has (the claim saw the postings before this was written).
    ownerExec(`
      UPDATE public.erpnext_connections SET version = 3, verified_version = 3 WHERE org_id = '${F.orgA}';
      UPDATE public.erpnext_postings SET connection_version = 2, create_base_url = 'https://old.example.test', create_company = '${BOOKS.company}'
       WHERE id = '${row.postingId}';
      UPDATE public.erpnext_postings SET connection_version = 2, create_base_url = '${BOOKS.baseUrl}', create_company = '${BOOKS.company}'
       WHERE id = '${same.postingId}';
    `);
    expect(await repo.beginCreate(row.postingId, 3)).toBe("blocked");
    expect(await posting("sales_invoice", row.sourceId)).toMatchObject({ status: "blocked", last_error_code: "connection_changed", run_id: null });
    expect(await repo.beginCreate(same.postingId, 3)).toBe("ok");
    expect(await posting("sales_invoice", same.sourceId)).toMatchObject({
      status: "pending",
      connection_version: 3,
      create_base_url: BOOKS.baseUrl,
      create_company: BOOKS.company,
    });
    endRun(l);
  });

  // ── record_remote ───────────────────────────────────────────────────────

  it("record_remote records a name once, refuses another, records after a key change and blocks after an address change", async () => {
    const l = await lease();
    const repo = createErpnextSyncRepository(svc, l);
    await repo.enqueue(F.orgA, [F.bA1, F.bA2]);
    const rows = await repo.claim(F.orgA, "customer", 1, 1, 10);
    const [first, second] = rows.map((r) => (r as { postingId: string }).postingId);
    expect(await repo.recordRemote(first, "CUST-1", BOOKS)).toBe("recorded");
    expect(await repo.recordRemote(first, "CUST-1", BOOKS)).toBe("recorded");
    expectRefused(
      (await svc.rpc("fn_erpnext_record_remote", { ...rpcArgs(l), _posting: first, _remote_name: "CUST-OTHER", _base_url: BOOKS.baseUrl, _company: BOOKS.company })).error,
      "55000",
      "erpnext_remote_conflict",
    );
    // A new key alone: the document is in the same books.
    ownerExec(`UPDATE public.erpnext_connections SET api_key = 'rotated', version = 2, verified_version = 2 WHERE org_id = '${F.orgA}'`);
    expect(await repo.recordRemote(second, "CUST-2", BOOKS)).toBe("recorded");
    // Another address: the document is in other books, so no name is recorded.
    ownerExec(`UPDATE public.erpnext_postings SET remote_name = NULL, remote_doctype = NULL WHERE id = '${second}'`);
    ownerExec(`UPDATE public.erpnext_connections SET base_url = 'https://other.example.test' WHERE org_id = '${F.orgA}'`);
    expect(await repo.recordRemote(second, "CUST-2", BOOKS)).toBe("blocked");
    const blocked = (await postings()).find((p) => p.id === second)!;
    expect(blocked).toMatchObject({ status: "blocked", last_error_code: "connection_changed", remote_name: null, run_id: null });
    endRun(l);
  });

  it("a person's save of a new address waits for record_remote and is then refused as in use (§ 14 amendment 6)", async () => {
    ownerExec(`UPDATE public.erpnext_connections SET updated_by = NULL WHERE org_id = '${F.orgA}'`);
    const l = await lease();
    const repo = createErpnextSyncRepository(svc, l);
    await repo.enqueue(F.orgA, [F.bA1]);
    const [row] = await repo.claim(F.orgA, "customer", 1, 1, 1);
    const postingId = (row as { postingId: string }).postingId;
    const { holder, contender } = await raceAgainstHeldTransaction(
      `PERFORM public.fn_erpnext_record_remote('${l.workerId}', '${l.runId}', '${postingId}', 'CUST-RACE', '${BOOKS.baseUrl}', '${BOOKS.company}');`,
      () =>
        managerA.client.rpc("fn_erpnext_save_connection", {
          _org_id: F.orgA,
          _base_url: "https://elsewhere.example.test",
          _company: BOOKS.company,
          _api_key: "key1",
          _api_secret: "another-secret",
        }),
    );
    expect(holder.ok, holder.output).toBe(true);
    expectRefused(contender.error, "23514", "erpnext_connection_in_use");
    expect((await postings()).find((p) => p.id === postingId)?.remote_name).toBe("CUST-RACE");
    endRun(l);
  }, 60_000);

  // ── settle, release and mark ────────────────────────────────────────────

  // mgm_error: MGM's own step failed for the one posting (D34); it waits as a transient failure does.
  it.each(["erpnext_timeout", "mgm_error"] as const)("retries %s after 15 minutes doubling to 12 hours from the run's start, and fails it after the 8th attempt", async (code) => {
    const l = await lease();
    const repo = createErpnextSyncRepository(svc, l);
    await repo.enqueue(F.orgA, [F.bA1]);
    const minutes: number[] = [];
    for (let attempt = 1; attempt <= 8; attempt++) {
      ownerExec(`UPDATE public.erpnext_postings SET next_retry_at = NULL WHERE org_id = '${F.orgA}'`);
      const [row] = await repo.claim(F.orgA, "customer", 1, 1, 1);
      if (row?.disposition !== "claimed") throw new Error(`attempt ${attempt} not claimed`);
      expect(row.attemptCount).toBe(attempt);
      const status = await repo.settle(row.postingId, { outcome: "retry", code });
      if (attempt < 8) {
        expect(status).toBe("pending");
        // Due a minute before the run that many minutes after this run began.
        const [gap] = ownerRows<{ s: number }>(
          `SELECT extract(epoch FROM p.next_retry_at - r.started_at)::int AS s
             FROM public.erpnext_postings p, public.mgm_worker_runs r
            WHERE p.id = '${row.postingId}' AND r.id = '${l.runId}'`,
        );
        minutes.push((gap.s + 60) / 60);
      } else {
        expect(status).toBe("failed");
      }
    }
    expect(minutes).toEqual([15, 30, 60, 120, 240, 480, 720]);
    expect(await posting("customer", F.tA1)).toMatchObject({ status: "failed", last_error_code: code, next_retry_at: null });
    endRun(l);
  });

  it("finds a posting settled for a retry late in its run due at the run 15 minutes after that run began", async () => {
    const l = await lease();
    const repo = createErpnextSyncRepository(svc, l);
    await repo.enqueue(F.orgA, [F.bA1]);
    const [row] = await repo.claim(F.orgA, "customer", 1, 1, 1);
    if (row?.disposition !== "claimed") throw new Error("not claimed");
    // The run began 90 seconds ago, so the settle comes 90 seconds into it.
    ownerExec(`UPDATE public.mgm_worker_runs SET started_at = now() - interval '90 seconds' WHERE id = '${l.runId}'`);
    await repo.settle(row.postingId, { outcome: "retry", code: "erpnext_unreachable" });
    const [due] = ownerRows<{ in_this_run: boolean; at_next_run: boolean; gap: number }>(
      `SELECT p.next_retry_at > r.lease_expires_at AS in_this_run,
              p.next_retry_at <= r.started_at + interval '15 minutes' AS at_next_run,
              extract(epoch FROM p.next_retry_at - now())::int AS gap
         FROM public.erpnext_postings p, public.mgm_worker_runs r
        WHERE p.id = '${row.postingId}' AND r.id = '${l.runId}'`,
    );
    // Not taken again within this run's lease, and due by the next run's start.
    expect(due).toMatchObject({ in_this_run: true, at_next_run: true });
    expect(due.gap).toBeLessThan(15 * 60 - 90);
    endRun(l);
  });

  it("keeps the attempt of a posting released with an organization-level code, which waits as a retry does and fails after the 8th", async () => {
    const l = await lease();
    const repo = createErpnextSyncRepository(svc, l);
    await repo.enqueue(F.orgA, [F.bA1]);
    for (let attempt = 1; attempt <= 8; attempt++) {
      ownerExec(`UPDATE public.erpnext_postings SET next_retry_at = NULL WHERE org_id = '${F.orgA}'`);
      const [row] = await repo.claim(F.orgA, "customer", 1, 1, 1);
      if (row?.disposition !== "claimed") throw new Error(`attempt ${attempt} not claimed`);
      expect(row.attemptCount).toBe(attempt);
      const status = await repo.settle(row.postingId, { outcome: "release", code: "erpnext_forbidden" });
      if (attempt === 1) {
        expect(status).toBe("pending");
        const p = await posting("customer", F.tA1);
        expect(p).toMatchObject({ attempt_count: 1, last_error_code: "erpnext_forbidden", run_id: null });
        // It waits, so the next run does not claim it first.
        expect(await repo.claim(F.orgA, "customer", 1, 1, 1)).toEqual([]);
      }
      if (attempt === 8) expect(status).toBe("failed");
    }
    expect(await posting("customer", F.tA1)).toMatchObject({ status: "failed", last_error_code: "erpnext_forbidden", next_retry_at: null, attempt_count: 8 });
    endRun(l);
  });

  it("settles each outcome with the codes it takes, refunding a held, plainly released or unstarted attempt and keeping the create's version", async () => {
    const l = await lease();
    const repo = createErpnextSyncRepository(svc, l);
    await customersPosted(repo);
    const rows = (await repo.claim(F.orgA, "sales_invoice", 1, 1, 10)).map((r) => r as { postingId: string; sourceId: string });
    ownerExec(`UPDATE public.erpnext_postings SET connection_version = 1 WHERE org_id = '${F.orgA}' AND kind = 'sales_invoice'`);
    const [a, b, c] = rows;

    // A code an outcome does not take, and posted with no name, are refused.
    expectRefused((await svc.rpc("fn_erpnext_settle", { ...rpcArgs(l), _posting: a.postingId, _outcome: "blocked", _code: "erpnext_timeout" })).error, "22023", "erpnext_settle_arguments");
    expectRefused((await svc.rpc("fn_erpnext_settle", { ...rpcArgs(l), _posting: a.postingId, _outcome: "retry", _code: "made_up" })).error, "22023", "erpnext_settle_arguments");
    expectRefused((await svc.rpc("fn_erpnext_settle", { ...rpcArgs(l), _posting: a.postingId, _outcome: "drafted", _posted_total: 7080 })).error, "55000", "erpnext_posting_unrecorded");
    expectRefused((await svc.rpc("fn_erpnext_settle", { ...rpcArgs(l), _posting: id(9, 9), _outcome: "release" })).error, "P0002", "erpnext_posting_not_found");

    expect(await repo.settle(a.postingId, { outcome: "held", code: "tier_rate_unknown" })).toBe("held");
    expect(await repo.settle(b.postingId, { outcome: "release", code: null })).toBe("pending");
    expect(await repo.releaseUnstarted([c.postingId])).toBe(1);
    for (const r of rows) {
      expect((await postings()).find((p) => p.id === r.postingId)).toMatchObject({ attempt_count: 0, run_id: null, lease_expires_at: null, connection_version: 1 });
    }
    // A plain release is due again at once.
    const released = (await postings()).find((p) => p.id === b.postingId)!;
    expect(released).toMatchObject({ status: "pending", last_error_code: null });
    expect(Date.parse(released.next_retry_at!)).toBeLessThanOrEqual(Date.now() + 5_000);
    // A second settle of a settled posting is refused.
    expectRefused((await svc.rpc("fn_erpnext_settle", { ...rpcArgs(l), _posting: a.postingId, _outcome: "release" })).error, "55000", "erpnext_posting_settled");

    // Drafted, posted, skipped.
    const again = (await repo.claim(F.orgA, "sales_invoice", 1, 1, 10)).map((r) => r as { postingId: string });
    expect(again).toHaveLength(2);
    await repo.recordRemote(again[0].postingId, "MGM-2026-00001", BOOKS);
    expect(await repo.settle(again[0].postingId, { outcome: "drafted", postedTotal: 7080 })).toBe("drafted");
    expect(await repo.settle(again[1].postingId, { outcome: "skipped", code: "invoice_empty" })).toBe("skipped");
    // A held invoice may also wait for its customer, and a skipped one be before the cut-over.
    expectRefused((await svc.rpc("fn_erpnext_settle", { ...rpcArgs(l), _posting: again[1].postingId, _outcome: "skipped", _code: "customer_blocked" })).error, "22023", "erpnext_settle_arguments");
    expectRefused((await svc.rpc("fn_erpnext_settle", { ...rpcArgs(l), _posting: again[1].postingId, _outcome: "held", _code: "before_cutover" })).error, "22023", "erpnext_settle_arguments");
    expect((await postings()).find((p) => p.id === again[0].postingId)).toMatchObject({ status: "drafted", posted_total: 7080, last_error_code: null });
    // A customer is never drafted.
    const customer = await posting("customer", F.tA1);
    expect(customer).toMatchObject({ status: "posted" });
    endRun(l);
  });

  it("customer_missing blocks a customer gone from the books and has its invoice wait until the customer is posted again", async () => {
    const l = await lease();
    const repo = createErpnextSyncRepository(svc, l);
    await customersPosted(repo);
    const claimed = await repo.claim(F.orgA, "sales_invoice", 1, 1, 1);
    const row = claimed[0] as { postingId: string; sourceId: string; customerRemoteName: string };
    const invoicePosting = await posting("sales_invoice", row.sourceId);

    // A customer posting is not one it takes.
    const customerId = invoicePosting.customer_posting_id!;
    expectRefused(
      (await svc.rpc("fn_erpnext_customer_missing", { ...rpcArgs(l), _posting: customerId, _remote_name: row.customerRemoteName })).error,
      "55000",
      "erpnext_posting_not_claimed",
    );
    expectRefused(
      (await svc.rpc("fn_erpnext_customer_missing", { ...rpcArgs(l), _posting: row.postingId, _remote_name: "" })).error,
      "22023",
      "erpnext_customer_missing_arguments",
    );

    expect(await repo.customerMissing(row.postingId, row.customerRemoteName)).toBe("blocked");
    const customer = (await postings()).find((p) => p.id === customerId)!;
    expect(customer).toMatchObject({ status: "blocked", last_error_code: "remote_missing", remote_name: row.customerRemoteName, next_retry_at: null });
    expect(await posting("sales_invoice", row.sourceId)).toMatchObject({
      status: "pending",
      last_error_code: "customer_missing",
      attempt_count: 0,
      run_id: null,
      lease_expires_at: null,
    });
    // Not claimed while its customer is blocked but held for it (D32), nor answered again.
    const due = await repo.claim(F.orgA, "sales_invoice", 1, 1, 10);
    expect(due).toContainEqual({ disposition: "held", postingId: row.postingId, errorCode: "customer_blocked" });
    expect(due.map((r) => (r as { sourceId?: string }).sourceId)).not.toContain(row.sourceId);
    for (const r of due) if (r.disposition === "claimed") await repo.releaseUnstarted([r.postingId]);
    expectRefused(
      (await svc.rpc("fn_erpnext_customer_missing", { ...rpcArgs(l), _posting: row.postingId, _remote_name: row.customerRemoteName })).error,
      "55000",
      "erpnext_posting_not_claimed",
    );

    // Posted again (by a person's retry, later), the customer lets its invoice be claimed.
    ownerExec(`UPDATE public.erpnext_postings SET status = 'posted', last_error_code = NULL WHERE id = '${customerId}'`);
    const again = await repo.claim(F.orgA, "sales_invoice", 1, 1, 10);
    expect(again.map((r) => (r as { sourceId?: string }).sourceId)).toContain(row.sourceId);
    endRun(l);
  });

  it("refuses to settle, record or begin a posting another run claimed", async () => {
    const first = await lease();
    const repoA = createErpnextSyncRepository(svc, first);
    await repoA.enqueue(F.orgA, [F.bA1]);
    const [row] = await repoA.claim(F.orgA, "customer", 1, 1, 1);
    const postingId = (row as { postingId: string }).postingId;
    const second = await lease(); // ends the first run
    for (const [fn, args] of [
      ["fn_erpnext_settle", { _posting: postingId, _outcome: "release" }],
      ["fn_erpnext_record_remote", { _posting: postingId, _remote_name: "X", _base_url: BOOKS.baseUrl, _company: BOOKS.company }],
      ["fn_erpnext_begin_create", { _posting: postingId, _connection_version: 1 }],
    ] as const) {
      expectRefused((await svc.rpc(fn, { ...rpcArgs(second), ...args })).error, "55000", "erpnext_posting_not_claimed");
    }
    expect(await createErpnextSyncRepository(svc, second).releaseUnstarted([postingId])).toBe(0);
    endRun(second);
  });

  it("reads the mapping through its snapshot, leaving out the cost centre of a microgrid moved to another organization", async () => {
    const l = await lease();
    const repo = createErpnextSyncRepository(svc, l);
    expect((await repo.readMapping(F.orgA))?.costCenters).toEqual({ [F.mgA]: "Site A - EC", [F.mgABare]: "Site A bare - EC" });
    ownerExec(`UPDATE public.microgrids SET community_id = '${F.commB}' WHERE id = '${F.mgABare}'`);
    try {
      expect((await repo.readMapping(F.orgA))?.costCenters).toEqual({ [F.mgA]: "Site A - EC" });
    } finally {
      ownerExec(`UPDATE public.microgrids SET community_id = '${F.commABare}' WHERE id = '${F.mgABare}'`);
    }
    endRun(l);
  });

  it("sync_mark records a code of the list and the scan's cursor, and the time of a part that ran to the end", async () => {
    const l = await lease();
    const repo = createErpnextSyncRepository(svc, l);
    await repo.mark(F.orgA, "mapping_invalid", null);
    let [state] = ownerRows<{ last_code: string | null; last_ok_at: string | null }>(
      `SELECT last_code, last_ok_at FROM public.erpnext_sync_state WHERE org_id = '${F.orgA}'`,
    );
    expect(state).toEqual({ last_code: "mapping_invalid", last_ok_at: null });
    await repo.mark(F.orgA, "source_id_invalid", null);
    [state] = ownerRows(`SELECT last_code, last_ok_at FROM public.erpnext_sync_state WHERE org_id = '${F.orgA}'`);
    expect(state).toEqual({ last_code: "source_id_invalid", last_ok_at: null });
    await repo.mark(F.orgA, null, F.bA2);
    [state] = ownerRows(`SELECT last_code, last_ok_at, scan_after_id FROM public.erpnext_sync_state WHERE org_id = '${F.orgA}'`);
    expect(state).toMatchObject({ last_code: null, scan_after_id: F.bA2 });
    expect(state.last_ok_at).not.toBeNull();
    expectRefused((await svc.rpc("fn_erpnext_sync_mark", { ...rpcArgs(l), _org: F.orgA, _code: "made_up", _scan_after_id: null })).error, "22023", "erpnext_sync_mark_arguments");
    endRun(l);
  });

  // ── End to end ─────────────────────────────────────────────────────────

  it("records the organization's customers and drafts its invoices through the job's TypeScript, holds a bill not yet numbered, and settles the run", async () => {
    const l = await lease();
    const repository = createErpnextSyncRepository(svc, l);
    const books = new CheckedBooks();
    const withOrganization: WithSyncOrganization = async (organizationId, work) => {
      if (organizationId !== F.orgA) return { ok: false, reason: "not_this_test" };
      const composed = await composeWorker({ supabase: svc, lease: l, organizationId });
      if (!composed.ok) return { ok: false, reason: composed.reason };
      try {
        const { scope } = composed.data;
        await scope.load(BillingPlugin, {});
        await scope.load(CommunityManagementPlugin, {});
        await scope.load(ErpnextPlugin, { sync: { repository } });
        await work({
          issuedInvoices: scope.ctx.get("issuedInvoices")!,
          customerAccounts: scope.ctx.get("customerAccounts")!,
          sync: scope.ctx.get("erpnextSync")!,
        });
        return { ok: true };
      } finally {
        await composed.data.dispose();
      }
    };
    const result = await runErpnextSync({ repository, withOrganization, deadline: l.deadline, makeClient: () => books });
    expect(result.outcome).toBe("succeeded");
    expect(result.counts).toMatchObject({ organizations: 1, customers_created: 3, invoices_drafted: 2, held: 1 });
    expect(books.count("submit")).toBe(0);
    const byKind = (await postings()).map((p) => [p.kind, p.source_id, p.status, p.last_error_code]);
    expect(byKind).toEqual(
      expect.arrayContaining([
        ["customer", F.tA1, "posted", null],
        ["customer", F.tA2, "posted", null],
        ["customer", F.tABare, "posted", null],
        ["sales_invoice", F.bA1, "drafted", null],
        ["sales_invoice", F.bA2, "drafted", null],
        ["sales_invoice", F.bABare, "held", "invoice_not_issued"],
      ]),
    );
    expect(ownerRows(`SELECT last_code FROM public.erpnext_sync_state WHERE org_id = '${F.orgA}'`)).toEqual([{ last_code: null }]);
    await settleWorkerRun(svc, l, result.outcome, { counts: result.counts });
    expect(ownerRows(`SELECT outcome FROM public.mgm_worker_runs WHERE id = '${l.runId}'`)).toEqual([{ outcome: "succeeded" }]);

    // The second run creates nothing again.
    const l2 = await lease();
    const repository2 = createErpnextSyncRepository(svc, l2);
    const again = await runErpnextSync({
      repository: repository2,
      withOrganization: async (organizationId, work) => {
        if (organizationId !== F.orgA) return { ok: false, reason: "not_this_test" };
        const composed = await composeWorker({ supabase: svc, lease: l2, organizationId });
        if (!composed.ok) return { ok: false, reason: composed.reason };
        try {
          const { scope } = composed.data;
          await scope.load(BillingPlugin, {});
          await scope.load(CommunityManagementPlugin, {});
          await scope.load(ErpnextPlugin, { sync: { repository: repository2 } });
          await work({
            issuedInvoices: scope.ctx.get("issuedInvoices")!,
            customerAccounts: scope.ctx.get("customerAccounts")!,
            sync: scope.ctx.get("erpnextSync")!,
          });
          return { ok: true };
        } finally {
          await composed.data.dispose();
        }
      },
      deadline: l2.deadline,
      makeClient: () => books,
    });
    expect(again.counts).toMatchObject({ customers_created: 0, invoices_drafted: 0, claimed: 0 });
    expect(books.count("insertDraft")).toBe(5);
    endRun(l2);
  }, 60_000);
});
