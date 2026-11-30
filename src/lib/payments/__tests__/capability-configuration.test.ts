/**
 * Payment configuration through the capability, with in-memory fakes (no
 * DB, no provider): saveMerchantAccount (POST
 * /api/organizations/[id]/payment-accounts) and setCommunityOverride (PUT
 * and DELETE /api/communities/[id]/payment/override). Each refusal, the
 * rules the payment-accounts route kept before the capability did its work
 * (a kept secret, the first configuration's secret, a failed test keeping
 * the active configuration, the version the save names), and the sends that
 * change nothing and so write nothing.
 *
 * Both run while Payments is off; capability-gating.test.ts covers that.
 */
import { describe, expect, it, vi } from "vitest";
import { MERCHANT_SETUP_COPY, OVERRIDE_COPY, PaymentsCapability } from "../capability";
import type { MerchantAccountSetup, PaymentsRepository, PaymentsScope } from "../repository";
import { COMMUNITY, IPN_URL, ORG, baseRepo, scope, verifiedProvider } from "./fixtures";

const ACCOUNT = "66666666-6666-4666-8666-666666666666";
const OTHER_ORG = "77777777-7777-4777-8777-777777777777";

/** The default account as a send of key "key", sandbox, no name would leave it. */
const SAVED: MerchantAccountSetup = {
  id: ACCOUNT,
  version: 3,
  is_default: true,
  display_name: "Default Pesapal account",
  sandbox: true,
  consumer_key: "key",
  ipn_id: "ipn-1",
  ipn_url: IPN_URL,
  disabled: false,
  last_test_status: "success",
};

function setup(overrides: Partial<PaymentsRepository> = {}, who: Partial<PaymentsScope> = {}, appUrl: (p: string) => string = (p) => p) {
  const saveMerchantAccount = vi.fn<PaymentsRepository["saveMerchantAccount"]>(async () => ({ id: ACCOUNT, error: null }));
  const saveCommunityOverride = vi.fn<PaymentsRepository["saveCommunityOverride"]>(async () => null);
  const clearCommunityOverride = vi.fn<PaymentsRepository["clearCommunityOverride"]>(async () => null);
  const repo = baseRepo({ saveMerchantAccount, saveCommunityOverride, clearCommunityOverride, ...overrides });
  const provider = verifiedProvider();
  const cap = new PaymentsCapability(repo, { ...scope(), ...who }, provider.factory, () => true, appUrl);
  return { cap, provider, saveMerchantAccount, saveCommunityOverride, clearCommunityOverride };
}

/** A repository holding SAVED (with `account` changes) and its secret "stored-secret". */
const holding = (account: Partial<MerchantAccountSetup> = {}): Partial<PaymentsRepository> => ({
  findSetupAccount: async () => ({ account: { ...SAVED, ...account }, error: null }),
  readSetupSecret: async () => "stored-secret",
});

