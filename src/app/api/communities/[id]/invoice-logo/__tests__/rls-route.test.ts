/**
 * POST /api/communities/[id]/invoice-logo against the local database and its
 * API gateway (#310): the route's compare-and-set on invoice_config goes
 * through PostgREST behind Kong, which refuses a URL of about 8 KB (414).
 * The route tests mock the query builder, so only this suite sees the URL.
 *
 * - A community whose invoice settings are at InvoiceConfigSchema's limits
 *   gets its logo set (200), every other setting kept. Comparing the whole
 *   document in one filter, as the route once did, is refused with 414 for
 *   the same settings, which shows the fixture is long enough to matter.
 * - The per-section filters (invoiceConfigGuards) match the stored row, and
 *   miss it once a section changed, an absent section included.
 *
 * Self-fixturing. Requires a running local Supabase (same harness as
 * rls.test.ts). Opt-out: SKIP_RLS_TESTS=1.
 */
import { NextRequest } from "next/server";
import type { SupabaseClient } from "@supabase/supabase-js";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  assertEnvironmentReady,
  cleanupTestData,
  createTestUser,
  serviceClient,
  shouldSkip,
  type TestUser,
} from "@/lib/supabase/__tests__/rls.helpers";
import { invoiceConfigGuards } from "@/lib/billing/invoice-logo-guard";
import { longestInvoiceConfig } from "@/lib/billing/__tests__/invoice-config-fixtures";

let caller: TestUser | null = null;
let svc: SupabaseClient | null = null;
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => {
    if (!caller) throw new Error("[invoice-logo rls-route] no caller");
    return caller.client;
  },
}));
// The suite's own service-role client, minted from the JWT secret, so the
// suite runs in CI, which exports no service-role key.
vi.mock("@/lib/supabase/service", () => ({
  createServiceClient: () => {
    if (!svc) throw new Error("[invoice-logo rls-route] no service client");
    return svc;
  },
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("server-only", () => ({}));

import { POST } from "../route";

const ORG = "e3100000-0000-4000-8000-000000000001";
const COMMUNITY = "e3100000-0000-4000-8001-000000000001";
const EMAIL = "invoice-logo-db-manager@test.local";
const OLD_LOGO = `${COMMUNITY}/${"0".repeat(64)}.png`;

/** A 1×1 PNG. */
const PNG = Uint8Array.from(
  Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64"),
);

async function cleanup() {
  const service = await serviceClient();
  const bucket = service.storage.from("invoice-logos");
  const { data: objects } = await bucket.list(COMMUNITY, { limit: 1000 });
  if (objects?.length) await bucket.remove(objects.map((o) => `${COMMUNITY}/${o.name}`));
  await cleanupTestData({ orgIds: [ORG], userEmails: [EMAIL] });
}

async function storedConfig(): Promise<Record<string, unknown>> {
  const { data, error } = await (await serviceClient()).from("communities").select("invoice_config").eq("id", COMMUNITY).single();
  if (error) throw new Error(`[invoice-logo rls-route] read: ${error.message}`);
  return data.invoice_config as Record<string, unknown>;
}

async function setConfig(config: unknown) {
  const { error } = await (await serviceClient()).from("communities").update({ invoice_config: config }).eq("id", COMMUNITY);
  if (error) throw new Error(`[invoice-logo rls-route] write: ${error.message}`);
}

/** Selects the community under the guards built from `config`: whether they match the stored row. */
async function guardsMatch(config: unknown): Promise<boolean> {
  let query = (await serviceClient()).from("communities").select("id").eq("id", COMMUNITY);
  for (const guard of invoiceConfigGuards(config).guards) {
    query = guard.op === "eq" ? query.eq(guard.column, guard.value) : query.is(guard.column, null);
  }
  const { data, error } = await query;
  if (error) throw new Error(`[invoice-logo rls-route] guards: ${error.message}`);
  return (data ?? []).length === 1;
}

describe.skipIf(shouldSkip())("POST /api/communities/[id]/invoice-logo (database)", () => {
  beforeAll(async () => {
    await assertEnvironmentReady();
    await cleanup();
    svc = await serviceClient();
    for (const [table, row] of [
      ["organizations", { id: ORG, name: "Invoice Logo DB Org" }],
      ["communities", { id: COMMUNITY, org_id: ORG, name: "Invoice Logo DB Community", invoice_prefix: "LOGO" }],
    ] as const) {
      const { error } = await svc.from(table).insert(row);
      if (error) throw new Error(`[invoice-logo rls-route] ${table}: ${error.message}`);
    }
    caller = await createTestUser({ email: EMAIL, role: "org_manager", scopeId: ORG });
  });

  afterAll(async () => {
    if (shouldSkip()) return;
    await cleanup();
  });

  it("sets the logo of a community whose invoice settings are at the schema's limits", async () => {
    const config = longestInvoiceConfig(OLD_LOGO);
    await setConfig(config);

    // The whole document as one filter does not get through the gateway.
    const whole = await (await serviceClient())
      .from("communities")
      .select("id")
      .eq("id", COMMUNITY)
      .eq("invoice_config", JSON.stringify(config));
    expect(whole.status).toBe(414);

    const form = new FormData();
    form.append("file", new File([PNG], "logo.png", { type: "image/png" }));
    const res = await POST(
      new NextRequest(`http://localhost/api/communities/${COMMUNITY}/invoice-logo`, { method: "POST", body: form }),
      { params: Promise.resolve({ id: COMMUNITY }) },
    );
    const body = await res.json();
    expect(res.status, JSON.stringify(body)).toBe(200);
    expect(body.message).toBe("The invoice logo is set.");
    expect(await storedConfig()).toEqual({
      ...config,
      branding: { ...config.branding, logo_storage_path: body.logo_storage_path },
    });
  });

  it("matches the stored settings section by section, and misses them once a section changed", async () => {
    const read = { branding: { primary_color: "#112233", logo_storage_path: OLD_LOGO }, tax: { show_section: false } };
    await setConfig(read);
    expect(await guardsMatch(read)).toBe(true);

    // A settings save changed a section the route read.
    await setConfig({ ...read, tax: { show_section: true, rate_pct: 18 } });
    expect(await guardsMatch(read)).toBe(false);

    // A settings save added a section the route read as absent.
    await setConfig({ ...read, notices: { vat_text: "Saved meanwhile" } });
    expect(await guardsMatch(read)).toBe(false);
  });
});
