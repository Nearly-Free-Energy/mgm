/**
 * record_contract_readers.test.ts (RFC #494 § 3.2)
 *
 * Verifies, against a live local Supabase, the two readers a plugin that
 * records MGM's customers and invoices somewhere else reads through:
 * billing's issued invoices and community management's customer accounts.
 * Each is bound to one organization and is made for a scheduled job's
 * service client, which reads past row-level security, so the tests run them
 * on the service client and check that the organization filter holds by
 * itself:
 *   - the issued-invoice reader lists the organization's bills of closed
 *     periods, in id order and in pages, issued on or after a given day; never a
 *     draft period's bill and never another organization's, by list or by
 *     id; a bill closed in a community with no invoice prefix is listed as
 *     not issued;
 *   - the customer-account reader answers for the organization's tenants
 *     only, and reads contact details only when asked;
 *   - the organization-microgrid reader lists the organization's
 *     microgrids by name, id and name only, with their count, and never
 *     another organization's;
 *   - with a manager's own client each answers the same for their own
 *     organization and nothing for another, and with a super admin's, whose
 *     row-level security shows every organization, only the one it is
 *     bound to.
 *
 * Self-fixturing; honors `SKIP_RLS_TESTS=1` for runs without local Supabase.
 */

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  assertEnvironmentReady,
  shouldSkip,
  serviceClient,
  cleanupTestData,
  createTestUser,
  type TestUser,
} from "./rls.helpers";
import { createIssuedInvoiceReader } from "@/lib/billing/infrastructure/issued-invoice-reader";
import { createCustomerAccountReader } from "@/lib/community-management/infrastructure/customer-account-reader";
import { createOrganizationMicrogridReader } from "@/lib/community-management/infrastructure/organization-microgrid-reader";

const skip = shouldSkip();
const desc = skip ? describe.skip : describe;

if (skip) {
  console.log("[record_contract_readers] SKIP_RLS_TESTS=1 — skipping suite.");
}

const id = (group: number, n: number) => `4ec04d00-0000-4000-80${String(group).padStart(2, "0")}-${String(n).padStart(12, "0")}`;

const F = {
  orgA: id(0, 1),
  orgB: id(0, 2),
  commA: id(1, 1),
  commABare: id(1, 2),
  commB: id(1, 3),
  mgA: id(2, 1),
  mgABare: id(2, 2),
  mgB: id(2, 3),
  rateA: id(3, 1),
  rateABare: id(3, 2),
  rateB: id(3, 3),
  tenantA1: id(5, 1),
  tenantA2: id(5, 2),
  tenantABare: id(5, 3),
  tenantB: id(5, 4),
  periodAOct: id(6, 1),
  periodANov: id(6, 2),
  periodADraft: id(6, 3),
  periodABare: id(6, 4),
  periodB: id(6, 5),
  billAOct1: id(7, 1),
  billAOct2: id(7, 2),
  billANov1: id(7, 3),
  billADraft: id(7, 4),
  billABare: id(7, 5),
  billB: id(7, 6),
};

const EMAIL_A = `rcr-a-${Date.now()}@test.local`;
const EMAIL_B = `rcr-b-${Date.now()}@test.local`;
const EMAIL_SUPER = `rcr-super-${Date.now()}@test.local`;
let managerA: TestUser;
let managerB: TestUser;
let superAdmin: TestUser;
let svc: SupabaseClient;

async function insertOrThrow(table: string, rows: Record<string, unknown> | Record<string, unknown>[]): Promise<void> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { error } = await svc.from(table).insert(rows as any);
  if (error) throw new Error(`[record_contract_readers] fixture insert failed on ${table}: ${error.message}`);
}

async function close(client: SupabaseClient, periodId: string): Promise<void> {
  const review = await client.rpc("fn_billing_period_close_review", { _period_id: periodId });
  if (review.error) throw new Error(review.error.message);
  const r = review.data as { digest: string; acknowledgements: string[] };
  const closed = await client.rpc("fn_close_billing_period", {
    _period_id: periodId,
    _digest: r.digest,
    _acknowledged: r.acknowledgements,
  });
  if (closed.error) throw new Error(`[record_contract_readers] close failed: ${closed.error.message}`);
}

async function cleanupFixtures(): Promise<void> {
  await cleanupTestData({ orgIds: [F.orgA, F.orgB], userEmails: [EMAIL_A, EMAIL_B, EMAIL_SUPER] });
}