describe("saveMerchantAccount refuses", () => {
  it("a composition with no signed-in person: 401, before any read", async () => {
    const findSetupAccount = vi.fn();
    const { cap, provider } = setup({ findSetupAccount }, { userId: null });
    expect(await cap.saveMerchantAccount({ consumerKey: "key", consumerSecret: "s", sandbox: true })).toMatchObject({
      ok: false,
      status: 401,
      code: "payments_unauthenticated",
    });
    expect(findSetupAccount).not.toHaveBeenCalled();
    expect(provider.testConfiguration).not.toHaveBeenCalled();
  });

  it.each([
    ["no environment", { consumerKey: "key", consumerSecret: "s" }, MERCHANT_SETUP_COPY.sandboxRequired],
    ["a blank key", { consumerKey: "  ", consumerSecret: "s", sandbox: true }, MERCHANT_SETUP_COPY.keyRequired],
    ["an account id that is not one", { consumerKey: "key", sandbox: true, accountId: "nope" }, MERCHANT_SETUP_COPY.invalidAccount],
  ])("%s: 400, asking no provider", async (_label, input, message) => {
    const { cap, provider, saveMerchantAccount } = setup();
    const result = await cap.saveMerchantAccount(input as never);
    expect(result).toMatchObject({ ok: false, status: 400, message });
    expect(provider.testConfiguration).not.toHaveBeenCalled();
    expect(saveMerchantAccount).not.toHaveBeenCalled();
  });

  it.each([
    ["the account named is not the organization's", { findSetupAccount: async () => ({ account: null, error: null }) }],
    ["the account cannot be read", { findSetupAccount: async () => ({ account: null, error: { message: "boom" } }) }],
  ])("when %s: 404", async (_label, repo) => {
    const { cap, provider } = setup(repo);
    const result = await cap.saveMerchantAccount({ consumerKey: "key", consumerSecret: "s", sandbox: true, accountId: ACCOUNT });
    expect(result).toMatchObject({ ok: false, status: 404, message: MERCHANT_SETUP_COPY.unavailable });
    expect(provider.testConfiguration).not.toHaveBeenCalled();
  });

  it("a blank secret when the saved one cannot be read: 500, asking no provider", async () => {
    const { cap, provider } = setup({ ...holding({ consumer_key: "old" }), readSetupSecret: async () => null });
    expect(await cap.saveMerchantAccount({ consumerKey: "key", sandbox: true })).toMatchObject({
      ok: false,
      status: 500,
      message: MERCHANT_SETUP_COPY.secretUnreadable,
    });
    expect(provider.testConfiguration).not.toHaveBeenCalled();
  });

  it("a new account when the accounts with its key cannot be read: 503, asking no provider and making no account", async () => {
    const { cap, provider, saveMerchantAccount } = setup({
      findOverrideAccounts: async () => ({ accounts: [], error: { message: "boom" } }),
    });
    expect(await cap.saveMerchantAccount({ consumerKey: "key", consumerSecret: "s", sandbox: true, createOverride: true })).toMatchObject({
      ok: false,
      status: 503,
      code: "payments_unavailable",
      message: MERCHANT_SETUP_COPY.lookupFailed,
    });
    expect(provider.testConfiguration).not.toHaveBeenCalled();
    expect(saveMerchantAccount).not.toHaveBeenCalled();
  });

  it("the first configuration without a secret: 400", async () => {
    const { cap, provider } = setup();
    expect(await cap.saveMerchantAccount({ consumerKey: "key", sandbox: true })).toMatchObject({
      ok: false,
      status: 400,
      message: MERCHANT_SETUP_COPY.secretRequired,
    });
    expect(provider.testConfiguration).not.toHaveBeenCalled();
  });

  it.each(["auth_failed", "register_ipn_failed", "callback_url_unknown"])(
    "credentials Pesapal refuses (%s): 503, saving nothing, so the active configuration stays",
    async (reason) => {
      const { cap, provider, saveMerchantAccount } = setup(holding({ consumer_key: "old" }));
      provider.testConfiguration.mockResolvedValueOnce({ ok: false, reason, message: "Test failed" });
      expect(await cap.saveMerchantAccount({ consumerKey: "replacement", consumerSecret: "candidate", sandbox: true })).toEqual({
        ok: false,
        status: 503,
        code: reason,
        message: "Test failed",
      });
      expect(saveMerchantAccount).not.toHaveBeenCalled();
    }
  );

  it("a secret that cannot be encrypted: 500, with fixed copy", async () => {
    const { cap } = setup({ saveMerchantAccount: async () => ({ id: null, error: { code: "encrypt_failed", message: "pgsodium said no" } }) });
    const result = await cap.saveMerchantAccount({ consumerKey: "key", consumerSecret: "s", sandbox: true });
    expect(result).toMatchObject({ ok: false, status: 500, message: MERCHANT_SETUP_COPY.encryptFailed });
    expect(JSON.stringify(result)).not.toContain("pgsodium");
  });

  it("an account changed since it was read: 409", async () => {
    const { cap } = setup({ ...holding({ consumer_key: "old" }), saveMerchantAccount: async () => ({ id: null, error: { message: "merchant configuration changed" } }) });
    expect(await cap.saveMerchantAccount({ consumerKey: "key", consumerSecret: "s", sandbox: true })).toMatchObject({
      ok: false,
      status: 409,
      message: MERCHANT_SETUP_COPY.conflict,
    });
  });
});

