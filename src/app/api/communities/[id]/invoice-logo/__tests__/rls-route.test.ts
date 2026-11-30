/**
 * POST /api/communities/[id]/invoice-logo against the local database (#310):
 * the route stores the image and sets it as the logo through
 * fn_set_invoice_logo with the caller's own client.
 *
 * - A community whose invoice settings are at InvoiceConfigSchema's limits
 *   gets its logo set (200), every other setting kept.
 * - A second send of the same image answers that it is already the logo.
 * - A caller who cannot reach the community is refused by the route's own
 *   lookup (404) before anything is stored, and by fn_set_invoice_logo
 *   itself (42501) when that caller calls it directly through the database
 *   API with a path in the community's own folder.
 *
 * The function's own cases are in set_invoice_logo.test.ts.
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
const OUTSIDER_EMAIL = "invoice-logo-db-outsider@test.local";
const OTHER_ORG = "e3100000-0000-4000-8000-000000000002";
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
  await cleanupTestData({ orgIds: [ORG, OTHER_ORG], userEmails: [EMAIL, OUTSIDER_EMAIL] });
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

function send() {
  const form = new FormData();
  form.append("file", new File([PNG], "logo.png", { type: "image/png" }));
  return POST(
    new NextRequest(`http://localhost/api/communities/${COMMUNITY}/invoice-logo`, { method: "POST", body: form }),
    { params: Promise.resolve({ id: COMMUNITY }) },
  );
}

let manager: TestUser;
let outsider: TestUser;

describe.skipIf(shouldSkip())("POST /api/communities/[id]/invoice-logo (database)", () => {
  beforeAll(async () => {
    await assertEnvironmentReady();
    await cleanup();
    svc = await serviceClient();
    for (const [table, row] of [
      ["organizations", { id: ORG, name: "Invoice Logo DB Org" }],
      ["organizations", { id: OTHER_ORG, name: "Invoice Logo DB Other Org" }],
      ["communities", { id: COMMUNITY, org_id: ORG, name: "Invoice Logo DB Community", invoice_prefix: "LOGO" }],
    ] as const) {
      const { error } = await svc.from(table).insert(row);
      if (error) throw new Error(`[invoice-logo rls-route] ${table}: ${error.message}`);
    }
    manager = await createTestUser({ email: EMAIL, role: "org_manager", scopeId: ORG });
    outsider = await createTestUser({ email: OUTSIDER_EMAIL, role: "org_manager", scopeId: OTHER_ORG });
  });

  afterAll(async () => {
    if (shouldSkip()) return;
    await cleanup();
  });

  it("sets the logo of a community whose invoice settings are at the schema's limits", async () => {
    caller = manager;
    const config = longestInvoiceConfig(OLD_LOGO);
    await setConfig(config);

    const res = await send();
    const body = await res.json();
    expect(res.status, JSON.stringify(body)).toBe(200);
    expect(body.message).toBe("The invoice logo is set.");
    expect(await storedConfig()).toEqual({
      ...config,
      branding: { ...config.branding, logo_storage_path: body.logo_storage_path },
    });

    const again = await send();
    const second = await again.json();
    expect(again.status, JSON.stringify(second)).toBe(200);
    expect(second.message).toBe("This image is already the invoice logo.");
    expect(second.logo_storage_path).toBe(body.logo_storage_path);
  });

  it("refuses a caller who cannot reach the community at the route's lookup, before storing anything", async () => {
    await setConfig({ branding: { logo_storage_path: OLD_LOGO } });
    const { data: before } = await (await serviceClient()).storage.from("invoice-logos").list(COMMUNITY, { limit: 1000 });
    caller = outsider;
    const res = await send();
    expect(res.status).toBe(404);
    expect(await storedConfig()).toEqual({ branding: { logo_storage_path: OLD_LOGO } });
    const { data: after } = await (await serviceClient()).storage.from("invoice-logos").list(COMMUNITY, { limit: 1000 });
    expect(after?.length ?? 0).toBe(before?.length ?? 0);
  });

  it("refuses, in the function itself, a manager of another organization calling it directly", async () => {
    await setConfig({ branding: { logo_storage_path: OLD_LOGO } });
    const { data, error } = await outsider.client.rpc("fn_set_invoice_logo", {
      _community_id: COMMUNITY,
      _path: `${COMMUNITY}/${"a".repeat(64)}.png`,
    });
    expect(data).toBeNull();
    expect(error?.code, JSON.stringify(error)).toBe("42501");
    expect(await storedConfig()).toEqual({ branding: { logo_storage_path: OLD_LOGO } });
  });
});
