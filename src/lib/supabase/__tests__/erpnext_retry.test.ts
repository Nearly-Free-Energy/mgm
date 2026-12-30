/**
 * erpnext_retry.test.ts (migration 20261215110000; RFC #494 § 6.3; ADR-012
 * D15 and D19)
 *
 * A person's retry of an ERPNext posting, against a live local Supabase:
 *   - the function: SECURITY DEFINER, owned by postgres, search_path
 *     pinned, executable by authenticated alone, and refused anon, the
 *     service role and an agent token through the database API;
 *   - its refusals, in order, each by its DETAIL;
 *   - what it writes for each code it retries, the books a create of
 *     unknown result went to (create_*, which begin_create records, and
 *     which only the claim's repair guard turns into a new version), and
 *     what the job will wait for;
 *   - fn_erpnext_create_refused, the job's block of an insert the books
 *     refused, which clears the create's books;
 *   - fn_erpnext_waiting_count, which leaves out invoices before the
 *     cut-over that nothing of was sent and invoices held for their
 *     customer, and the pages'
 *     filters, which count the latter as needing attention;
 *   - against the job: a posting the job holds is left alone, a retry
 *     waits for a settle or a save in progress and then acts on what they
 *     committed, the claim skips a posting a retry holds, and a retry and
 *     customer_missing on the same customer do not deadlock.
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
import { leaseWorkerRun, type WorkerLease } from "@/lib/runtime/worker-lease";
import { ERPNEXT_SYNC_JOB } from "@/lib/runtime/worker-jobs";
import { createErpnextSyncRepository } from "@/lib/erpnext/infrastructure/sync-repository";
import { createSupabaseErpnextRepository } from "@/lib/erpnext/infrastructure/supabase-repository";
import { attentionOn } from "@/lib/erpnext/repository";

const skip = shouldSkip();
const desc = skip ? describe.skip : describe;

if (skip) {
  console.log("[erpnext_retry] SKIP_RLS_TESTS=1 — skipping suite.");
}

const id = (group: number, n: number) => `e2960000-0000-4000-80${String(group).padStart(2, "0")}-${String(n).padStart(12, "0")}`;

const F = {
  orgA: id(0, 1),
  orgB: id(0, 2),
  orgOff: id(0, 3),
  commA: id(1, 1),
  mgA: id(2, 1),
  rateA: id(3, 1),
  tA1: id(5, 1),
  tA2: id(5, 2),
  pA: id(6, 1),
  bA1: id(7, 1),
  bA2: id(7, 2),
  customer: id(8, 1),
  invoice: id(8, 2),
  customer2: id(8, 3),
  invoice2: id(8, 4),
  invoice3: id(8, 5),
  other: id(8, 9),
};
const ORGS = [F.orgA, F.orgB, F.orgOff];

const STAMP = Date.now();
const EMAIL = {
  managerA: `erp-retry-a-${STAMP}@test.local`,
  managerB: `erp-retry-b-${STAMP}@test.local`,
  tenant: `erp-retry-t-${STAMP}@test.local`,
};

const BOOKS = { baseUrl: "https://books.example.test", company: "Example Co" };
const OTHER_BOOKS = { baseUrl: "https://elsewhere.example.test", company: "Other Co" };

let svc: SupabaseClient;
let managerA: TestUser;
let managerB: TestUser;
let tenantUser: TestUser;
let issueDate: string;
let workerId: string;

type RpcError = { code?: string; message?: string; details?: string } | null;
type Posting = Record<string, unknown> & { id: string; status: string; updated_at: string };

// ── Helpers ─────────────────────────────────────────────────────────────

function ownerRows<T>(sql: string): T[] {
  const result = runAsDatabaseOwner(sql);
  if (!result.ok) throw new Error(`[erpnext_retry] owner query failed: ${result.output}`);
  const parsed = JSON.parse(result.stdout) as T[] | { rows?: T[] };
  return Array.isArray(parsed) ? parsed : (parsed.rows ?? []);
}

function ownerExec(sql: string): void {
  const result = runAsDatabaseOwner(`DO $owner$ BEGIN\n${sql.trim().replace(/;+$/, "")};\nEND $owner$`);
  if (!result.ok) throw new Error(`[erpnext_retry] owner statement failed: ${result.output}`);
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
  if (error) throw new Error(`[erpnext_retry] fixture insert failed on ${table}: ${error.message}`);
}

/** PL/pgSQL that makes the owner's statements run as `userId`, as PostgREST would sign them in. */
const asUser = (userId: string) =>
  `PERFORM set_config('request.jwt.claims', '${JSON.stringify({ sub: userId, role: "authenticated" })}', true);`;

/** Ends any open run of the job's worker, then leases a fresh one. */
async function lease(): Promise<WorkerLease> {
  ownerExec(
    `UPDATE public.mgm_worker_runs SET outcome = 'failed', ended_at = now(), error_code = 'test_cleared'
      WHERE worker_id = '${workerId}' AND outcome IS NULL`,
  );
  const answer = await leaseWorkerRun(svc, ERPNEXT_SYNC_JOB);
  if (answer.status !== "leased") throw new Error(`[erpnext_retry] no lease: ${answer.status}`);
  return answer.lease;
}

function endRun(run: Pick<WorkerLease, "runId">): void {
  ownerExec(
    `UPDATE public.mgm_worker_runs SET outcome = 'failed', ended_at = now(), error_code = 'test_cleared'
      WHERE id = '${run.runId}' AND outcome IS NULL`,
  );
}

async function read(postingId: string): Promise<Posting> {
  const { data, error } = await svc.from("erpnext_postings").select("*").eq("id", postingId).single();
  if (error) throw new Error(error.message);
  return data as Posting;
}

