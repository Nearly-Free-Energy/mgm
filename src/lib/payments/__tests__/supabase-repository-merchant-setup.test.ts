/**
 * saveMerchantAccount through the Supabase repository, with the database
 * clients mocked: what reaches fn_payment_save_account (the account and the
 * version it names, whether it is the default, the encrypted secret, the
 * provider's base URL and notification registration), what is encrypted
 * and on which client, and where a kept secret comes from. These are the
 * assertions the payment-accounts route's test made on its own payload
 * before the capability did the work; capability-configuration.test.ts
 * covers the capability's rules with in-memory fakes, so a wrong mapping in
 * createSupabasePaymentsRepository.saveMerchantAccount fails here.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { PaymentsCapability } from "../capability";
import { createSupabasePaymentsRepository } from "../infrastructure/supabase-repository";
import type { ProviderFactory } from "../repository";
import { ORG, scope } from "./fixtures";

const mocks = vi.hoisted(() => ({ serviceRpc: vi.fn() }));
vi.mock("@/lib/supabase/service", () => ({ createServiceClient: () => ({ rpc: mocks.serviceRpc }) }));

const ACCOUNT = "22222222-2222-4222-8222-222222222222";
const APP = "https://mgm.test";

/** The organization default as stored: another key, so a send changes it. */
const DEFAULT_ROW = {
  id: ACCOUNT,
  version: 2,
  is_default: true,
  display_name: "Default Pesapal account",
  sandbox: true,
  consumer_key: "old-key",
  ipn_id: "IPN-OLD",
  ipn_url: `${APP}/api/payments/ipn`,
  disabled: false,
  last_test_status: "success",
};

/**
 * The caller's own client: payment_merchant_accounts answers `row` for a
 * single read (the setup read, and the id read before a secret is
 * decrypted) and `overrides` for the list; rpc is fn_ems_encrypt_secret.
 */
function callerClient(row: Record<string, unknown> | null, overrides: Record<string, unknown>[] = []) {
  const rpc = vi.fn<(name: string, args: unknown) => Promise<{ data: string; error: { message: string } | null }>>(async () => ({ data: "encrypted-test-secret", error: null }));
  const client = {
    from: (table: string) => {
      expect(table).toBe("payment_merchant_accounts");
      let columns = "";
      const builder = {
        select: (c: string) => {
          columns = c;
          return builder;
        },
        eq: () => builder,
        maybeSingle: async () => ({ data: row && columns === "id" ? { id: row.id } : row, error: null }),
        order: async () => ({ data: overrides, error: null }),
      };
      return builder;
    },
    rpc,
  };
  return { client: client as unknown as SupabaseClient, rpc };
}

function writerClient() {
  const rpc = vi.fn<(name: string, args: unknown) => Promise<{ data: string | null; error: { message: string } | null }>>(async () => ({ data: ACCOUNT, error: null }));
  return { client: { rpc } as unknown as SupabaseClient, rpc };
}

function provider(): ProviderFactory & { testConfiguration: ReturnType<typeof vi.fn> } {
  return {
    testConfiguration: vi.fn(async () => ({
      ok: true as const,
      baseUrl: "https://provider.test",
      ipnId: "IPN-NEW",
      ipnUrl: `${APP}/api/payments/ipn`,
    })),
    forAccount: vi.fn(),
  } as never;
}

function build(row: Record<string, unknown> | null, overrides: Record<string, unknown>[] = []) {
  const caller = callerClient(row, overrides);
  const writer = writerClient();
  const providers = provider();
  const repo = createSupabasePaymentsRepository(caller.client, writer.client);
  const cap = new PaymentsCapability(repo, scope(), providers, () => true, (path) => `${APP}${path}`);
  return { cap, caller, writer, providers };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.serviceRpc.mockResolvedValue({ data: "stored-secret", error: null });
});

