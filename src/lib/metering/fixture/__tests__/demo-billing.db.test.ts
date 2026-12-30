/**
 * The synthetic billing demonstration end to end against a live database
 * (ADR-005, docs/setup.md § "Synthetic billing demonstration"): rows shaped
 * as supabase/scripts/load-synthetic-demo.sql writes them, a flat tariff and
 * a September 2026 period, then POST generate-from-meters as the
 * organization's manager. With MGM_METERING_FIXTURES on, the runtime's own
 * fixture plugin registers the `synthetic` provider, its selector picks it
 * for this microgrid's SYNTHETIC-EDGE- edge, and its generated readings
 * become bills: 001 to 006 at the usage docs/setup.md states, with no meter
 * start or end reading, and no bill for 007 and 008, never zero.
 *
 * Each of those bills is marked synthetic (billing_line_items.synthetic,
 * 20261230120000, #506), the marker cannot be cleared, and the database
 * refuses a payment attempt for one through a real provider's merchant
 * account; a bill on no synthetic meter is not marked and still takes one.
 * The marker is the same for a bill the manager writes directly, and the
 * migration's backfill marks the bills stored before it.
 *
 * Self-fixturing. Requires a running local Supabase (same harness as
 * rls.test.ts).
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { NextRequest } from "next/server";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  assertEnvironmentReady,
  cleanupTestData,
  createTestUser,
  runAsDatabaseOwner,
  serviceClient,
  shouldSkip,
  type TestUser,
} from "@/lib/supabase/__tests__/rls.helpers";

let caller: TestUser | null = null;
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => {
    if (!caller) throw new Error("[demo-billing.db] no caller");
    return caller.client;
  },
}));

import { DEMO_EDGE_ID, DEMO_METERS, DEMO_PERIOD } from "../demo-dataset";
import { DEMO_READINGS_SEED, periodUsage } from "../demo-readings";
import { getMgmRuntime } from "@/lib/runtime/root";
import { POST } from "@/app/api/billing-periods/[periodId]/generate-from-meters/route";

const ORG = "de3b0000-0000-4000-8000-000000000001";
const COMMUNITY = "de3b0000-0000-4000-8001-000000000001";
const MICROGRID = "de3b0000-0000-4000-8002-000000000001";
const EDGE = "de3b0000-0000-4000-8009-000000000001";
const SCHEDULE = "de3b0000-0000-4000-8006-000000000001";
const PERIOD = "de3b0000-0000-4000-8003-000000000001";
const tenant = (n: number) => `de3b0000-0000-4000-8004-${String(n).padStart(12, "0")}`;
const device = (n: number) => `de3b0000-0000-4000-8007-${String(n).padStart(12, "0")}`;
const MERCHANT = "de3b0000-0000-4000-8008-000000000001";
const REAL_BILL = "de3b0000-0000-4000-8005-000000000001";
const EMAIL = "demo-billing-db-manager@test.local";
/** The migration whose backfill a test below replays. */
const MARK_MIGRATION = "20261230120000_synthetic_bills.sql";
/** UGX per kWh, one tier, no fixed charge or tax. */
const RATE = 1000;

let manager: TestUser;

const generate = () =>
  POST(
    new NextRequest(`http://localhost/api/billing-periods/${PERIOD}/generate-from-meters`, {
      method: "POST",
      headers: { "content-type": "application/json", "accept-language": "en-GB" },
      body: "{}",
    }),
    { params: Promise.resolve({ periodId: PERIOD }) },
  );

async function cleanup() {
  const svc = await serviceClient();
  await svc.from("mgm_plugins").delete().eq("org_id", ORG);
  await svc.from("payment_merchant_versions").delete().eq("org_id", ORG);
  await cleanupTestData({ orgIds: [ORG], userEmails: [EMAIL] });
}