type Seed = {
  id: string;
  kind?: "customer" | "sales_invoice";
  source?: string;
  status: string;
  code?: string | null;
  remoteName?: string | null;
  connectionVersion?: number | null;
  create?: { baseUrl: string; company: string } | null;
  customer?: string | null;
  attempts?: number;
  org?: string;
};

/** Writes a posting as the owner, as the job would have left it. */
function seed(p: Seed): void {
  const kind = p.kind ?? "customer";
  const remote = p.remoteName ? `'${kind === "customer" ? "Customer" : "Sales Invoice"}', '${p.remoteName}'` : "NULL, NULL";
  const create = p.create ? `'${p.create.baseUrl}', '${p.create.company}'` : "NULL, NULL";
  ownerExec(`
    INSERT INTO public.erpnext_postings (id, org_id, kind, source_id, status, last_error_code, remote_doctype, remote_name,
      connection_version, create_base_url, create_company, customer_posting_id, attempt_count, posted_total, posted_at)
    VALUES ('${p.id}', '${p.org ?? F.orgA}', '${kind}', '${p.source ?? (kind === "customer" ? F.tA1 : F.bA1)}', '${p.status}',
      ${p.code ? `'${p.code}'` : "NULL"}, ${remote}, ${p.connectionVersion ?? "NULL"}, ${create},
      ${p.customer ? `'${p.customer}'` : "NULL"}, ${p.attempts ?? 3},
      ${p.remoteName ? "100" : "NULL"}, ${p.remoteName && p.status === "posted" ? "now()" : "NULL"})
  `);
}

function retry(client: SupabaseClient, postingId: string | null, orgId = F.orgA) {
  return client.rpc("fn_erpnext_retry_posting", { _org_id: orgId, _posting_id: postingId });
}

async function retried(postingId: string): Promise<{ outcome: string; status: string; waits_for: string | null }> {
  const { data, error } = await retry(managerA.client, postingId);
  if (error) throw new Error(`[erpnext_retry] retry refused: ${JSON.stringify(error)}`);
  return (data as { outcome: string; status: string; waits_for: string | null }[])[0];
}

/** orgA as each test starts: verified version 1, both kinds on, a mapping, and no postings. */
function resetA(): void {
  ownerExec(`
    DELETE FROM public.erpnext_postings WHERE org_id IN (${ORGS.map((o) => `'${o}'`).join(", ")});
    UPDATE public.erpnext_connections
       SET base_url = '${BOOKS.baseUrl}', company = '${BOOKS.company}', api_key = 'key1', version = 1,
           verified_at = now(), verified_version = 1, customers_mode = 'on', invoices_mode = 'draft',
           cutover_date = '${issueDate}'
     WHERE org_id = '${F.orgA}';
    INSERT INTO public.erpnext_mappings (org_id, receivable_account, income_account, energy_item, line_shape)
    VALUES ('${F.orgA}', 'Debtors - EC', 'Sales - EC', 'ELEC', 'quantity')
    ON CONFLICT (org_id) DO UPDATE SET version = 1;
    UPDATE public.mgm_plugins SET enabled = true WHERE org_id = '${F.orgA}' AND plugin_name = 'erpnext';
  `);
}

async function cleanupFixtures(): Promise<void> {
  await cleanupTestData({ orgIds: ORGS, userEmails: Object.values(EMAIL) });
}