describe("saveMerchantAccount saves", () => {
  it("a tested candidate, naming the version it read, with the address and notification the provider picked", async () => {
    const { cap, provider, saveMerchantAccount } = setup(holding({ consumer_key: "old" }));
    const result = await cap.saveMerchantAccount({ consumerKey: " replacement ", consumerSecret: "candidate", sandbox: false });
    expect(result).toEqual({ ok: true, data: { accountId: ACCOUNT, changed: true, message: MERCHANT_SETUP_COPY.connected } });
    expect(provider.testConfiguration).toHaveBeenCalledWith({ provider: "pesapal", consumerKey: "replacement", consumerSecret: "candidate", sandbox: false });
    expect(saveMerchantAccount).toHaveBeenCalledWith({
      accountId: ACCOUNT,
      expectedVersion: 3,
      orgId: ORG,
      displayName: "Default Pesapal account",
      isDefault: true,
      sandbox: false,
      consumerKey: "replacement",
      secret: "candidate",
      baseUrl: "https://pay.pesapal.com/v3",
      ipnId: "ipn-new",
      ipnUrl: IPN_URL,
    });
    expect(JSON.stringify(result)).not.toContain("candidate");
  });

  it("the saved secret when none is given, sent only to the provider's test", async () => {
    const { cap, provider, saveMerchantAccount } = setup(holding({ consumer_key: "old" }));
    expect((await cap.saveMerchantAccount({ consumerKey: "key", sandbox: true })).ok).toBe(true);
    expect(provider.testConfiguration).toHaveBeenCalledWith(expect.objectContaining({ consumerSecret: "stored-secret" }));
    expect(saveMerchantAccount).toHaveBeenCalledWith(expect.objectContaining({ secret: "stored-secret", accountId: ACCOUNT }));
  });

  it("a new account beside the default, never the default itself", async () => {
    const findSetupAccount = vi.fn();
    const { cap, saveMerchantAccount } = setup({ findSetupAccount });
    expect((await cap.saveMerchantAccount({ consumerKey: "override", consumerSecret: "c", sandbox: true, createOverride: true })).ok).toBe(true);
    expect(findSetupAccount).not.toHaveBeenCalled();
    expect(saveMerchantAccount).toHaveBeenCalledWith(
      expect.objectContaining({ accountId: null, expectedVersion: null, isDefault: false, displayName: "Optional Pesapal account" })
    );
  });

  it("the account named, keeping whether it is the default", async () => {
    const findSetupAccount = vi.fn<PaymentsRepository["findSetupAccount"]>(async () => ({ account: { ...SAVED, is_default: false, consumer_key: "old" }, error: null }));
    const { cap, saveMerchantAccount } = setup({ findSetupAccount, readSetupSecret: async () => "stored-secret" });
    expect((await cap.saveMerchantAccount({ consumerKey: "key", sandbox: true, accountId: ACCOUNT })).ok).toBe(true);
    expect(findSetupAccount).toHaveBeenCalledWith({ orgId: ORG, accountId: ACCOUNT });
    expect(saveMerchantAccount).toHaveBeenCalledWith(expect.objectContaining({ accountId: ACCOUNT, isDefault: false }));
  });

  it("the organization default for a blank account id, as the route read it", async () => {
    const findSetupAccount = vi.fn<PaymentsRepository["findSetupAccount"]>(async () => ({ account: { ...SAVED, consumer_key: "old" }, error: null }));
    const { cap, saveMerchantAccount } = setup({ findSetupAccount, readSetupSecret: async () => "stored-secret" });
    expect((await cap.saveMerchantAccount({ consumerKey: "key", sandbox: true, accountId: "" })).ok).toBe(true);
    expect(findSetupAccount).toHaveBeenCalledWith({ orgId: ORG, isDefault: true });
    expect(saveMerchantAccount).toHaveBeenCalledWith(expect.objectContaining({ accountId: ACCOUNT, isDefault: true }));
  });
});