beforeAll(async () => {
  if (shouldSkip()) return;
  await assertEnvironmentReady();
  await cleanup();
  // Read once, when the runtime loads its platform plugins below.
  vi.stubEnv("MGM_METERING_FIXTURES", "on");
  const svc = await serviceClient();
  const meters = DEMO_METERS.map((meter, i) => ({ ...meter, n: i + 1 }));
  const rows: [string, Record<string, unknown> | Record<string, unknown>[]][] = [
    ["organizations", { id: ORG, name: "Demo Billing DB Org" }],
    ["communities", { id: COMMUNITY, org_id: ORG, name: "Synthetic Demo Community" }],
    ["community_payment_overrides", { org_id: ORG, community_id: COMMUNITY, merchant_account_id: null }],
    ["microgrids", { id: MICROGRID, community_id: COMMUNITY, name: "Synthetic Demo Microgrid", currency: "UGX", timezone: DEMO_PERIOD.timezone }],
    ["edges", { id: EDGE, microgrid_id: MICROGRID, name: "Synthetic demo edge", openems_edge_id: DEMO_EDGE_ID, role: "metering" }],
    [
      "devices",
      meters.map((m) => ({ id: device(m.n), edge_id: EDGE, name: `Synthetic meter ${m.n}`, device_type: "consumption_meter", openems_component_id: m.componentId })),
    ],
    [
      "tenants",
      meters.map((m) => ({ id: tenant(m.n), microgrid_id: MICROGRID, display_name: m.tenantName, unit_label: m.unitLabel, primary_phone: "+000000000000" })),
    ],
    [
      "tenant_devices",
      meters.map((m) => ({ tenant_id: tenant(m.n), device_id: device(m.n), role: "primary_consumption_meter", effective_from: "2026-01-01" })),
    ],
    [
      "rate_schedules",
      {
        id: SCHEDULE,
        microgrid_id: MICROGRID,
        tiers: [{ label: "Flat", min_kwh: 1, max_kwh: null, rate_per_kwh: RATE }],
        service_charge: 0,
        tax_rate: 0,
      },
    ],
    [
      "billing_periods",
      {
        id: PERIOD,
        microgrid_id: MICROGRID,
        start_date: DEMO_PERIOD.startDate,
        end_date: DEMO_PERIOD.endDate,
        timezone: DEMO_PERIOD.timezone,
        status: "draft",
        closed_at: null,
        rate_schedule_id: SCHEDULE,
      },
    ],
  ];
  for (const [table, value] of rows) {
    const { error } = await svc.from(table).insert(value);
    if (error) throw new Error(`[demo-billing.db] ${table}: ${error.message}`);
  }
  const { error } = await svc
    .from("mgm_plugins")
    .upsert({ org_id: ORG, plugin_name: "billing", version: "0.1.0", enabled: true }, { onConflict: "org_id,plugin_name" });
  if (error) throw new Error(`[demo-billing.db] mgm_plugins: ${error.message}`);
  manager = await createTestUser({ email: EMAIL, role: "org_manager", scopeId: ORG });
  const runtime = await getMgmRuntime();
  if (!runtime.meteringProviders.names().includes("synthetic")) {
    throw new Error("[demo-billing.db] the fixture plugin did not register the synthetic provider");
  }
}, 120_000);

afterAll(async () => {
  if (shouldSkip()) return;
  caller = null;
  vi.unstubAllEnvs();
  await cleanup();
}, 120_000);