desc("the issued-invoice and customer-account readers", () => {
  beforeAll(async () => {
    if (skip) return;
    await assertEnvironmentReady();
    svc = await serviceClient();
    await cleanupFixtures();

    await insertOrThrow("organizations", [
      { id: F.orgA, name: "Readers Org A" },
      { id: F.orgB, name: "Readers Org B" },
    ]);
    await insertOrThrow("communities", [
      {
        id: F.commA,
        org_id: F.orgA,
        name: "Readers Comm A",
        invoice_prefix: "RCA",
        invoice_config: { payment: { due_days_after_issue: 14 } },
      },
      // Every row names the same keys: a batch insert sends NULL for a key
      // a row leaves out, and invoice_config is NOT NULL.
      { id: F.commABare, org_id: F.orgA, name: "Readers Comm A bare", invoice_prefix: null, invoice_config: {} },
      { id: F.commB, org_id: F.orgB, name: "Readers Comm B", invoice_prefix: "RCB", invoice_config: {} },
    ]);
    await insertOrThrow("microgrids", [
      { id: F.mgA, community_id: F.commA, name: "Readers MG A", currency: "UGX" },
      { id: F.mgABare, community_id: F.commABare, name: "Readers MG A bare", currency: "UGX" },
      { id: F.mgB, community_id: F.commB, name: "Readers MG B", currency: "UGX" },
    ]);
    // Before the periods, which pin the latest tariff on insert.
    const tariff = (rid: string, mg: string) => ({
      id: rid,
      microgrid_id: mg,
      tiers: [{ label: "T1", min_kwh: 1, max_kwh: null, rate_per_kwh: 500 }],
      service_charge: 1000,
      tax_rate: 0.18,
    });
    await insertOrThrow("rate_schedules", [tariff(F.rateA, F.mgA), tariff(F.rateABare, F.mgABare), tariff(F.rateB, F.mgB)]);
    // One at a time, so each row's absent columns take their defaults.
    await insertOrThrow("tenants", {
      id: F.tenantA1,
      microgrid_id: F.mgA,
      display_name: "Readers Works Ltd",
      primary_phone: "+256700000801",
      primary_email: "works@test.local",
      customer_type: "commercial",
      tax_id: "1000000001",
      unit_label: "A1",
    });
    await insertOrThrow("tenants", { id: F.tenantA2, microgrid_id: F.mgA, display_name: "Readers Home", primary_phone: "+256700000802" });
    await insertOrThrow("tenants", { id: F.tenantABare, microgrid_id: F.mgABare, display_name: "Readers Bare", primary_phone: "+256700000803" });
    await insertOrThrow("tenants", {
      id: F.tenantB,
      microgrid_id: F.mgB,
      display_name: "Readers Other Org",
      primary_phone: "+256700000804",
      tax_id: "2000000002",
    });
    await insertOrThrow("billing_periods", [
      { id: F.periodAOct, microgrid_id: F.mgA, start_date: "2026-10-01", end_date: "2026-10-31" },
      { id: F.periodANov, microgrid_id: F.mgA, start_date: "2026-11-01", end_date: "2026-11-30" },
      { id: F.periodADraft, microgrid_id: F.mgA, start_date: "2026-12-01", end_date: "2026-12-31" },
      { id: F.periodABare, microgrid_id: F.mgABare, start_date: "2026-11-01", end_date: "2026-11-30" },
      { id: F.periodB, microgrid_id: F.mgB, start_date: "2026-11-01", end_date: "2026-11-30" },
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
      bill(F.billAOct1, F.periodAOct, F.tenantA1),
      bill(F.billAOct2, F.periodAOct, F.tenantA2),
      bill(F.billANov1, F.periodANov, F.tenantA1),
      bill(F.billADraft, F.periodADraft, F.tenantA1),
      bill(F.billABare, F.periodABare, F.tenantABare),
      bill(F.billB, F.periodB, F.tenantB),
    ]);

    managerA = await createTestUser({ email: EMAIL_A, role: "org_manager", scopeId: F.orgA });
    managerB = await createTestUser({ email: EMAIL_B, role: "org_manager", scopeId: F.orgB });
    superAdmin = await createTestUser({ email: EMAIL_SUPER, role: "super_admin" });
    // Closed as a person closes them, which issues the bills.
    await close(managerA.client, F.periodAOct);
    await close(managerA.client, F.periodANov);
    await close(managerA.client, F.periodABare);
    await close(managerB.client, F.periodB);
  }, 90_000);

  afterAll(async () => {
    if (skip) return;
    await cleanupFixtures();
  }, 60_000);

  // ── Issued invoices ────────────────────────────────────────────────────────

  it("lists the organization's bills of closed periods, in id order, with their parts", async () => {
    const reader = createIssuedInvoiceReader({ client: svc, organizationId: F.orgA });
    const invoices = await reader.list({ issuedOnOrAfter: "2026-01-01", limit: 100 });
    expect(invoices.map((i) => i.id)).toEqual([F.billAOct1, F.billAOct2, F.billANov1, F.billABare]);

    const first = invoices[0];
    expect(first).toMatchObject({
      readiness: "ready",
      tenantId: F.tenantA1,
      microgridId: F.mgA,
      communityId: F.commA,
      period: { id: F.periodAOct, startDate: "2026-10-01", endDate: "2026-10-31" },
      currency: "UGX",
      lines: [{ tier: 1, label: "T1", quantityKwh: 10, ratePerKwh: 500, amount: 5000 }],
      serviceCharge: 1000,
      net: 6000,
      tax: 1080,
      taxRatePct: 18,
      total: 7080,
    });
    expect(first.number).toMatch(/^RCA-\d{4}-\d{5}$/);
    expect(first.issueDate).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    // The community's 14 days to pay.
    expect(Date.parse(first.dueDate!) - Date.parse(first.issueDate!)).toBe(14 * 86_400_000);
  });

  it("lists a bill closed in a community with no invoice prefix as not issued", async () => {
    const reader = createIssuedInvoiceReader({ client: svc, organizationId: F.orgA });
    const [bare] = await reader.get([F.billABare]);
    expect(bare).toMatchObject({ id: F.billABare, readiness: "not_issued", number: null, net: 6000 });
    expect(bare.issueDate).not.toBeNull();
  });

  it("takes only bills issued on or after the day asked for", async () => {
    // Every bill here was issued at its period's close, today; a bill with
    // no issue date never passes the filter (issuedOnOrAfter).
    const reader = createIssuedInvoiceReader({ client: svc, organizationId: F.orgA });
    const [first] = await reader.get([F.billAOct1]);
    const issued = first.issueDate!;
    const next = new Date(Date.parse(`${issued}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
    const invoices = await reader.list({ issuedOnOrAfter: issued, limit: 100 });
    expect(invoices.map((i) => i.id)).toEqual([F.billAOct1, F.billAOct2, F.billANov1, F.billABare]);
    expect(await reader.list({ issuedOnOrAfter: next, limit: 100 })).toEqual([]);
  });

  it("a page is filled from closed periods only: a draft period's bill takes no place in it", async () => {
    // The draft bill sorts between November's and the bare community's.
    const reader = createIssuedInvoiceReader({ client: svc, organizationId: F.orgA });
    const page = await reader.list({ issuedOnOrAfter: "2026-01-01", afterId: F.billANov1, limit: 1 });
    expect(page.map((i) => i.id)).toEqual([F.billABare]);
  });

  it("pages in id order", async () => {
    const reader = createIssuedInvoiceReader({ client: svc, organizationId: F.orgA });
    const seen: string[] = [];
    let afterId: string | undefined;
    for (let i = 0; i < 5; i++) {
      const page = await reader.list({ issuedOnOrAfter: "2026-01-01", afterId, limit: 3 });
      seen.push(...page.map((p) => p.id));
      if (page.length < 3) break;
      afterId = page[page.length - 1].id;
    }
    expect(seen).toEqual([F.billAOct1, F.billAOct2, F.billANov1, F.billABare]);
  });

  it("never answers a draft period's bill or another organization's, by list or by id", async () => {
    const readerA = createIssuedInvoiceReader({ client: svc, organizationId: F.orgA });
    expect(await readerA.get([F.billADraft, F.billB])).toEqual([]);
    expect((await readerA.get([F.billB, F.billANov1])).map((i) => i.id)).toEqual([F.billANov1]);

    const readerB = createIssuedInvoiceReader({ client: svc, organizationId: F.orgB });
    expect((await readerB.list({ issuedOnOrAfter: "2026-01-01", limit: 100 })).map((i) => i.id)).toEqual([F.billB]);
    // B's bill sorts after every bill of A. A page of one finds it only if
    // the organization is a filter in the query, not a check on its result.
    expect((await readerB.list({ issuedOnOrAfter: "2026-01-01", limit: 1 })).map((i) => i.id)).toEqual([F.billB]);
  });

  // ── Customer accounts ──────────────────────────────────────────────────────

  it("answers the organization's tenants with name, kind and tax number, and no contact unless asked", async () => {
    const reader = createCustomerAccountReader({ client: svc, organizationId: F.orgA });
    const accounts = await reader.get([F.tenantA1, F.tenantA2]);
    expect(accounts).toEqual([
      { tenantId: F.tenantA1, microgridId: F.mgA, name: "Readers Works Ltd", customerType: "commercial", taxId: "1000000001" },
      { tenantId: F.tenantA2, microgridId: F.mgA, name: "Readers Home", customerType: "residential", taxId: null },
    ]);

    const [withContact] = await reader.get([F.tenantA1], { withContact: true });
    expect(withContact.contact).toEqual({ email: "works@test.local", phone: "+256700000801" });
  });

  it("never answers another organization's tenant", async () => {
    const readerA = createCustomerAccountReader({ client: svc, organizationId: F.orgA });
    expect(await readerA.get([F.tenantB])).toEqual([]);
    expect((await readerA.get([F.tenantB, F.tenantA2], { withContact: true })).map((a) => a.tenantId)).toEqual([F.tenantA2]);
  });

  // ── Organization microgrids ────────────────────────────────────────────────

  it("lists the organization's microgrids by name, id and name only, with how many it has", async () => {
    const reader = createOrganizationMicrogridReader({ client: svc, organizationId: F.orgA });
    expect(await reader.list({ limit: 100 })).toEqual({
      microgrids: [
        { id: F.mgA, name: "Readers MG A" },
        { id: F.mgABare, name: "Readers MG A bare" },
      ],
      total: 2,
    });
    // A short page still counts them all.
    expect(await reader.list({ limit: 1 })).toEqual({ microgrids: [{ id: F.mgA, name: "Readers MG A" }], total: 2 });
  });

  it("never lists another organization's microgrid", async () => {
    const readerB = createOrganizationMicrogridReader({ client: svc, organizationId: F.orgB });
    expect(await readerB.list({ limit: 100 })).toEqual({ microgrids: [{ id: F.mgB, name: "Readers MG B" }], total: 1 });
  });

  // ── A person's own client ──────────────────────────────────────────────────

  it("with a manager's own client: the same for their organization, nothing for another", async () => {
    const own = createIssuedInvoiceReader({ client: managerA.client, organizationId: F.orgA });
    expect((await own.list({ issuedOnOrAfter: "2026-01-01", limit: 100 })).map((i) => i.id)).toEqual([
      F.billAOct1,
      F.billAOct2,
      F.billANov1,
      F.billABare,
    ]);
    const foreign = createIssuedInvoiceReader({ client: managerA.client, organizationId: F.orgB });
    expect(await foreign.list({ issuedOnOrAfter: "2026-01-01", limit: 100 })).toEqual([]);

    const accounts = createCustomerAccountReader({ client: managerA.client, organizationId: F.orgB });
    expect(await accounts.get([F.tenantB])).toEqual([]);

    const ownMicrogrids = createOrganizationMicrogridReader({ client: managerA.client, organizationId: F.orgA });
    expect((await ownMicrogrids.list({ limit: 100 })).total).toBe(2);
    const foreignMicrogrids = createOrganizationMicrogridReader({ client: managerA.client, organizationId: F.orgB });
    expect(await foreignMicrogrids.list({ limit: 100 })).toEqual({ microgrids: [], total: 0 });
  });

  it("with a super admin's own client, which reads every organization: only the one each reader is bound to", async () => {
    const microgrids = createOrganizationMicrogridReader({ client: superAdmin.client, organizationId: F.orgB });
    expect(await microgrids.list({ limit: 100 })).toEqual({ microgrids: [{ id: F.mgB, name: "Readers MG B" }], total: 1 });
    const accounts = createCustomerAccountReader({ client: superAdmin.client, organizationId: F.orgA });
    expect((await accounts.get([F.tenantA1, F.tenantB])).map((a) => a.tenantId)).toEqual([F.tenantA1]);
    const invoices = createIssuedInvoiceReader({ client: superAdmin.client, organizationId: F.orgB });
    expect((await invoices.get([F.billAOct1, F.billB])).map((i) => i.id)).toEqual([F.billB]);
  });
});