describe("saveMerchantAccount through the Supabase repository", () => {
  it("saves a tested candidate on the default, naming the version it read, with the encrypted secret and the provider's addresses", async () => {
    const { cap, caller, writer } = build(DEFAULT_ROW);
    const result = await cap.saveMerchantAccount({ consumerKey: "replacement", consumerSecret: "candidate-secret", sandbox: true });
    expect(result).toMatchObject({ ok: true, data: { accountId: ACCOUNT, changed: true } });
    expect(caller.rpc).toHaveBeenCalledWith("fn_ems_encrypt_secret", { p_plaintext: "candidate-secret" });
    expect(writer.rpc).toHaveBeenCalledTimes(1);
    expect(writer.rpc).toHaveBeenCalledWith("fn_payment_save_account", {
      _account_id: ACCOUNT,
      _expected_version: 2,
      _payload: {
        org_id: ORG,
        provider: "pesapal",
        display_name: "Default Pesapal account",
        is_default: true,
        sandbox: true,
        consumer_key: "replacement",
        secret_encrypted: "encrypted-test-secret",
        base_url: "https://provider.test",
        ipn_id: "IPN-NEW",
        ipn_url: `${APP}/api/payments/ipn`,
        disabled: false,
        last_tested_at: expect.any(String),
        last_test_status: "success",
        last_test_message: "Connected. Pesapal authentication succeeded.",
      },
    });
    // The plaintext goes only to the encryption call, never to the save.
    expect(JSON.stringify(writer.rpc.mock.calls)).not.toContain("candidate-secret");
    expect(mocks.serviceRpc).not.toHaveBeenCalled();
  });

  it("creates a new account beside the default, never the default itself, naming no account or version", async () => {
    const { cap, writer } = build(null, []);
    const result = await cap.saveMerchantAccount({ consumerKey: "override", consumerSecret: "candidate", sandbox: true, createOverride: true });
    expect(result).toMatchObject({ ok: true, data: { changed: true } });
    expect(writer.rpc).toHaveBeenCalledWith(
      "fn_payment_save_account",
      expect.objectContaining({
        _account_id: null,
        _expected_version: null,
        _payload: expect.objectContaining({ is_default: false, display_name: "Optional Pesapal account", consumer_key: "override", secret_encrypted: "encrypted-test-secret" }),
      })
    );
  });

  it("keeps the saved secret for a blank one: decrypted on the service role after the caller's read, tested, and encrypted again", async () => {
    const { cap, caller, writer, providers } = build({ ...DEFAULT_ROW, sandbox: false });
    const result = await cap.saveMerchantAccount({ consumerKey: "key", sandbox: false });
    expect(result).toMatchObject({ ok: true, data: { changed: true } });
    expect(mocks.serviceRpc).toHaveBeenCalledWith("fn_get_payment_merchant_secret", { _account_id: ACCOUNT });
    expect(providers.testConfiguration).toHaveBeenCalledWith({ provider: "pesapal", consumerKey: "key", consumerSecret: "stored-secret", sandbox: false });
    expect(caller.rpc).toHaveBeenCalledWith("fn_ems_encrypt_secret", { p_plaintext: "stored-secret" });
    expect(writer.rpc).toHaveBeenCalledWith(
      "fn_payment_save_account",
      expect.objectContaining({ _account_id: ACCOUNT, _expected_version: 2, _payload: expect.objectContaining({ base_url: "https://provider.test", sandbox: false }) })
    );
  });

  it.each(["auth_failed", "register_ipn_failed"])("keeps the active configuration after %s: nothing encrypted or saved", async (reason) => {
    const { cap, caller, writer, providers } = build(DEFAULT_ROW);
    providers.testConfiguration.mockResolvedValue({ ok: false, reason, message: "Test failed" });
    expect(await cap.saveMerchantAccount({ consumerKey: "replacement", consumerSecret: "candidate", sandbox: true })).toMatchObject({ ok: false, status: 503, code: reason });
    expect(caller.rpc).not.toHaveBeenCalled();
    expect(writer.rpc).not.toHaveBeenCalled();
  });

  it("answers 409 when the save is refused (the account changed meanwhile)", async () => {
    const { cap, writer } = build(DEFAULT_ROW);
    writer.rpc.mockResolvedValue({ data: null, error: { message: "changed" } });
    expect(await cap.saveMerchantAccount({ consumerKey: "replacement", consumerSecret: "candidate", sandbox: true })).toMatchObject({
      ok: false,
      status: 409,
      code: "payments_account_conflict",
    });
  });

  it("answers 500 and saves nothing when the secret cannot be encrypted", async () => {
    const { cap, caller, writer } = build(DEFAULT_ROW);
    caller.rpc.mockResolvedValue({ data: null as unknown as string, error: { message: "no key" } });
    expect(await cap.saveMerchantAccount({ consumerKey: "replacement", consumerSecret: "candidate", sandbox: true })).toMatchObject({
      ok: false,
      status: 500,
      code: "payments_encrypt_failed",
    });
    expect(writer.rpc).not.toHaveBeenCalled();
  });
});
