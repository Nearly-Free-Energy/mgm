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
 * Self-fixturing. Requires a running local Supabase (same harness as
 * rls.test.ts).
 */
import { NextRequest } from "next/server";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  assertEnvironmentReady,
  cleanupTestData,
  createTestUser,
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
const EMAIL = "demo-billing-db-manager@test.local";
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
      .select("tenant_id, start_kwh, end_kwh, usage_kwh, total_amount, reading_source")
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
      expect(bill, meter.componentId).toMatchObject({ start_kwh: null, end_kwh: null, reading_source: "edge" });
      expect(Number(bill!.usage_kwh)).toBeCloseTo(usage, 3);
      expect(Number(bill!.total_amount)).toBeCloseTo(usage * RATE, 2);
    });
  });
});