desc("20261215110000_erpnext_pages.sql", { timeout: 60_000 }, () => {
  beforeAll(async () => {
    if (skip) return;
    await assertEnvironmentReady();
    svc = await serviceClient();
    await cleanupFixtures();

    await insertOrThrow("organizations", ORGS.map((orgId, i) => ({ id: orgId, name: `ERPNext Retry Org ${i}` })));
    await insertOrThrow("communities", { id: F.commA, org_id: F.orgA, name: "Retry Comm A", invoice_prefix: "ERA", invoice_config: {} });
    await insertOrThrow("microgrids", { id: F.mgA, community_id: F.commA, name: "Retry MG A", currency: "UGX" });
    await insertOrThrow("rate_schedules", {
      id: F.rateA,
      microgrid_id: F.mgA,
      tiers: [{ label: "T1", min_kwh: 1, max_kwh: null, rate_per_kwh: 500 }],
      service_charge: 0,
      tax_rate: 0,
    });
    await insertOrThrow("tenants", [
      { id: F.tA1, microgrid_id: F.mgA, display_name: "Retry Tenant One", primary_phone: "+256700000921" },
      { id: F.tA2, microgrid_id: F.mgA, display_name: "Retry Tenant Two", primary_phone: "+256700000922" },
    ]);
    await insertOrThrow("billing_periods", { id: F.pA, microgrid_id: F.mgA, start_date: "2026-11-01", end_date: "2026-11-30" });
    const bill = (bid: string, tenant: string) => ({
      id: bid,
      billing_period_id: F.pA,
      tenant_id: tenant,
      usage_kwh: 10,
      start_kwh: 0,
      end_kwh: 10,
      total_amount: 5000,
      tier_breakdown: [{ label: "T1", kwh: 10, amount: 5000 }],
    });
    await insertOrThrow("billing_line_items", [bill(F.bA1, F.tA1), bill(F.bA2, F.tA2)]);

    managerA = await createTestUser({ email: EMAIL.managerA, role: "org_manager", scopeId: F.orgA });
    managerB = await createTestUser({ email: EMAIL.managerB, role: "org_manager", scopeId: F.orgB });
    tenantUser = await createTestUser({ email: EMAIL.tenant, role: "tenant", scopeType: "tenant", scopeId: F.tA1 });

    const review = await managerA.client.rpc("fn_billing_period_close_review", { _period_id: F.pA });
    if (review.error) throw new Error(review.error.message);
    const r = review.data as { digest: string; acknowledgements: string[] };
    const closed = await managerA.client.rpc("fn_close_billing_period", { _period_id: F.pA, _digest: r.digest, _acknowledged: r.acknowledgements });
    if (closed.error) throw new Error(`[erpnext_retry] close failed: ${closed.error.message}`);
    const { data: issued } = await svc.from("billing_line_items").select("issue_date").eq("id", F.bA1).single();
    issueDate = (issued as { issue_date: string }).issue_date;

    ownerExec(`
      INSERT INTO public.mgm_plugins (org_id, plugin_name, version, enabled) VALUES
        ('${F.orgA}', 'erpnext', '0.1.0', true), ('${F.orgB}', 'erpnext', '0.1.0', true);
      INSERT INTO public.erpnext_connections (org_id, base_url, company, api_key, version, verified_at, verified_version,
        customers_mode, invoices_mode, cutover_date)
      VALUES ('${F.orgA}', '${BOOKS.baseUrl}', '${BOOKS.company}', 'key1', 1, now(), 1, 'on', 'off', NULL),
             ('${F.orgOff}', '${BOOKS.baseUrl}', '${BOOKS.company}', 'key1', 1, now(), 1, 'on', 'off', NULL);
      INSERT INTO public.erpnext_connection_secrets (org_id, secret_encrypted)
      VALUES ('${F.orgA}', public.fn_ems_encrypt_secret('s3cret-value'));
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

  // ── Definition and privileges ───────────────────────────────────────────

  it("is SECURITY DEFINER, owned by postgres, search_path pinned, and executable by authenticated alone", () => {
    const [row] = ownerRows<{ definer: boolean; owner: string; config: string; roles: string | null }>(
      `SELECT p.prosecdef AS definer, pg_get_userbyid(p.proowner) AS owner, array_to_string(p.proconfig, ',') AS config,
              (SELECT string_agg(r, ',' ORDER BY r) FROM unnest(ARRAY['anon', 'authenticated', 'service_role', 'mgm_agent']) AS r
                WHERE has_function_privilege(r, p.oid, 'EXECUTE')) AS roles
         FROM pg_proc p WHERE p.oid = 'public.fn_erpnext_retry_posting(uuid,uuid)'::regprocedure`,
    );
    expect(row).toEqual({ definer: true, owner: "postgres", config: "search_path=public, pg_temp", roles: "authenticated" });
  });

  it("holds a create's books together and a retry's person to its time, and indexes the postings page", () => {
    expect(
      ownerRows<{ name: string; def: string }>(
        `SELECT conname AS name, pg_get_constraintdef(oid) AS def FROM pg_constraint
          WHERE conrelid = 'public.erpnext_postings'::regclass
            AND conname IN ('erpnext_postings_create_together', 'erpnext_postings_retried_together') ORDER BY 1`,
      ),
    ).toEqual([
      { name: "erpnext_postings_create_together", def: "CHECK (((create_base_url IS NULL) = (create_company IS NULL)))" },
      { name: "erpnext_postings_retried_together", def: "CHECK (((retried_by IS NULL) OR (retried_at IS NOT NULL)))" },
    ]);
    expect(ownerRows<{ def: string }>(`SELECT indexdef AS def FROM pg_indexes WHERE indexname = 'erpnext_postings_page_idx'`)).toEqual([
      { def: "CREATE INDEX erpnext_postings_page_idx ON public.erpnext_postings USING btree (org_id, status, updated_at DESC, id DESC)" },
    ]);
  });

  it("refuses anon, the service role and an agent token through the database API", async () => {
    seed({ id: F.customer, status: "blocked", code: "erpnext_rejected" });
    for (const client of [clientAs(testAnonKey()!), svc, clientAs(await mintAgentJwt(managerA.userId))]) {
      expectDenied((await retry(client, F.customer)).error);
    }
    expect((await read(F.customer)).status).toBe("blocked");
  });

  // ── Refusals, in order ──────────────────────────────────────────────────

  it("refuses, in order: no session, no access, the plugin off, no posting named, no connection, a posting of another organization", async () => {
    seed({ id: F.customer, status: "blocked", code: "erpnext_rejected" });
    const anonymous = runAsDatabaseOwner(`SELECT * FROM public.fn_erpnext_retry_posting('${F.orgA}', '${F.customer}')`);
    expect(anonymous.ok).toBe(false);
    expect(anonymous.output).toContain("erpnext_unauthenticated");
    expectRefused((await retry(tenantUser.client, F.customer)).error, "42501", "erpnext_forbidden");
    expectRefused((await retry(managerB.client, F.customer)).error, "42501", "erpnext_forbidden");
    ownerExec(`UPDATE public.mgm_plugins SET enabled = false WHERE org_id = '${F.orgA}' AND plugin_name = 'erpnext'`);
    expectRefused((await retry(managerA.client, F.customer)).error, "55000", "erpnext_disabled");
    resetA();
    seed({ id: F.customer, status: "blocked", code: "erpnext_rejected" });
    expectRefused((await retry(managerA.client, null)).error, "22023", "erpnext_retry_arguments");
    // orgB has ERPNext on and no connection.
    expectRefused((await retry(managerB.client, F.customer, F.orgB)).error, "55000", "erpnext_not_connected");
    // orgOff's posting, asked about as orgA's.
    seed({ id: F.other, status: "blocked", code: "erpnext_rejected", org: F.orgOff });
    expectRefused((await retry(managerA.client, F.other)).error, "P0002", "erpnext_retry_not_found");
    expect((await read(F.customer)).status).toBe("blocked");
  });

  it("refuses a posting that does not need attention and a kind that is off", async () => {
    const cases: [Seed, string][] = [
      [{ id: F.customer, status: "held", code: "invoice_not_issued" }, "erpnext_retry_not_offered"],
      // Its customer is what needs the retry (ADR-012 D32).
      [
        { id: F.customer, kind: "sales_invoice", source: F.bA1, status: "held", code: "customer_blocked" },
        "erpnext_retry_customer_first",
      ],
      // Only moving the cut-over takes it again (D33).
      [
        { id: F.customer, kind: "sales_invoice", source: F.bA1, status: "skipped", code: "before_cutover" },
        "erpnext_retry_before_cutover",
      ],
      [{ id: F.customer, status: "posted", remoteName: "CUST-1" }, "erpnext_retry_not_offered"],
      [{ id: F.customer, kind: "sales_invoice", source: F.bA1, status: "drafted", remoteName: "INV-1" }, "erpnext_retry_not_offered"],
      [{ id: F.customer, kind: "sales_invoice", source: F.bA1, status: "skipped", code: "invoice_empty" }, "erpnext_retry_not_offered"],
    ];
    for (const [posting, detail] of cases) {
      ownerExec(`DELETE FROM public.erpnext_postings WHERE org_id = '${F.orgA}'`);
      seed(posting);
      expectRefused((await retry(managerA.client, F.customer)).error, "55000", detail);
      expect((await read(F.customer)).status, detail).toBe(posting.status);
    }
    ownerExec(`DELETE FROM public.erpnext_postings WHERE org_id = '${F.orgA}'`);
    seed({ id: F.invoice, kind: "sales_invoice", source: F.bA1, status: "failed", code: "attempts_exhausted" });
    ownerExec(`UPDATE public.erpnext_connections SET invoices_mode = 'off' WHERE org_id = '${F.orgA}'`);
    expectRefused((await retry(managerA.client, F.invoice)).error, "55000", "erpnext_retry_mode_off");
    ownerExec(`UPDATE public.erpnext_connections SET customers_mode = 'off' WHERE org_id = '${F.orgA}'`);
    seed({ id: F.customer, status: "failed", code: "erpnext_unreachable" });
    expectRefused((await retry(managerA.client, F.customer)).error, "55000", "erpnext_retry_mode_off");
  });

  it("refuses a create of unknown result sent to other books, and allows it once the connection names them again", async () => {
    // The address moved on since the create (version 1 then; 2 now).
    ownerExec(`UPDATE public.erpnext_connections SET base_url = '${OTHER_BOOKS.baseUrl}', version = 2, verified_version = 2 WHERE org_id = '${F.orgA}'`);
    seed({ id: F.customer, status: "blocked", code: "connection_changed", connectionVersion: 1, create: BOOKS });
    expectRefused((await retry(managerA.client, F.customer)).error, "55000", "erpnext_retry_other_books");
    // The company moved on.
    ownerExec(`UPDATE public.erpnext_connections SET base_url = '${BOOKS.baseUrl}', company = '${OTHER_BOOKS.company}', version = 3, verified_version = 3 WHERE org_id = '${F.orgA}'`);
    expectRefused((await retry(managerA.client, F.customer)).error, "55000", "erpnext_retry_other_books");
    // A create from before the books were recorded.
    seed({ id: F.customer2, source: F.tA2, status: "blocked", code: "connection_changed", connectionVersion: 1 });
    expectRefused((await retry(managerA.client, F.customer2)).error, "55000", "erpnext_retry_other_books");
    // Pointed back to the first books (A, then B, then A): allowed. The
    // retry leaves its version; the claim's repair guard moves it to the
    // connection's and claims it, so the lookup by source id adopts it (D4).
    ownerExec(`UPDATE public.erpnext_connections SET company = '${BOOKS.company}', version = 4, verified_version = 4 WHERE org_id = '${F.orgA}'`);
    expect(await retried(F.customer)).toEqual({ outcome: "retried", status: "pending", waits_for: null });
    expect(await read(F.customer)).toMatchObject({
      status: "pending",
      connection_version: 1,
      create_base_url: BOOKS.baseUrl,
      create_company: BOOKS.company,
      last_error_code: null,
    });
    ownerExec(`DELETE FROM public.erpnext_postings WHERE id = '${F.customer2}'`);
    const l = await lease();
    const rows = await createErpnextSyncRepository(svc, l).claim(F.orgA, "customer", 4, 1, 5);
    expect(rows).toEqual([expect.objectContaining({ disposition: "claimed", postingId: F.customer })]);
    expect(await read(F.customer)).toMatchObject({ status: "pending", connection_version: 4, run_id: l.runId });
    endRun(l);
  });

  // ── Transitions ─────────────────────────────────────────────────────────

  it("moves each retried code back to pending with its attempts restarted, and records who retried it", async () => {
    const codes: Seed[] = [
      { id: F.customer, status: "failed", code: "attempts_exhausted", attempts: 8 },
      { id: F.customer, status: "failed", code: "erpnext_unreachable", attempts: 8 },
      // MGM's own step failed for it eight times (D34).
      { id: F.customer, status: "failed", code: "mgm_error", attempts: 8 },
      { id: F.customer, status: "blocked", code: "erpnext_rejected", connectionVersion: 1, create: BOOKS },
      { id: F.customer, status: "blocked", code: "duplicate_unresolved" },
      { id: F.customer, status: "blocked", code: "source_missing" },
      { id: F.customer, kind: "sales_invoice", source: F.bA1, status: "blocked", code: "invoice_not_ready" },
      { id: F.customer, kind: "sales_invoice", source: F.bA1, status: "blocked", code: "currency_mismatch" },
      { id: F.customer, kind: "sales_invoice", source: F.bA1, status: "blocked", code: "total_mismatch", remoteName: "INV-9" },
      { id: F.customer, kind: "sales_invoice", source: F.bA1, status: "blocked", code: "customer_missing" },
      // Read again by its name: still cancelled blocks it again, deleted is remote_missing.
      { id: F.customer, kind: "sales_invoice", source: F.bA1, status: "blocked", code: "remote_cancelled", remoteName: "INV-8" },
    ];
    for (const posting of codes) {
      ownerExec(`DELETE FROM public.erpnext_postings WHERE org_id = '${F.orgA}'`);
      seed(posting);
      await retried(F.customer);
      const after = await read(F.customer);
      expect(after, posting.code ?? "").toMatchObject({
        status: "pending",
        attempt_count: 0,
        next_retry_at: null,
        last_error_code: null,
        run_id: null,
        lease_expires_at: null,
        retried_by: managerA.userId,
        remote_name: posting.remoteName ?? null,
        connection_version: posting.connectionVersion ?? null,
      });
      expect(after.retried_at, posting.code ?? "").not.toBeNull();
    }
  });

  it("forgets the name of a document the books no longer hold, and the books of its create", async () => {
    seed({ id: F.customer, status: "blocked", code: "remote_missing", remoteName: "CUST-GONE", connectionVersion: 1, create: BOOKS });
    await retried(F.customer);
    expect(await read(F.customer)).toMatchObject({
      status: "pending",
      remote_doctype: null,
      remote_name: null,
      posted_total: null,
      posted_at: null,
      connection_version: null,
      create_base_url: null,
      create_company: null,
    });
  });

  it("answers what the job will wait for", async () => {
    seed({ id: F.customer, status: "posted", remoteName: "CUST-1" });
    seed({ id: F.invoice, kind: "sales_invoice", source: F.bA1, status: "failed", code: "attempts_exhausted", customer: F.customer });
    expect((await retried(F.invoice)).waits_for).toBeNull();

    const again = async () => {
      ownerExec(`UPDATE public.erpnext_postings SET status = 'failed', last_error_code = 'attempts_exhausted' WHERE id = '${F.invoice}'`);
      return (await retried(F.invoice)).waits_for;
    };
    ownerExec(`UPDATE public.erpnext_connections SET cutover_date = '${issueDate}'::date + 1 WHERE org_id = '${F.orgA}'`);
    expect(await again()).toBe("cutover");
    ownerExec(`UPDATE public.erpnext_postings SET status = 'blocked', last_error_code = 'remote_missing' WHERE id = '${F.customer}'`);
    expect(await again()).toBe("customer");
    ownerExec(`DELETE FROM public.erpnext_mappings WHERE org_id = '${F.orgA}'`);
    expect(await again()).toBe("mapping");
    ownerExec(`UPDATE public.erpnext_connections SET verified_at = NULL, verified_version = NULL WHERE org_id = '${F.orgA}'`);
    expect(await again()).toBe("connection_test");
  });

  it("answers a pending posting unchanged and writes nothing, and says when its next try waits", async () => {
    seed({ id: F.customer, status: "pending", code: "erpnext_timeout", attempts: 2 });
    const before = await read(F.customer);
    expect(await retried(F.customer)).toEqual({ outcome: "unchanged", status: "pending", waits_for: null });
    expect(await read(F.customer)).toEqual(before);
    ownerExec(`UPDATE public.erpnext_postings SET next_retry_at = now() + interval '2 hours' WHERE id = '${F.customer}'`);
    const waiting = await read(F.customer);
    expect(await retried(F.customer)).toEqual({ outcome: "unchanged", status: "pending", waits_for: "backoff" });
    expect(await read(F.customer)).toEqual(waiting);
  });

  it("answers that the job waits for billing and community management while either is off", async () => {
    seed({ id: F.customer, status: "blocked", code: "erpnext_rejected" });
    ownerExec(`
      INSERT INTO public.mgm_plugins (org_id, plugin_name, version, enabled) VALUES ('${F.orgA}', 'billing', '0.1.0', false)
      ON CONFLICT (org_id, plugin_name) DO UPDATE SET enabled = false
    `);
    try {
      expect(await retried(F.customer)).toEqual({ outcome: "retried", status: "pending", waits_for: "plugins" });
    } finally {
      ownerExec(`DELETE FROM public.mgm_plugins WHERE org_id = '${F.orgA}' AND plugin_name = 'billing'`);
    }
  });

  // ── The pages' reads ────────────────────────────────────────────────────

  it("pages the postings newest change first by a cursor that keeps the time's microseconds, and counts them", async () => {
    seed({ id: F.customer, status: "blocked", code: "erpnext_rejected" });
    seed({ id: F.customer2, source: F.tA2, status: "failed", code: "attempts_exhausted" });
    seed({ id: F.invoice, kind: "sales_invoice", source: F.bA1, status: "drafted", remoteName: "INV-1" });
    seed({ id: F.other, status: "blocked", code: "erpnext_rejected", org: F.orgOff });
    // Two share a change time to the microsecond; one is a microsecond older.
    ownerExec(`
      UPDATE public.erpnext_postings SET updated_at = '2030-01-01 00:00:00.123456+00' WHERE id IN ('${F.customer}', '${F.customer2}');
      UPDATE public.erpnext_postings SET updated_at = '2030-01-01 00:00:00.123455+00' WHERE id = '${F.invoice}';
    `);
    const repo = createSupabaseErpnextRepository(managerA.client);
    const seen: string[] = [];
    let after = null as { updatedAt: string; id: string } | null;
    for (let page = 0; page < 5; page++) {
      const read = await repo.listPostings(F.orgA, { show: "all", after, limit: 1 });
      if (read.error) throw new Error(read.error.message);
      seen.push(...read.data.postings.map((p) => p.id));
      after = read.data.next;
      if (!after) break;
    }
    // Newest first, then by id descending among equal times; nothing skipped or repeated.
    expect(seen).toEqual([F.customer2, F.customer, F.invoice]);
    const attention = await repo.listPostings(F.orgA, { show: "attention", after: null, limit: 50 });
    expect(attention.data?.postings.map((p) => p.id)).toEqual([F.customer2, F.customer]);
    const counts = await repo.countPostings(F.orgA, { waitingBefore: "2031-01-01T00:00:00Z", waitingKinds: ["customer"] });
    expect(counts.data).toEqual({
      attention: 2,
      attentionByKind: { customer: 2, sales_invoice: 0 },
      waiting: 0,
      recorded: 1,
      skipped: 0,
      named: 1,
      waitingBefore: 0,
    });
    // Customers off: no one can retry them, so the watcher counts none (D38); the filter still lists both.
    expect(attentionOn(counts.data!, { customers_mode: "off", invoices_mode: "draft" })).toBe(0);
    expect(attentionOn(counts.data!, { customers_mode: "on", invoices_mode: "draft" })).toBe(2);
    // An invoice held for its customer needs attention, not the job (D32);
    // one held for the mapping waits.
    seed({ id: F.invoice2, kind: "sales_invoice", source: F.bA2, status: "held", code: "customer_blocked", customer: F.customer });
    seed({ id: F.invoice3, kind: "sales_invoice", source: id(7, 9), status: "held", code: "cost_center_unmapped", customer: F.customer2 });
    const held = await repo.countPostings(F.orgA, {});
    expect(held.data).toMatchObject({ attention: 3, attentionByKind: { customer: 2, sales_invoice: 1 }, waiting: 1 });
    const attentionAgain = await repo.listPostings(F.orgA, { show: "attention", after: null, limit: 50 });
    expect(attentionAgain.data?.postings.map((p) => p.id).sort()).toEqual([F.customer, F.customer2, F.invoice2].sort());
    const waiting = await repo.listPostings(F.orgA, { show: "waiting", after: null, limit: 50 });
    expect(waiting.data?.postings.map((p) => p.id)).toEqual([F.invoice3]);
  });

  it("counts as waiting long only what the job could take: not an unsent invoice whose bill is before the cut-over", async () => {
    seed({ id: F.customer, status: "pending", attempts: 0 });
    seed({ id: F.invoice, kind: "sales_invoice", source: F.bA1, status: "pending", attempts: 0, customer: F.customer });
    seed({ id: F.other, status: "pending", attempts: 0, org: F.orgOff });
    ownerExec(`UPDATE public.erpnext_postings SET created_at = now() - interval '2 days', updated_at = now() - interval '2 days' WHERE id IN ('${F.customer}', '${F.invoice}', '${F.other}')`);
    const repo = createSupabaseErpnextRepository(managerA.client);
    const before = new Date(Date.now() - 86_400_000).toISOString();
    const waitingLong = async (kinds: ("customer" | "sales_invoice")[]) =>
      (await repo.countPostings(F.orgA, { waitingBefore: before, waitingKinds: kinds })).data?.waitingBefore;
    expect(await waitingLong(["customer", "sales_invoice"])).toBe(2);
    expect(await waitingLong(["sales_invoice"])).toBe(1);
    // The cut-over moved past the bill: the invoice no longer counts, though it stays pending.
    ownerExec(`UPDATE public.erpnext_connections SET cutover_date = '${issueDate}'::date + 1 WHERE org_id = '${F.orgA}'`);
    expect(await waitingLong(["customer", "sales_invoice"])).toBe(1);
    expect((await repo.countPostings(F.orgA, {})).data?.waiting).toBe(2);
    // Unless some of it was sent: the job still claims it and looks for it (D33), so it counts.
    ownerExec(`UPDATE public.erpnext_postings SET connection_version = 1, create_base_url = '${BOOKS.baseUrl}', create_company = '${BOOKS.company}', updated_at = now() - interval '2 days' WHERE id = '${F.invoice}'`);
    expect(await waitingLong(["customer", "sales_invoice"])).toBe(2);
    expect(await waitingLong(["sales_invoice"])).toBe(1);
    ownerExec(`UPDATE public.erpnext_postings SET connection_version = NULL, create_base_url = NULL, create_company = NULL, remote_doctype = 'Sales Invoice', remote_name = 'MGM-2026-00001', updated_at = now() - interval '2 days' WHERE id = '${F.invoice}'`);
    expect(await waitingLong(["sales_invoice"])).toBe(1);
    ownerExec(`UPDATE public.erpnext_postings SET remote_doctype = NULL, remote_name = NULL, updated_at = now() - interval '2 days' WHERE id = '${F.invoice}'`);
    // An invoice held for its customer waits for a person, not the job (D32).
    ownerExec(`UPDATE public.erpnext_connections SET cutover_date = '${issueDate}' WHERE org_id = '${F.orgA}'`);
    ownerExec(`UPDATE public.erpnext_postings SET status = 'blocked', last_error_code = 'erpnext_rejected' WHERE id = '${F.customer}'`);
    ownerExec(`UPDATE public.erpnext_postings SET status = 'held', last_error_code = 'customer_blocked', updated_at = now() - interval '2 days' WHERE id = '${F.invoice}'`);
    expect(await waitingLong(["customer", "sales_invoice"])).toBe(0);
    // Another organization's caller reads none of it.
    const other = await managerB.client.rpc("fn_erpnext_waiting_count", { _org_id: F.orgA, _before: before, _kinds: ["customer"] });
    expect(other.data).toBe(0);
  });

  it("fn_erpnext_waiting_count is SECURITY INVOKER and executable by authenticated alone", () => {
    const [row] = ownerRows<{ definer: boolean; config: string; roles: string | null }>(
      `SELECT p.prosecdef AS definer, array_to_string(p.proconfig, ',') AS config,
              (SELECT string_agg(r, ',' ORDER BY r) FROM unnest(ARRAY['anon', 'authenticated', 'service_role', 'mgm_agent']) AS r
                WHERE has_function_privilege(r, p.oid, 'EXECUTE')) AS roles
         FROM pg_proc p WHERE p.oid = 'public.fn_erpnext_waiting_count(uuid,timestamptz,text[])'::regprocedure`,
    );
    expect(row).toEqual({ definer: false, config: "search_path=public, pg_temp", roles: "authenticated" });
  });

  // ── The job's block of a refused create ─────────────────────────────────

  it("fn_erpnext_create_refused is SECURITY DEFINER, owned by postgres, and executable by service_role alone", () => {
    const [row] = ownerRows<{ definer: boolean; owner: string; config: string; roles: string | null }>(
      `SELECT p.prosecdef AS definer, pg_get_userbyid(p.proowner) AS owner, array_to_string(p.proconfig, ',') AS config,
              (SELECT string_agg(r, ',' ORDER BY r) FROM unnest(ARRAY['anon', 'authenticated', 'service_role', 'mgm_agent']) AS r
                WHERE has_function_privilege(r, p.oid, 'EXECUTE')) AS roles
         FROM pg_proc p WHERE p.oid = 'public.fn_erpnext_create_refused(uuid,uuid,uuid)'::regprocedure`,
    );
    expect(row).toEqual({ definer: true, owner: "postgres", config: "search_path=public, pg_temp", roles: "service_role" });
  });

  it("blocks a create the books refused and clears its books, so it can be retried after the connection moves", async () => {
    seed({ id: F.customer, status: "pending", attempts: 0 });
    const l = await lease();
    const repo = createErpnextSyncRepository(svc, l);
    expect(await repo.claim(F.orgA, "customer", 1, 1, 5)).toEqual([expect.objectContaining({ disposition: "claimed", postingId: F.customer })]);
    expect(await repo.beginCreate(F.customer, 1)).toBe("ok");
    expect(await read(F.customer)).toMatchObject({ connection_version: 1, create_base_url: BOOKS.baseUrl });
    expect(await repo.settle(F.customer, { outcome: "create_refused" })).toBe("blocked");
    expect(await read(F.customer)).toMatchObject({
      status: "blocked",
      last_error_code: "erpnext_rejected",
      run_id: null,
      lease_expires_at: null,
      connection_version: null,
      create_base_url: null,
      create_company: null,
    });
    // A second call finds it no longer held by the run.
    expectRefused(
      (await svc.rpc("fn_erpnext_create_refused", { _worker: l.workerId, _run: l.runId, _posting: F.customer })).error,
      "55000",
      "erpnext_posting_not_claimed",
    );
    expectRefused(
      (await svc.rpc("fn_erpnext_create_refused", { _worker: l.workerId, _run: l.runId, _posting: null })).error,
      "22023",
      "erpnext_create_refused_arguments",
    );
    endRun(l);
    expectRefused(
      (await svc.rpc("fn_erpnext_create_refused", { _worker: l.workerId, _run: l.runId, _posting: F.customer })).error,
      "55000",
      "worker_lease_not_live",
    );
    // The connection moves to other books; the posting is retried there.
    ownerExec(`UPDATE public.erpnext_connections SET base_url = '${OTHER_BOOKS.baseUrl}', version = 2, verified_version = 2 WHERE org_id = '${F.orgA}'`);
    expect(await retried(F.customer)).toEqual({ outcome: "retried", status: "pending", waits_for: null });
  });

  // ── Against the job ─────────────────────────────────────────────────────

  it("hands a retried posting to the next claim, and begin_create records the books it sends to", async () => {
    seed({ id: F.customer, status: "blocked", code: "erpnext_rejected" });
    await retried(F.customer);
    const l = await lease();
    const repo = createErpnextSyncRepository(svc, l);
    const rows = await repo.claim(F.orgA, "customer", 1, 1, 5);
    expect(rows).toEqual([expect.objectContaining({ disposition: "claimed", postingId: F.customer, attemptCount: 1 })]);
    expect(await repo.beginCreate(F.customer, 1)).toBe("ok");
    expect(await read(F.customer)).toMatchObject({ connection_version: 1, create_base_url: BOOKS.baseUrl, create_company: BOOKS.company });
    endRun(l);
  });

  it("leaves a posting the job holds alone, and a run that outlived its claim cannot settle a retried posting", async () => {
    seed({ id: F.customer, status: "pending", attempts: 0 });
    const l = await lease();
    const repo = createErpnextSyncRepository(svc, l);
    const [row] = await repo.claim(F.orgA, "customer", 1, 1, 1);
    expect(row).toMatchObject({ disposition: "claimed", postingId: F.customer });
    expect(await retried(F.customer)).toMatchObject({ outcome: "unchanged" });
    expect(await read(F.customer)).toMatchObject({ run_id: l.runId, attempt_count: 1 });
    // The job blocks it; a person retries it; the run's late settle is refused.
    await repo.settle(F.customer, { outcome: "blocked", code: "erpnext_rejected" });
    await retried(F.customer);
    const late = await svc.rpc("fn_erpnext_settle", { _worker: l.workerId, _run: l.runId, _posting: F.customer, _outcome: "release" });
    expectRefused(late.error, "55000", "erpnext_posting_not_claimed");
    expect(await read(F.customer)).toMatchObject({ status: "pending", run_id: null });
    endRun(l);
  });

  it("waits for a settle in progress and then retries what it committed", async () => {
    seed({ id: F.customer, status: "pending", attempts: 0 });
    const l = await lease();
    const repo = createErpnextSyncRepository(svc, l);
    await repo.claim(F.orgA, "customer", 1, 1, 1);
    const { holder, contender } = await raceAgainstHeldTransaction(
      `PERFORM public.fn_erpnext_settle('${l.workerId}', '${l.runId}', '${F.customer}', 'blocked', 'erpnext_rejected', NULL);`,
      () => retry(managerA.client, F.customer),
    );
    expect(holder.ok, holder.output).toBe(true);
    expect(contender.error).toBeNull();
    expect(contender.data).toEqual([{ outcome: "retried", status: "pending", waits_for: null }]);
    expect(await read(F.customer)).toMatchObject({ status: "pending", last_error_code: null, attempt_count: 0 });
    endRun(l);
  });

  it("waits for a save of the connection in progress and then reads the version it committed", async () => {
    seed({ id: F.customer, status: "blocked", code: "connection_changed", connectionVersion: 1, create: BOOKS });
    const { holder, contender } = await raceAgainstHeldTransaction(
      `${asUser(managerA.userId)}
       PERFORM public.fn_erpnext_save_connection('${F.orgA}', '${BOOKS.baseUrl}', '${BOOKS.company}', 'key2', 'rotated-secret');`,
      () => retry(managerA.client, F.customer),
    );
    expect(holder.ok, holder.output).toBe(true);
    expect(contender.data).toEqual([{ outcome: "retried", status: "pending", waits_for: "connection_test" }]);
    // Same books: the claim moves its version once the connection is tested again (D4).
    expect(await read(F.customer)).toMatchObject({ status: "pending", connection_version: 1 });
  });

  it("a claim skips a posting a retry holds", async () => {
    seed({ id: F.customer, status: "blocked", code: "erpnext_rejected" });
    seed({ id: F.customer2, source: F.tA2, status: "pending", attempts: 0 });
    const key = 975_101;
    // The holder keeps the retried row locked until the claim below has claimed the other
    // posting, not for a fixed time: a slow runner once took longer than a fixed sleep to
    // reach the claim, which then found the retry committed and claimed both.
    const held = runAsDatabaseOwnerInBackground(
      `DO $held$
       DECLARE deadline timestamptz := clock_timestamp() + interval '30 seconds';
       BEGIN
         ${asUser(managerA.userId)}
         PERFORM * FROM public.fn_erpnext_retry_posting('${F.orgA}', '${F.customer}');
         PERFORM pg_advisory_xact_lock(${key});
         LOOP
           EXIT WHEN EXISTS (SELECT 1 FROM public.erpnext_postings WHERE id = '${F.customer2}' AND run_id IS NOT NULL);
           IF clock_timestamp() > deadline THEN RAISE EXCEPTION 'holder: the claim never came'; END IF;
           PERFORM pg_sleep(0.05);
         END LOOP;
       END $held$`,
    );
    for (let tries = 0; ; tries++) {
      const probe = ownerRows<{ held: number }>(
        `SELECT count(*)::int AS held FROM pg_locks WHERE locktype = 'advisory' AND objid = ${key} AND granted`,
      );
      if (probe[0]?.held === 1) break;
      if (tries > 100 || held.finished()) throw new Error(`[erpnext_retry] holder did not take its lock: ${(await held.done).output}`);
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    const l = await lease();
    const rows = await createErpnextSyncRepository(svc, l).claim(F.orgA, "customer", 1, 1, 5);
    expect(rows.map((r) => (r as { postingId?: string }).postingId)).toEqual([F.customer2]);
    const done = await held.done;
    expect(done.ok, done.output).toBe(true);
    expect(await read(F.customer)).toMatchObject({ status: "pending", run_id: null, retried_by: managerA.userId });
    endRun(l);
  }, 60_000);

  it("a retry and customer_missing on the same customer do not deadlock", async () => {
    seed({ id: F.customer, status: "posted", remoteName: "CUST-1" });
    seed({ id: F.invoice, kind: "sales_invoice", source: F.bA1, status: "pending", customer: F.customer, attempts: 0 });
    const l = await lease();
    const [row] = await createErpnextSyncRepository(svc, l).claim(F.orgA, "sales_invoice", 1, 1, 1);
    expect(row).toMatchObject({ disposition: "claimed", postingId: F.invoice });
    const { holder, contender } = await raceAgainstHeldTransaction(
      `PERFORM public.fn_erpnext_customer_missing('${l.workerId}', '${l.runId}', '${F.invoice}', 'CUST-1');`,
      () => retry(managerA.client, F.customer),
    );
    expect(holder.ok, holder.output).toBe(true);
    // customer_missing blocked the customer remote_missing; the retry then forgot its name.
    expect(contender.data).toEqual([{ outcome: "retried", status: "pending", waits_for: null }]);
    expect(await read(F.customer)).toMatchObject({ status: "pending", remote_name: null });
    expect(await read(F.invoice)).toMatchObject({ status: "pending", last_error_code: "customer_missing", run_id: null });
    endRun(l);
  });
});