describe.skipIf(shouldSkip())("the synthetic billing demonstration (live database)", () => {
  it("bills meters 001 to 006 at the generated usage and gives 007 and 008 no bill, never zero", async () => {
    caller = manager;
    const res = await generate();
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toMatchObject({ generated: 6, notBilled: { noReading: 2 } });

    const svc = await serviceClient();
    const { data, error } = await svc
      .from("billing_line_items")
      .select("tenant_id, start_kwh, end_kwh, usage_kwh, total_amount, reading_source, synthetic")
      .eq("billing_period_id", PERIOD);
    if (error) throw new Error(`[demo-billing.db] billing_line_items: ${error.message}`);
    const bills = new Map((data ?? []).map((b) => [b.tenant_id as string, b]));
    expect(bills.size).toBe(6);

    DEMO_METERS.forEach((meter, i) => {
      const bill = bills.get(tenant(i + 1));
      const usage = periodUsage(DEMO_READINGS_SEED, meter, DEMO_PERIOD.startDate, DEMO_PERIOD.endDate).usageKwh;
      if (usage === null) {
        expect(bill, meter.componentId).toBeUndefined();
        return;
      }
      expect(bill, meter.componentId).toMatchObject({ start_kwh: null, end_kwh: null, reading_source: "edge", synthetic: true });
      expect(Number(bill!.usage_kwh)).toBeCloseTo(usage, 3);
      expect(Number(bill!.total_amount)).toBeCloseTo(usage * RATE, 2);
    });
  });

  describe("bills built from synthetic readings (#506)", () => {
    const attemptFor = (id: string, lineItem: string, amount: number) => ({
      id,
      org_id: ORG,
      line_item_id: lineItem,
      community_id: COMMUNITY,
      merchant_account_id: MERCHANT,
      merchant_account_version: 1,
      amount,
      currency: "UGX",
      bill_revision_total: amount,
      merchant_reference: `MGM-${id}`,
    });

    it("keeps the marker whatever a writer sends, and refuses a real provider's attempt", async () => {
      const svc = await serviceClient();
      const account = await svc.from("payment_merchant_accounts").insert({
        id: MERCHANT,
        org_id: ORG,
        provider: "pesapal",
        is_default: true,
        sandbox: true,
        last_test_status: "success",
        ipn_id: "ipn-test",
      });
      if (account.error) throw new Error(`[demo-billing.db] payment_merchant_accounts: ${account.error.message}`);

      const { data: bill, error } = await svc
        .from("billing_line_items")
        .select("id, total_amount, synthetic")
        .eq("billing_period_id", PERIOD)
        .eq("tenant_id", tenant(1))
        .single();
      if (error) throw new Error(`[demo-billing.db] billing_line_items: ${error.message}`);
      expect(bill.synthetic).toBe(true);

      // Not even the service role clears it.
      const cleared = await svc.from("billing_line_items").update({ synthetic: false }).eq("id", bill.id);
      expect(cleared.error).toBeNull();
      const { data: after } = await svc.from("billing_line_items").select("synthetic").eq("id", bill.id).single();
      expect(after?.synthetic).toBe(true);

      const refused = await svc
        .from("payment_attempts")
        .insert(attemptFor("de3b0000-0000-4000-800a-000000000001", bill.id, Number(bill.total_amount)));
      expect(refused.error?.message).toContain("synthetic_bill");
      const { count } = await svc
        .from("payment_attempts")
        .select("id", { count: "exact", head: true })
        .eq("line_item_id", bill.id);
      expect(count).toBe(0);
    });

    it("marks a bill the manager writes directly, which they cannot unmark", async () => {
      // As `authenticated`, under row-level security, not the service role.
      // Meter 007 has no bill from readings; this one is typed in for it.
      const inserted = await manager.client
        .from("billing_line_items")
        .insert({
          billing_period_id: PERIOD,
          tenant_id: tenant(7),
          device_id: device(7),
          start_kwh: 0,
          end_kwh: 10,
          usage_kwh: 10,
          total_amount: 10 * RATE,
          reading_source: "manual",
          synthetic: false,
        })
        .select("id, synthetic")
        .single();
      expect(inserted.error).toBeNull();
      expect(inserted.data?.synthetic).toBe(true);

      // Neither clearing the marker nor taking the meter off the bill does.
      for (const change of [{ synthetic: false }, { device_id: null }]) {
        const updated = await manager.client
          .from("billing_line_items")
          .update(change)
          .eq("id", inserted.data!.id)
          .select("synthetic");
        expect(updated.error).toBeNull();
        expect(updated.data).toEqual([{ synthetic: true }]);
      }
    });

    it("the backfill marks stored bills on synthetic meters and no other bill", () => {
      // The migration's own statement, replayed over this period's bills
      // with their marker taken off, as bills stored before it had none, in
      // a transaction the exception carrying the result rolls back.
      const sql = readFileSync(join(process.cwd(), "supabase", "migrations", MARK_MIGRATION), "utf8");
      const backfill = sql.match(/^UPDATE billing_line_items b\nSET synthetic = true[\s\S]*?;/gm) ?? [];
      expect(backfill, "the migration's backfill statement").toHaveLength(1);
      const marked = `SELECT coalesce(string_agg(right(tenant_id::text, 1), ',' ORDER BY tenant_id), 'none')
        FROM public.billing_line_items WHERE billing_period_id = '${PERIOD}' AND tenant_id IN ('${[1, 2, 3, 4, 5, 6, 8].map(tenant).join("', '")}') AND synthetic`;
      const result = runAsDatabaseOwner(
        [
          "DO $backfill$",
          "DECLARE v_before text; v_after text;",
          "BEGIN",
          // A bill with no meter, unless the test below has written it.
          "  INSERT INTO public.billing_line_items (billing_period_id, tenant_id, start_kwh, end_kwh, usage_kwh, total_amount, reading_source)",
          `    VALUES ('${PERIOD}', '${tenant(8)}', 0, 10, 10, ${10 * RATE}, 'manual') ON CONFLICT (billing_period_id, tenant_id) DO NOTHING;`,
          "  ALTER TABLE public.billing_line_items DISABLE TRIGGER trg_billing_line_item_mark_synthetic;",
          `  UPDATE public.billing_line_items SET synthetic = false WHERE billing_period_id = '${PERIOD}';`,
          "  ALTER TABLE public.billing_line_items ENABLE TRIGGER trg_billing_line_item_mark_synthetic;",
          `  v_before := (${marked});`,
          `  ${backfill[0]}`,
          `  v_after := (${marked});`,
          "  RAISE EXCEPTION 'backfill-result:%:%:end', v_before, v_after;",
          "END",
          "$backfill$",
        ].join("\n"),
      );
      expect(result.ok).toBe(false);
      const match = /backfill-result:([^:]*):([^:]*):end/.exec(result.output);
      expect(match, result.output).not.toBeNull();
      expect(match!.slice(1)).toEqual(["none", "1,2,3,4,5,6"]);
    });

    it("does not mark a bill on no synthetic meter, which a real provider can still collect for", async () => {
      const svc = await serviceClient();
      // Meter 008's tenant has no bill from readings; this one is typed in
      // with no meter, so nothing makes it synthetic. A writer cannot set
      // the marker either.
      const inserted = await svc.from("billing_line_items").insert({
        id: REAL_BILL,
        billing_period_id: PERIOD,
        tenant_id: tenant(8),
        start_kwh: 0,
        end_kwh: 10,
        usage_kwh: 10,
        total_amount: 10 * RATE,
        reading_source: "manual",
        synthetic: true,
      });
      if (inserted.error) throw new Error(`[demo-billing.db] billing_line_items: ${inserted.error.message}`);
      const { data: bill } = await svc.from("billing_line_items").select("synthetic").eq("id", REAL_BILL).single();
      expect(bill?.synthetic).toBe(false);

      const accepted = await svc
        .from("payment_attempts")
        .insert(attemptFor("de3b0000-0000-4000-800a-000000000002", REAL_BILL, 10 * RATE));
      expect(accepted.error).toBeNull();
    });
  });
});