describe("saveMerchantAccount writes nothing for a send that changes nothing", () => {
  it("the same key, environment, name and secret: 200 changed false, no test and no save", async () => {
    const { cap, provider, saveMerchantAccount } = setup(holding());
    for (const input of [
      { consumerKey: "key", sandbox: true },
      { consumerKey: "key", consumerSecret: "stored-secret", sandbox: true },
    ]) {
      expect(await cap.saveMerchantAccount(input)).toEqual({
        ok: true,
        data: { accountId: ACCOUNT, changed: false, message: MERCHANT_SETUP_COPY.unchanged },
      });
    }
    expect(provider.testConfiguration).not.toHaveBeenCalled();
    expect(saveMerchantAccount).not.toHaveBeenCalled();
  });

  it.each<[string, Partial<MerchantAccountSetup>, Record<string, unknown>]>([
    ["a new secret", {}, { consumerSecret: "rotated" }],
    ["another environment", {}, { sandbox: false }],
    ["another name", {}, { displayName: "Main account" }],
    ["a disabled account", { disabled: true }, {}],
    ["an account never registered for notifications", { ipn_id: null }, {}],
    ["a notification URL this deployment no longer answers at", { ipn_url: "https://old.example.com/api/payments/ipn" }, {}],
    ["an account whose last test failed", { last_test_status: "auth_failed" }, {}],
  ])("but tests and saves again for %s", async (_label, account, input) => {
    const { cap, provider, saveMerchantAccount } = setup(holding(account));
    const result = await cap.saveMerchantAccount({ consumerKey: "key", sandbox: true, ...input });
    expect(result).toMatchObject({ ok: true, data: { changed: true } });
    expect(provider.testConfiguration).toHaveBeenCalledTimes(1);
    expect(saveMerchantAccount).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["kept", { consumerKey: "key", sandbox: true, retest: true }],
    ["typed again", { consumerKey: "key", consumerSecret: "stored-secret", sandbox: true, retest: true }],
  ])("but tests, registers and saves again when asked (retest), the secret %s", async (_label, input) => {
    const { cap, provider, saveMerchantAccount } = setup(holding());
    expect(await cap.saveMerchantAccount(input)).toEqual({
      ok: true,
      data: { accountId: ACCOUNT, changed: true, message: MERCHANT_SETUP_COPY.connected },
    });
    expect(provider.testConfiguration).toHaveBeenCalledWith({ provider: "pesapal", consumerKey: "key", consumerSecret: "stored-secret", sandbox: true });
    expect(saveMerchantAccount).toHaveBeenCalledWith(expect.objectContaining({ accountId: ACCOUNT, expectedVersion: 3, secret: "stored-secret", ipnId: expect.any(String) }));
  });

  it("decrypts the saved secret only when the send keeps it or matches in everything else", async () => {
    const readSetupSecret = vi.fn<PaymentsRepository["readSetupSecret"]>(async () => "stored-secret");
    const { cap } = setup({ ...holding(), readSetupSecret });
    await cap.saveMerchantAccount({ consumerKey: "replacement", consumerSecret: "rotated", sandbox: true });
    await cap.saveMerchantAccount({ consumerKey: "key", consumerSecret: "rotated", sandbox: false });
    expect(readSetupSecret).not.toHaveBeenCalled();
    await cap.saveMerchantAccount({ consumerKey: "key", consumerSecret: "rotated", sandbox: true });
    expect(readSetupSecret).toHaveBeenCalledTimes(1);
  });

  it("but tests again when the application URL is not configured, so the provider's test reports it", async () => {
    const { cap, provider } = setup(holding(), {}, () => {
      throw new Error("MGM_APP_URL missing");
    });
    provider.testConfiguration.mockResolvedValueOnce({ ok: false, reason: "callback_url_unknown", message: "Missing MGM_APP_URL" });
    expect(await cap.saveMerchantAccount({ consumerKey: "key", sandbox: true })).toMatchObject({ ok: false, status: 503, code: "callback_url_unknown" });
  });

  it("a new account already made with the same key, environment, name and secret: its id, no second account", async () => {
    const existing = { ...SAVED, id: "88888888-8888-4888-8888-888888888888", is_default: false, display_name: "Optional Pesapal account" };
    const findOverrideAccounts = vi.fn<PaymentsRepository["findOverrideAccounts"]>(async () => ({ accounts: [existing], error: null }));
    const { cap, provider, saveMerchantAccount } = setup({ findOverrideAccounts, readSetupSecret: async () => "same" });
    expect(await cap.saveMerchantAccount({ consumerKey: "key", consumerSecret: "same", sandbox: true, createOverride: true })).toMatchObject({
      ok: true,
      data: { accountId: existing.id, changed: false },
    });
    expect(findOverrideAccounts).toHaveBeenCalledWith({ orgId: ORG, consumerKey: "key", sandbox: true });
    expect(provider.testConfiguration).not.toHaveBeenCalled();
    expect(saveMerchantAccount).not.toHaveBeenCalled();
  });

  it("a new account matching one already made, even when asked to test again: its id, no second account", async () => {
    const existing = { ...SAVED, id: "88888888-8888-4888-8888-888888888888", is_default: false, display_name: "Optional Pesapal account" };
    const { cap, provider, saveMerchantAccount } = setup({
      findOverrideAccounts: async () => ({ accounts: [existing], error: null }),
      readSetupSecret: async () => "same",
    });
    expect(
      await cap.saveMerchantAccount({ consumerKey: "key", consumerSecret: "same", sandbox: true, createOverride: true, retest: true })
    ).toMatchObject({ ok: true, data: { accountId: existing.id, changed: false } });
    expect(provider.testConfiguration).not.toHaveBeenCalled();
    expect(saveMerchantAccount).not.toHaveBeenCalled();
  });

  it("but makes a new account when the one with that key holds another secret", async () => {
    const existing = { ...SAVED, id: "88888888-8888-4888-8888-888888888888", is_default: false, display_name: "Optional Pesapal account" };
    const { cap, saveMerchantAccount } = setup({ findOverrideAccounts: async () => ({ accounts: [existing], error: null }), readSetupSecret: async () => "other" });
    expect(await cap.saveMerchantAccount({ consumerKey: "key", consumerSecret: "same", sandbox: true, createOverride: true })).toMatchObject({
      ok: true,
      data: { changed: true },
    });
    expect(saveMerchantAccount).toHaveBeenCalledWith(expect.objectContaining({ accountId: null }));
  });
});

