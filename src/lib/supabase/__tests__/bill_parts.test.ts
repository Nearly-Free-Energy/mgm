/**
 * bill_parts.test.ts (migration 20261212110000, RFC #494 § 10)
 *
 * Verifies, against a live local Supabase through PostgREST, that a bill
 * stores what its total is made of:
 *   - a bill written by fn_record_line_item_with_audit, as an org manager,
 *     gets its service charge, net, tax and tax rate from the tariff its
 *     period is pinned to, and they add up: lines + service charge = net,
 *     net + tax = total, and tax = round(net × rate) for a total the
 *     application's formula made;
 *   - a change to the bill's total or lines works them out again;
 *   - nobody writes a part directly: a manager's and the service role's
 *     values are replaced by the worked-out ones;
 *   - a bill in a period pinned to no tariff has none, and gets them when
 *     the period is pinned.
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
  runAsDatabaseOwner,
  type TestUser,
} from "./rls.helpers";
import { calculateTieredCost } from "@/lib/billing/calculations";

const skip = shouldSkip();
const desc = skip ? describe.skip : describe;

if (skip) {
  console.log("[bill_parts] SKIP_RLS_TESTS=1 — skipping suite.");
}

const FIXTURE = {
  org: "b111ba70-0000-4000-8000-00000000000a",
  comm: "b111ba70-0000-4000-8001-00000000000a",
  mg: "b111ba70-0000-4000-8002-00000000000a",
  mgUnpinned: "b111ba70-0000-4000-8002-00000000000b",
  rate: "b111ba70-0000-4000-8003-00000000000a",
  rateLater: "b111ba70-0000-4000-8003-00000000000b",
  tenant: "b111ba70-0000-4000-8005-00000000000a",
  tenantDirect: "b111ba70-0000-4000-8005-00000000000b",
  tenantUnpinned: "b111ba70-0000-4000-8005-00000000000c",
  period: "b111ba70-0000-4000-8006-00000000000a",
  periodUnpinned: "b111ba70-0000-4000-8006-00000000000b",
  billDirect: "b111ba70-0000-4000-8007-00000000000b",
  billUnpinned: "b111ba70-0000-4000-8007-00000000000c",
};

// A tariff with a fractional rate, a service charge and tax, as a real one has.
const TIERS = [
  { label: "T1", min_kwh: 1, max_kwh: 15, rate_per_kwh: 250 },
  { label: "T2", min_kwh: 16, max_kwh: null, rate_per_kwh: 779.4 },
];
const SERVICE_CHARGE = 7320;
const TAX_RATE = 0.18;

const EMAIL_MANAGER = `parts-orgmgr-${Date.now()}@test.local`;
let manager: TestUser;

type Parts = {
  total_amount: number;
  service_charge_amount: number | null;
  net_amount: number | null;
  tax_amount: number | null;
  tax_rate: number | null;
};
const PART_COLUMNS = "total_amount, service_charge_amount, net_amount, tax_amount, tax_rate";

async function insertOrThrow(
  client: SupabaseClient,
  table: string,
  rows: Record<string, unknown> | Record<string, unknown>[],
): Promise<void> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { error } = await client.from(table).insert(rows as any);
  if (error) throw new Error(`[bill_parts] fixture insert failed on ${table}: ${error.message}`);
}

async function parts(id: string): Promise<Parts> {
  const svc = await serviceClient();
  const { data, error } = await svc.from("billing_line_items").select(PART_COLUMNS).eq("id", id).single();
  if (error) throw new Error(error.message);
  const row = data as unknown as Record<string, number | string | null>;
  const n = (v: number | string | null) => (v === null ? null : Number(v));
  return {
    total_amount: Number(row.total_amount),
    service_charge_amount: n(row.service_charge_amount),
    net_amount: n(row.net_amount),
    tax_amount: n(row.tax_amount),
    tax_rate: n(row.tax_rate),
  };
}

async function cleanupFixtures(): Promise<void> {
  await cleanupTestData({ orgIds: [FIXTURE.org], userEmails: [EMAIL_MANAGER] });
}

desc("20261212110000_bill_parts.sql", () => {
  beforeAll(async () => {
    if (skip) return;
    await assertEnvironmentReady();
    const svc = await serviceClient();
    await cleanupFixtures();

    await insertOrThrow(svc, "organizations", { id: FIXTURE.org, name: "Bill Parts Org" });
    await insertOrThrow(svc, "communities", { id: FIXTURE.comm, org_id: FIXTURE.org, name: "Parts Comm" });
    await insertOrThrow(svc, "microgrids", [
      { id: FIXTURE.mg, community_id: FIXTURE.comm, name: "Parts MG", currency: "UGX" },
      { id: FIXTURE.mgUnpinned, community_id: FIXTURE.comm, name: "Parts MG unpinned", currency: "UGX" },
    ]);
    // Before the period, which pins the latest tariff on insert.
    await insertOrThrow(svc, "rate_schedules", {
      id: FIXTURE.rate,
      microgrid_id: FIXTURE.mg,
      tiers: TIERS,
      service_charge: SERVICE_CHARGE,
      tax_rate: TAX_RATE,
    });
    await insertOrThrow(svc, "tenants", [
      { id: FIXTURE.tenant, microgrid_id: FIXTURE.mg, display_name: "Parts tenant", primary_phone: "+256700000601" },
      { id: FIXTURE.tenantDirect, microgrid_id: FIXTURE.mg, display_name: "Parts direct", primary_phone: "+256700000602" },
      { id: FIXTURE.tenantUnpinned, microgrid_id: FIXTURE.mgUnpinned, display_name: "Parts unpinned", primary_phone: "+256700000603" },
    ]);
    // mgUnpinned has no tariff yet, so its period is pinned to none.
    await insertOrThrow(svc, "billing_periods", [
      { id: FIXTURE.period, microgrid_id: FIXTURE.mg, start_date: "2026-10-01", end_date: "2026-10-31" },
      { id: FIXTURE.periodUnpinned, microgrid_id: FIXTURE.mgUnpinned, start_date: "2026-10-01", end_date: "2026-10-31" },
    ]);
    await insertOrThrow(svc, "billing_line_items", [
      {
        id: FIXTURE.billDirect,
        billing_period_id: FIXTURE.period,
        tenant_id: FIXTURE.tenantDirect,
        usage_kwh: 10,
        total_amount: 11588,
        tier_breakdown: [{ label: "T1", kwh: 10, amount: 2500 }],
      },
      {
        id: FIXTURE.billUnpinned,
        billing_period_id: FIXTURE.periodUnpinned,
        tenant_id: FIXTURE.tenantUnpinned,
        usage_kwh: 10,
        total_amount: 2950,
        tier_breakdown: [{ label: "T1", kwh: 10, amount: 2500 }],
      },
    ]);
    manager = await createTestUser({ email: EMAIL_MANAGER, role: "org_manager", scopeId: FIXTURE.org });
  }, 60_000);

  afterAll(async () => {
    if (skip) return;
    await cleanupFixtures();
  }, 60_000);

  it.each([0, 9.5, 15, 53.214, 187.006])(
    "a bill the application calculated for %s kWh stores parts that add up and follow the tariff",
    async (usage) => {
      const calc = calculateTieredCost(usage, TIERS, SERVICE_CHARGE, TAX_RATE);
      const { data, error } = await manager.client.rpc("fn_record_line_item_with_audit", {
        _billing_period_id: FIXTURE.period,
        _tenant_id: FIXTURE.tenant,
        _device_id: null,
        _usage_kwh: usage,
        _start_kwh: 100,
        _end_kwh: 100 + usage,
        _tier_breakdown: calc.tierBreakdown,
        _total_amount: calc.totalAmount,
        _reading_source: "manual",
        _entered_by_user_id: manager.userId,
        _manual_reason: "test",
        _actor_user_id: manager.userId,
        _audit_details: {},
        _rate_schedule_id: FIXTURE.rate,
      });
      expect(error).toBeNull();
      const stored = await parts((data as { id: string }).id);
      // What the application computed is what the database stored.
      expect(stored).toEqual({
        total_amount: calc.totalAmount,
        service_charge_amount: calc.serviceCharge,
        net_amount: calc.netAmount,
        tax_amount: calc.taxAmount,
        tax_rate: TAX_RATE,
      });
      const lines = calc.tierBreakdown.reduce((sum, t) => sum + t.amount, 0);
      expect(stored.net_amount).toBe(lines + stored.service_charge_amount!);
      expect(stored.net_amount! + stored.tax_amount!).toBe(stored.total_amount);
      expect(stored.tax_amount).toBe(Math.round(stored.net_amount! * TAX_RATE));
    },
  );

  it("a fixture's bill gets its parts on insert: tax is whatever the total leaves over the net", async () => {
    // 2,500 of lines + 7,320 = 9,820 net; the total of 11,588 leaves 1,768.
    expect(await parts(FIXTURE.billDirect)).toEqual({
      total_amount: 11588,
      service_charge_amount: 7320,
      net_amount: 9820,
      tax_amount: 1768,
      tax_rate: 0.18,
    });
  });

  it("works the parts out again when the total or the lines change", async () => {
    const svc = await serviceClient();
    const changed = await svc
      .from("billing_line_items")
      .update({ total_amount: 12768, tier_breakdown: [{ label: "T1", kwh: 14, amount: 3500 }] })
      .eq("id", FIXTURE.billDirect);
    expect(changed.error).toBeNull();
    expect(await parts(FIXTURE.billDirect)).toMatchObject({ net_amount: 10820, tax_amount: 1948, total_amount: 12768 });
  });

  it("nobody writes a part directly: a manager's and the service role's values are worked out again", async () => {
    const before = await parts(FIXTURE.billDirect);
    const svc = await serviceClient();
    for (const client of [manager.client, svc]) {
      for (const patch of [
        { net_amount: 1 },
        { tax_amount: 0 },
        { service_charge_amount: 0 },
        { tax_rate: 0 },
        { service_charge_amount: null, net_amount: null, tax_amount: null, tax_rate: null },
      ]) {
        const { error } = await client.from("billing_line_items").update(patch).eq("id", FIXTURE.billDirect);
        expect(error, JSON.stringify(patch)).toBeNull();
        expect(await parts(FIXTURE.billDirect), JSON.stringify(patch)).toEqual(before);
      }
    }
  });

  it("a bill in a period pinned to no tariff has no parts, and gets them when the period is pinned", async () => {
    expect(await parts(FIXTURE.billUnpinned)).toEqual({
      total_amount: 2950,
      service_charge_amount: null,
      net_amount: null,
      tax_amount: null,
      tax_rate: null,
    });

    const svc = await serviceClient();
    await insertOrThrow(svc, "rate_schedules", {
      id: FIXTURE.rateLater,
      microgrid_id: FIXTURE.mgUnpinned,
      tiers: TIERS,
      service_charge: 0,
      tax_rate: TAX_RATE,
    });
    // Pinning a period that already has a bill is the database owner's
    // reconciliation (20260929070611); no API role may do it.
    const pinned = runAsDatabaseOwner(
      `UPDATE billing_periods SET rate_schedule_id = '${FIXTURE.rateLater}' WHERE id = '${FIXTURE.periodUnpinned}'`,
    );
    expect(pinned.ok, pinned.output).toBe(true);
    expect(await parts(FIXTURE.billUnpinned)).toEqual({
      total_amount: 2950,
      service_charge_amount: 0,
      net_amount: 2500,
      tax_amount: 450,
      tax_rate: 0.18,
    });
  });

  it("the trigger functions are not callable by the API roles", () => {
    const result = runAsDatabaseOwner(`
      SELECT json_agg(json_build_object('fn', p.proname, 'role', r.rolname) ORDER BY p.proname, r.rolname)
      FROM pg_proc p
      CROSS JOIN (VALUES ('anon'), ('authenticated'), ('mgm_agent')) AS r(rolname)
      WHERE p.pronamespace = 'public'::regnamespace
        AND p.proname IN ('fn_billing_line_item_parts', 'fn_billing_period_pin_sets_parts')
        AND has_function_privilege(r.rolname, p.oid, 'EXECUTE');
    `);
    expect(result.ok, result.output).toBe(true);
    expect(result.stdout).not.toMatch(/fn_billing/);
  });
});
