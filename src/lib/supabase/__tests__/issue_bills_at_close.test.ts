/**
 * issue_bills_at_close.test.ts (migration 20261212100000, RFC #494 § 10)
 *
 * Verifies, against a live local Supabase through PostgREST, that a bill is
 * issued when its period is closed. As an org manager except where noted:
 *   - fn_close_billing_period gives every bill of the period the same issue
 *     date, today in the period's time zone, and a number in the year of
 *     that date, in the order the bills were made, and records both in the
 *     audit row; a refused close issues nothing and uses no number;
 *   - a community with no invoice prefix still closes: its bills get their
 *     issue date and no number, and are numbered later, in the year of the
 *     issue date they already have;
 *   - fn_billing_line_item_issue numbers a bill once: a second call answers
 *     the same number and uses none; a bill that already held a number keeps
 *     it and its date through the close;
 *   - it refuses a bill of an open period, a bill of another organization, a
 *     tenant of the microgrid, an agent token and anon, and a missing prefix
 *     when a number is required;
 *   - a signed-in manager cannot set, change or clear a bill's issue date or
 *     number directly, on insert or update, while a resend of the stored
 *     values is accepted and the service role is exempt;
 *   - a number written by the service role with no issue date gets today's.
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
  clientAs,
  mintAgentJwt,
  testAnonKey,
  type TestUser,
} from "./rls.helpers";

const skip = shouldSkip();
const desc = skip ? describe.skip : describe;

if (skip) {
  console.log("[issue_bills_at_close] SKIP_RLS_TESTS=1 — skipping suite.");
}

// A zone far from UTC, so a date taken in UTC by mistake differs from the
// expected one for most of the day.
const ZONE = "Pacific/Kiritimati";

const FIXTURE = {
  org: "155ed000-0000-4000-8000-00000000000a",
  orgOther: "155ed000-0000-4000-8000-00000000000b",
  // commPrefixed has the prefix ISS; commBare has none.
  commPrefixed: "155ed000-0000-4000-8001-00000000000a",
  commBare: "155ed000-0000-4000-8001-00000000000b",
  mgClose: "155ed000-0000-4000-8002-00000000000a",
  mgRefused: "155ed000-0000-4000-8002-00000000000b",
  mgEarly: "155ed000-0000-4000-8002-00000000000c",
  mgBare: "155ed000-0000-4000-8002-00000000000d",
  tClose1: "155ed000-0000-4000-8005-00000000000a",
  tClose2: "155ed000-0000-4000-8005-00000000000b",
  tRefused: "155ed000-0000-4000-8005-00000000000c",
  tEarly1: "155ed000-0000-4000-8005-00000000000d",
  tEarly2: "155ed000-0000-4000-8005-00000000000e",
  tBare: "155ed000-0000-4000-8005-00000000000f",
  tInsert: "155ed000-0000-4000-8005-000000000010",
  periodClose: "155ed000-0000-4000-8006-00000000000a",
  periodRefused: "155ed000-0000-4000-8006-00000000000b",
  periodEarly: "155ed000-0000-4000-8006-00000000000c",
  periodBare: "155ed000-0000-4000-8006-00000000000d",
  billClose1: "155ed000-0000-4000-8007-00000000000a",
  billClose2: "155ed000-0000-4000-8007-00000000000b",
  billRefused: "155ed000-0000-4000-8007-00000000000c",
  billEarly1: "155ed000-0000-4000-8007-00000000000d",
  billEarly2: "155ed000-0000-4000-8007-00000000000e",
  billBare: "155ed000-0000-4000-8007-00000000000f",
};

const EMAIL_MANAGER = `iss-orgmgr-${Date.now()}@test.local`;
const EMAIL_OTHER = `iss-other-${Date.now()}@test.local`;
const EMAIL_TENANT = `iss-tenant-${Date.now()}@test.local`;

let manager: TestUser;
let other: TestUser;
let tenantUser: TestUser;

type Bill = { id: string; invoice_number: string | null; issue_date: string | null };
type RpcError = { code?: string; message?: string; details?: string } | null;

function todayIn(zone: string): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: zone }).format(new Date());
}

async function insertOrThrow(
  client: SupabaseClient,
  table: string,
  rows: Record<string, unknown> | Record<string, unknown>[],
): Promise<void> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { error } = await client.from(table).insert(rows as any);
  if (error) {
    throw new Error(`[issue_bills_at_close] fixture insert failed on ${table}: ${error.message}`);
  }
}

async function bills(periodId: string): Promise<Bill[]> {
  const svc = await serviceClient();
  const { data, error } = await svc
    .from("billing_line_items")
    .select("id, invoice_number, issue_date")
    .eq("billing_period_id", periodId)
    .order("created_at")
    .order("id");
  if (error) throw new Error(error.message);
  return data as Bill[];
}

async function counter(communityId: string, year: number): Promise<number | null> {
  const svc = await serviceClient();
  const { data, error } = await svc
    .from("invoice_counters")
    .select("counter")
    .eq("community_id", communityId)
    .eq("year", year)
    .maybeSingle();
  if (error) throw new Error(error.message);
  return (data as { counter: number } | null)?.counter ?? null;
}

async function closePeriod(client: SupabaseClient, periodId: string, digest?: string) {
  const { data: review, error: reviewError } = await client.rpc("fn_billing_period_close_review", {
    _period_id: periodId,
  });
  if (reviewError) throw new Error(reviewError.message);
  const r = review as { digest: string; acknowledgements: string[] };
  return client.rpc("fn_close_billing_period", {
    _period_id: periodId,
    _digest: digest ?? r.digest,
    _acknowledged: r.acknowledgements,
  });
}

function issue(client: SupabaseClient, lineItemId: string, requireNumber?: boolean) {
  return client.rpc("fn_billing_line_item_issue", {
    _line_item_id: lineItemId,
    ...(requireNumber === undefined ? {} : { _require_number: requireNumber }),
  });
}

function expectDenied(error: RpcError) {
  // 42501 from the grant, or PGRST202 once PostgREST has dropped the
  // function from the role's schema cache (CLAUDE.md, "PostgREST surface
  // varies by REVOKE pattern").
  expect(
    error?.code === "42501" ||
      error?.code === "PGRST202" ||
      error?.message?.toLowerCase().includes("permission denied"),
    JSON.stringify(error),
  ).toBe(true);
}

async function cleanupFixtures(): Promise<void> {
  await cleanupTestData({
    orgIds: [FIXTURE.org, FIXTURE.orgOther],
    userEmails: [EMAIL_MANAGER, EMAIL_OTHER, EMAIL_TENANT],
  });
}

desc("20261212100000_issue_bills_at_close.sql", () => {
  const year = Number(todayIn(ZONE).slice(0, 4));

  beforeAll(async () => {
    if (skip) return;
    await assertEnvironmentReady();
    const svc = await serviceClient();
    await cleanupFixtures();

    await insertOrThrow(svc, "organizations", [
      { id: FIXTURE.org, name: "Issue Bills Org" },
      { id: FIXTURE.orgOther, name: "Issue Bills Other Org" },
    ]);
    await insertOrThrow(svc, "communities", [
      { id: FIXTURE.commPrefixed, org_id: FIXTURE.org, name: "ISS Comm prefixed", invoice_prefix: "ISS" },
      { id: FIXTURE.commBare, org_id: FIXTURE.org, name: "ISS Comm bare" },
    ]);
    await insertOrThrow(svc, "microgrids", [
      { id: FIXTURE.mgClose, community_id: FIXTURE.commPrefixed, name: "ISS MG close", currency: "UGX", timezone: ZONE },
      { id: FIXTURE.mgRefused, community_id: FIXTURE.commPrefixed, name: "ISS MG refused", currency: "UGX", timezone: ZONE },
      { id: FIXTURE.mgEarly, community_id: FIXTURE.commPrefixed, name: "ISS MG early", currency: "UGX", timezone: ZONE },
      { id: FIXTURE.mgBare, community_id: FIXTURE.commBare, name: "ISS MG bare", currency: "UGX", timezone: ZONE },
    ]);
    await insertOrThrow(svc, "tenants", [
      { id: FIXTURE.tClose1, microgrid_id: FIXTURE.mgClose, display_name: "ISS close 1", primary_phone: "+256700000501" },
      { id: FIXTURE.tClose2, microgrid_id: FIXTURE.mgClose, display_name: "ISS close 2", primary_phone: "+256700000502" },
      { id: FIXTURE.tRefused, microgrid_id: FIXTURE.mgRefused, display_name: "ISS refused", primary_phone: "+256700000503" },
      { id: FIXTURE.tEarly1, microgrid_id: FIXTURE.mgEarly, display_name: "ISS early 1", primary_phone: "+256700000504" },
      { id: FIXTURE.tEarly2, microgrid_id: FIXTURE.mgEarly, display_name: "ISS early 2", primary_phone: "+256700000505" },
      { id: FIXTURE.tBare, microgrid_id: FIXTURE.mgBare, display_name: "ISS bare", primary_phone: "+256700000506" },
      { id: FIXTURE.tInsert, microgrid_id: FIXTURE.mgRefused, display_name: "ISS insert", primary_phone: "+256700000507" },
    ]);
    await insertOrThrow(svc, "billing_periods", [
      { id: FIXTURE.periodClose, microgrid_id: FIXTURE.mgClose, start_date: "2026-10-01", end_date: "2026-10-31" },
      { id: FIXTURE.periodRefused, microgrid_id: FIXTURE.mgRefused, start_date: "2026-10-01", end_date: "2026-10-31" },
      { id: FIXTURE.periodEarly, microgrid_id: FIXTURE.mgEarly, start_date: "2026-10-01", end_date: "2026-10-31" },
      { id: FIXTURE.periodBare, microgrid_id: FIXTURE.mgBare, start_date: "2026-10-01", end_date: "2026-10-31" },
    ]);
    const bill = (id: string, period: string, tenant: string, createdAt: string) => ({
      id,
      billing_period_id: period,
      tenant_id: tenant,
      usage_kwh: 4,
      total_amount: 2000,
      tier_breakdown: [{ label: "T1", kwh: 4, amount: 2000 }],
      created_at: createdAt,
    });
    await insertOrThrow(svc, "billing_line_items", [
      // billClose2 was made first, so it is numbered first although its id
      // sorts second.
      bill(FIXTURE.billClose1, FIXTURE.periodClose, FIXTURE.tClose1, "2026-11-02T09:00:00Z"),
      bill(FIXTURE.billClose2, FIXTURE.periodClose, FIXTURE.tClose2, "2026-11-01T09:00:00Z"),
      bill(FIXTURE.billRefused, FIXTURE.periodRefused, FIXTURE.tRefused, "2026-11-01T09:00:00Z"),
      bill(FIXTURE.billEarly1, FIXTURE.periodEarly, FIXTURE.tEarly1, "2026-11-01T09:00:00Z"),
      bill(FIXTURE.billEarly2, FIXTURE.periodEarly, FIXTURE.tEarly2, "2026-11-02T09:00:00Z"),
      bill(FIXTURE.billBare, FIXTURE.periodBare, FIXTURE.tBare, "2026-11-01T09:00:00Z"),
    ]);

    manager = await createTestUser({ email: EMAIL_MANAGER, role: "org_manager", scopeId: FIXTURE.org });
    other = await createTestUser({ email: EMAIL_OTHER, role: "org_manager", scopeId: FIXTURE.orgOther });
    tenantUser = await createTestUser({ email: EMAIL_TENANT, role: "tenant", scopeId: FIXTURE.tRefused });
  }, 60_000);

  afterAll(async () => {
    if (skip) return;
    await cleanupFixtures();
  }, 60_000);

  // ── Who may issue ──────────────────────────────────────────────────────────

  it("refuses a bill of another organization, a tenant, an agent token and anon, and issues nothing", async () => {
    const otherOrg = await issue(other.client, FIXTURE.billRefused);
    expect(otherOrg.error?.code).toBe("P0002");
    expect(otherOrg.error?.details).toBe("billing_line_item_not_found");

    const tenant = await issue(tenantUser.client, FIXTURE.billRefused);
    expect(tenant.error?.code).toBe("P0002");

    const agent = await issue(clientAs(await mintAgentJwt(manager.userId)), FIXTURE.billRefused);
    expectDenied(agent.error);

    const anon = await issue(clientAs(testAnonKey()!), FIXTURE.billRefused);
    expectDenied(anon.error);

    expect(await bills(FIXTURE.periodRefused)).toEqual([
      { id: FIXTURE.billRefused, invoice_number: null, issue_date: null },
    ]);
  });

  it("refuses a bill of an open period, whether or not a number is required, and uses no number", async () => {
    const before = await counter(FIXTURE.commPrefixed, year);
    for (const requireNumber of [true, false]) {
      const { error } = await issue(manager.client, FIXTURE.billRefused, requireNumber);
      expect(error?.code).toBe("23514");
      expect(error?.details).toBe("billing_period_open");
    }
    expect(await bills(FIXTURE.periodRefused)).toEqual([
      { id: FIXTURE.billRefused, invoice_number: null, issue_date: null },
    ]);
    expect(await counter(FIXTURE.commPrefixed, year)).toBe(before);
  });

  it("a manager cannot set a draft bill's issue date or number directly, nor insert a bill that has them", async () => {
    for (const patch of [{ issue_date: "2026-01-01" }, { invoice_number: "ISS-2026-90001" }]) {
      const { error } = await manager.client.from("billing_line_items").update(patch).eq("id", FIXTURE.billRefused);
      expect(error?.code, JSON.stringify(patch)).toBe("23514");
      expect(error?.details).toBe("issue_guarded");
    }
    const inserted = await manager.client.from("billing_line_items").insert({
      billing_period_id: FIXTURE.periodRefused,
      tenant_id: FIXTURE.tInsert,
      usage_kwh: 1,
      total_amount: 500,
      tier_breakdown: [],
      issue_date: "2026-01-01",
    });
    expect(inserted.error?.code).toBe("23514");
    expect(inserted.error?.details).toBe("issue_guarded");
    expect(await bills(FIXTURE.periodRefused)).toEqual([
      { id: FIXTURE.billRefused, invoice_number: null, issue_date: null },
    ]);
  });

  // ── The close ──────────────────────────────────────────────────────────────

  it("a refused close issues no bill and uses no number", async () => {
    const before = await counter(FIXTURE.commPrefixed, year);
    const { error } = await closePeriod(manager.client, FIXTURE.periodRefused, "v1:stale");
    expect(error?.message?.startsWith("billing_close_totals_changed:"), error?.message).toBe(true);
    expect(await bills(FIXTURE.periodRefused)).toEqual([
      { id: FIXTURE.billRefused, invoice_number: null, issue_date: null },
    ]);
    expect(await counter(FIXTURE.commPrefixed, year)).toBe(before);
  });

  it("closing issues every bill: one date, in the period's zone, and numbers in the order the bills were made", async () => {
    const before = (await counter(FIXTURE.commPrefixed, year)) ?? 0;
    const expectedDate = todayIn(ZONE);
    const { error } = await closePeriod(manager.client, FIXTURE.periodClose);
    expect(error).toBeNull();

    const number = (n: number) => `ISS-${year}-${String(before + n).padStart(5, "0")}`;
    const issued = await bills(FIXTURE.periodClose);
    // Midnight in the zone may pass between taking the date and the close.
    const date = issued[0].issue_date;
    expect([expectedDate, todayIn(ZONE)]).toContain(date);
    expect(issued).toEqual([
      { id: FIXTURE.billClose2, invoice_number: number(1), issue_date: date },
      { id: FIXTURE.billClose1, invoice_number: number(2), issue_date: date },
    ]);
    expect(await counter(FIXTURE.commPrefixed, year)).toBe(before + 2);

    const svc = await serviceClient();
    const { data: audit } = await svc
      .from("billing_audit_log")
      .select("details")
      .eq("billing_period_id", FIXTURE.periodClose)
      .eq("event_type", "period_closed");
    expect(audit).toHaveLength(1);
    expect((audit![0] as { details: Record<string, unknown> }).details).toMatchObject({
      issue_date: date,
      bills_numbered: 2,
    });
  });

  it("a manager cannot change or clear an issued bill's date or number directly, and a resend of them is accepted", async () => {
    const [bill] = await bills(FIXTURE.periodClose);
    for (const patch of [
      { issue_date: "2026-01-01" },
      { invoice_number: "ISS-2026-90002" },
      { invoice_number: null },
    ]) {
      const { error } = await manager.client.from("billing_line_items").update(patch).eq("id", bill.id);
      expect(error?.code, JSON.stringify(patch)).toBe("23514");
      expect(error?.details).toBe("issue_guarded");
    }
    // Clearing the date of a numbered bill cannot leave it without one: the
    // default puts today's back, which is refused unless that is the date
    // the bill already has. Either way the bill is unchanged (below).
    const cleared = await manager.client.from("billing_line_items").update({ issue_date: null }).eq("id", bill.id);
    expect(cleared.error === null || cleared.error.details === "issue_guarded", JSON.stringify(cleared.error)).toBe(true);
    expect((await bills(FIXTURE.periodClose))[0]).toEqual(bill);

    const resend = await manager.client
      .from("billing_line_items")
      .update({ invoice_number: bill.invoice_number, issue_date: bill.issue_date })
      .eq("id", bill.id)
      .select("id, invoice_number, issue_date");
    expect(resend.error).toBeNull();
    expect(resend.data).toEqual([bill]);
    expect((await bills(FIXTURE.periodClose))[0]).toEqual(bill);
  });

  it("a bill that already holds a number keeps it and its date through the close, and a second issue uses no number", async () => {
    // Numbered before bills were issued at close, by a download in an open period.
    const svc = await serviceClient();
    const early = { invoice_number: "ISS-2025-00412", issue_date: "2025-12-20" };
    const numbered = await svc.from("billing_line_items").update(early).eq("id", FIXTURE.billEarly2);
    expect(numbered.error).toBeNull();
    const before = (await counter(FIXTURE.commPrefixed, year)) ?? 0;

    const { error } = await closePeriod(manager.client, FIXTURE.periodEarly);
    expect(error).toBeNull();
    const issued = await bills(FIXTURE.periodEarly);
    expect(issued[1]).toEqual({ id: FIXTURE.billEarly2, ...early });
    expect(issued[0].invoice_number).toBe(`ISS-${year}-${String(before + 1).padStart(5, "0")}`);
    expect(await counter(FIXTURE.commPrefixed, year)).toBe(before + 1);

    for (const bill of issued) {
      const again = await issue(manager.client, bill.id);
      expect(again.error).toBeNull();
      expect(again.data).toEqual([{ invoice_number: bill.invoice_number, issue_date: bill.issue_date }]);
    }
    expect(await counter(FIXTURE.commPrefixed, year)).toBe(before + 1);
  });

  // ── A community with no prefix ─────────────────────────────────────────────

  it("a community with no prefix closes: its bills get their issue date and no number", async () => {
    const { error } = await closePeriod(manager.client, FIXTURE.periodBare);
    expect(error).toBeNull();
    const [bill] = await bills(FIXTURE.periodBare);
    expect(bill.invoice_number).toBeNull();
    expect(bill.issue_date).toMatch(/^\d{4}-\d{2}-\d{2}$/);

    const svc = await serviceClient();
    const { data: audit } = await svc
      .from("billing_audit_log")
      .select("details")
      .eq("billing_period_id", FIXTURE.periodBare)
      .eq("event_type", "period_closed");
    expect((audit![0] as { details: Record<string, unknown> }).details).toMatchObject({ bills_numbered: 0 });
  });

  it("refuses to number it while a number is required and there is no prefix, and answers without one otherwise", async () => {
    const required = await issue(manager.client, FIXTURE.billBare);
    expect(required.error?.code).toBe("23514");
    expect(required.error?.details).toBe("missing_invoice_prefix");

    const optional = await issue(manager.client, FIXTURE.billBare, false);
    expect(optional.error).toBeNull();
    expect((optional.data as { invoice_number: string | null }[])[0].invoice_number).toBeNull();
  });

  it("numbers it later in the year of the issue date it already has, not the year of the day it is numbered", async () => {
    const svc = await serviceClient();
    // The bill was issued on the last day of an earlier year.
    const moved = await svc.from("billing_line_items").update({ issue_date: "2025-12-31" }).eq("id", FIXTURE.billBare);
    expect(moved.error).toBeNull();
    const prefixed = await svc.from("communities").update({ invoice_prefix: "BARE" }).eq("id", FIXTURE.commBare);
    expect(prefixed.error).toBeNull();

    const { data, error } = await issue(manager.client, FIXTURE.billBare);
    expect(error).toBeNull();
    expect(data).toEqual([{ invoice_number: "BARE-2025-00001", issue_date: "2025-12-31" }]);
    expect(await counter(FIXTURE.commBare, 2025)).toBe(1);
    expect(await counter(FIXTURE.commBare, year)).toBeNull();
  });

  // ── The column ─────────────────────────────────────────────────────────────

  it("the service role is exempt: a number it writes without an issue date gets today's, and a date written with it is kept", async () => {
    const svc = await serviceClient();
    const expectedDate = todayIn(ZONE);
    const numbered = await svc
      .from("billing_line_items")
      .update({ invoice_number: "ISS-2026-99998" })
      .eq("id", FIXTURE.billRefused)
      .select("invoice_number, issue_date")
      .single();
    expect(numbered.error).toBeNull();
    expect([expectedDate, todayIn(ZONE)]).toContain((numbered.data as Bill).issue_date);

    // Clearing the date of a numbered bill puts today's back.
    const cleared = await svc
      .from("billing_line_items")
      .update({ issue_date: null })
      .eq("id", FIXTURE.billRefused)
      .select("issue_date")
      .single();
    expect(cleared.error).toBeNull();
    expect((cleared.data as Bill).issue_date).not.toBeNull();

    const dated = await svc
      .from("billing_line_items")
      .update({ invoice_number: "ISS-2026-99997", issue_date: "2026-11-05" })
      .eq("id", FIXTURE.billRefused)
      .select("invoice_number, issue_date")
      .single();
    expect(dated.data).toEqual({ invoice_number: "ISS-2026-99997", issue_date: "2026-11-05" });
  });
});
