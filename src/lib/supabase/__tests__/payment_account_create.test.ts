/**
 * payment_account_create.test.ts (migration 20261129140000)
 *
 * fn_payment_save_account creates an optional merchant account once per
 * identical send, against a live local Supabase:
 *   - a create that holds what an existing optional account holds (key,
 *     environment, name, secret, notification URL) returns that account and
 *     inserts nothing, though the secret was encrypted again;
 *   - a create that differs in the secret, the name, the environment or the
 *     notification URL makes a new account, as before;
 *   - two identical creates at the same moment make one account: the second
 *     waits on the first's lock on the organization, then finds its row
 *     (raceAgainstHeldTransaction holds the first open until the second
 *     waits);
 *   - the organization default is created as before, and a second default
 *     is still refused by uq_payment_merchant_default_per_org.
 * The payload is the one createSupabasePaymentsRepository.saveMerchantAccount
 * sends (supabase-repository-merchant-setup.test.ts pins it); if it changes,
 * change it here.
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
  raceAgainstHeldTransaction,
} from "./rls.helpers";

const skip = shouldSkip();
const desc = skip ? describe.skip : describe;

if (skip) {
  console.log("[payment_account_create] SKIP_RLS_TESTS=1 — skipping suite.");
}

const ORG = "ca11c4e0-0000-4000-8000-00000000000a";
const IPN_URL = "https://mgm.test/api/payments/ipn";

let svc: SupabaseClient;

async function encrypt(secret: string): Promise<string> {
  const { data, error } = await svc.rpc("fn_ems_encrypt_secret", { p_plaintext: secret });
  if (error || typeof data !== "string") throw new Error(`[payment_account_create] encrypt failed: ${error?.message}`);
  return data;
}

async function payload(overrides: Record<string, unknown> = {}, secret = "candidate-secret") {
  return {
    org_id: ORG,
    provider: "pesapal",
    display_name: "Optional Pesapal account",
    is_default: false,
    sandbox: true,
    consumer_key: "ck_create_once",
    secret_encrypted: await encrypt(secret),
    base_url: "https://cybqa.pesapal.com/pesapalv3",
    ipn_id: "IPN-1",
    ipn_url: IPN_URL,
    disabled: false,
    last_tested_at: new Date().toISOString(),
    last_test_status: "success",
    last_test_message: "Connected. Pesapal authentication succeeded.",
    ...overrides,
  };
}

async function create(body: Record<string, unknown>) {
  return svc.rpc("fn_payment_save_account", { _payload: body, _account_id: null, _expected_version: null });
}

async function accounts(): Promise<{ id: string; is_default: boolean }[]> {
  const { data, error } = await svc.from("payment_merchant_accounts").select("id, is_default").eq("org_id", ORG);
  if (error) throw new Error(`[payment_account_create] read failed: ${error.message}`);
  return data ?? [];
}

// payment_merchant_versions references organizations without ON DELETE
// CASCADE, so its rows go first.
async function cleanup(): Promise<void> {
  const { error } = await svc.from("payment_merchant_versions").delete().eq("org_id", ORG);
  if (error) throw new Error(`[payment_account_create] cleanup failed: ${error.message}`);
  await cleanupTestData({ orgIds: [ORG], userEmails: [] });
}

async function resetAccounts(): Promise<void> {
  await svc.from("community_payment_overrides").delete().eq("org_id", ORG);
  await svc.from("payment_merchant_versions").delete().eq("org_id", ORG);
  const { error } = await svc.from("payment_merchant_accounts").delete().eq("org_id", ORG);
  if (error) throw new Error(`[payment_account_create] reset failed: ${error.message}`);
}

desc("fn_payment_save_account creates an optional account once per identical send", () => {
  beforeAll(async () => {
    if (skip) return;
    await assertEnvironmentReady();
    svc = await serviceClient();
    await cleanup();
    const { error } = await svc.from("organizations").insert({ id: ORG, name: "Payment Account Create Org" });
    if (error) throw new Error(`[payment_account_create] fixture insert failed: ${error.message}`);
  });

  afterAll(async () => {
    if (skip) return;
    await cleanup();
  });

  it("returns the existing account for a send that holds what it holds, inserting nothing", async () => {
    await resetAccounts();
    const first = await create(await payload());
    expect(first.error).toBeNull();
    const again = await create(await payload());
    expect(again.error).toBeNull();
    expect(again.data).toBe(first.data);
    expect(await accounts()).toHaveLength(1);
  });

  it.each([
    ["another secret", {}, "other-secret"],
    ["another name", { display_name: "Second optional account" }, "candidate-secret"],
    ["another environment", { sandbox: false }, "candidate-secret"],
    ["another notification URL", { ipn_url: "https://elsewhere.test/api/payments/ipn" }, "candidate-secret"],
  ])("makes a new account for a send with %s", async (_label, overrides, secret) => {
    await resetAccounts();
    const first = await create(await payload());
    expect(first.error).toBeNull();
    const other = await create(await payload(overrides, secret));
    expect(other.error).toBeNull();
    expect(other.data).not.toBe(first.data);
    expect(await accounts()).toHaveLength(2);
  });

  it("makes one account for two identical sends at the same moment", async () => {
    await resetAccounts();
    const held = await payload();
    const body = JSON.stringify(held).replace(/'/g, "''");
    const race = await raceAgainstHeldTransaction(
      `  PERFORM fn_payment_save_account('${body}'::jsonb, NULL, NULL);`,
      async () => create(await payload())
    );
    expect(race.holder.ok, race.holder.output).toBe(true);
    expect(race.contender.error).toBeNull();
    const rows = await accounts();
    expect(rows).toHaveLength(1);
    expect(race.contender.data).toBe(rows[0].id);
  });

  it("creates the organization default as before, and refuses a second", async () => {
    await resetAccounts();
    const first = await create(await payload({ is_default: true, display_name: "Default Pesapal account" }));
    expect(first.error).toBeNull();
    const second = await create(await payload({ is_default: true, display_name: "Default Pesapal account" }));
    expect(second.error).not.toBeNull();
    expect(await accounts()).toEqual([{ id: first.data, is_default: true }]);
  });
});