describe("setCommunityOverride refuses", () => {
  it("a composition with no signed-in person: 401", async () => {
    const { cap, saveCommunityOverride } = setup({}, { userId: null });
    expect(await cap.setCommunityOverride(COMMUNITY, { action: "clear" })).toMatchObject({ ok: false, status: 401 });
    expect(saveCommunityOverride).not.toHaveBeenCalled();
  });

  it("a community id that is not one: 400", async () => {
    const { cap } = setup();
    expect(await cap.setCommunityOverride("nope", { action: "clear" })).toMatchObject({ ok: false, status: 400, message: OVERRIDE_COPY.invalidCommunity });
  });

  it.each([
    ["an account id that is not one", { action: "set", merchantAccountId: "nope" }],
    ["no action", {}],
  ])("%s: 400", async (_label, input) => {
    const { cap, saveCommunityOverride } = setup();
    expect(await cap.setCommunityOverride(COMMUNITY, input as never)).toMatchObject({ ok: false, status: 400, message: OVERRIDE_COPY.invalidAccount });
    expect(saveCommunityOverride).not.toHaveBeenCalled();
  });

  it.each([
    ["another organization's", OTHER_ORG],
    ["one the caller cannot see", null],
  ])("%s community: 404, writing nothing", async (_label, orgId) => {
    const { cap, saveCommunityOverride, clearCommunityOverride } = setup({ getCommunityOrganization: async () => orgId });
    for (const input of [{ action: "set" as const, merchantAccountId: ACCOUNT }, { action: "clear" as const }]) {
      expect(await cap.setCommunityOverride(COMMUNITY, input)).toMatchObject({ ok: false, status: 404, message: OVERRIDE_COPY.communityNotFound });
    }
    expect(saveCommunityOverride).not.toHaveBeenCalled();
    expect(clearCommunityOverride).not.toHaveBeenCalled();
  });

  it.each([
    ["another organization's", OTHER_ORG],
    ["one the caller cannot see", null],
  ])("%s merchant account: 404", async (_label, orgId) => {
    const { cap, saveCommunityOverride } = setup({ getMerchantAccountOrganization: async () => orgId });
    expect(await cap.setCommunityOverride(COMMUNITY, { action: "set", merchantAccountId: ACCOUNT })).toMatchObject({
      ok: false,
      status: 404,
      message: OVERRIDE_COPY.accountNotFound,
    });
    expect(saveCommunityOverride).not.toHaveBeenCalled();
  });

  it("when a read fails: 500 with fixed copy", async () => {
    const { cap } = setup({ getCommunityOverride: async () => { throw new Error("relation does not exist"); } });
    const result = await cap.setCommunityOverride(COMMUNITY, { action: "clear" });
    expect(result).toMatchObject({ ok: false, status: 500, message: OVERRIDE_COPY.unavailable });
    expect(JSON.stringify(result)).not.toContain("relation");
  });

  it.each(["set", "clear"] as const)("when the %s write fails: 500 with fixed copy", async (action) => {
    const error = { message: "permission denied for table community_payment_overrides" };
    const { cap } = setup({
      getCommunityOverride: async () => ({ merchantAccountId: null }),
      saveCommunityOverride: async () => error,
      clearCommunityOverride: async () => error,
    });
    const input = action === "set" ? { action, merchantAccountId: ACCOUNT } : { action };
    const result = await cap.setCommunityOverride(COMMUNITY, input);
    expect(result).toMatchObject({ ok: false, status: 500, message: OVERRIDE_COPY.unavailable });
    expect(JSON.stringify(result)).not.toContain("permission");
  });
});

describe("setCommunityOverride", () => {
  it("chooses an account, or none, for a community without one", async () => {
    const { cap, saveCommunityOverride } = setup();
    expect(await cap.setCommunityOverride(COMMUNITY, { action: "set", merchantAccountId: ACCOUNT })).toEqual({ ok: true, data: { changed: true } });
    expect(await cap.setCommunityOverride(COMMUNITY, { action: "set", merchantAccountId: null })).toEqual({ ok: true, data: { changed: true } });
    expect(saveCommunityOverride.mock.calls).toEqual([
      [{ orgId: ORG, communityId: COMMUNITY, merchantAccountId: ACCOUNT }],
      [{ orgId: ORG, communityId: COMMUNITY, merchantAccountId: null }],
    ]);
  });

  it("writes nothing for the account the community already uses", async () => {
    const { cap, saveCommunityOverride } = setup({ getCommunityOverride: async () => ({ merchantAccountId: ACCOUNT }) });
    expect(await cap.setCommunityOverride(COMMUNITY, { action: "set", merchantAccountId: ACCOUNT })).toEqual({ ok: true, data: { changed: false } });
    expect(saveCommunityOverride).not.toHaveBeenCalled();
  });

  it("clears an override, and writes nothing when there is none", async () => {
    const present = setup({ getCommunityOverride: async () => ({ merchantAccountId: ACCOUNT }) });
    expect(await present.cap.setCommunityOverride(COMMUNITY, { action: "clear" })).toEqual({ ok: true, data: { changed: true } });
    expect(present.clearCommunityOverride).toHaveBeenCalledWith(COMMUNITY);
    const absent = setup();
    expect(await absent.cap.setCommunityOverride(COMMUNITY, { action: "clear" })).toEqual({ ok: true, data: { changed: false } });
    expect(absent.clearCommunityOverride).not.toHaveBeenCalled();
  });

  it("asks no provider", async () => {
    const { cap, provider } = setup();
    await cap.setCommunityOverride(COMMUNITY, { action: "set", merchantAccountId: ACCOUNT });
    expect(provider.forAccount).not.toHaveBeenCalled();
    expect(provider.testConfiguration).not.toHaveBeenCalled();
  });
});
