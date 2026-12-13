/**
 * POST /api/organizations/[id]/payment-accounts (payments.save-merchant-account):
 * the route's own checks and answers, with the Payments capability mocked.
 * What the capability does with the body (a kept secret, a failed test
 * keeping the active configuration, the version the save names, a send
 * that changes nothing) is in src/lib/payments/__tests__/capability-configuration.test.ts,
 * and what reaches fn_payment_save_account through the Supabase repository
 * in src/lib/payments/__tests__/supabase-repository-merchant-setup.test.ts.
 *
 * Where the cases this file held before the capability did the work are now:
 *   - a tested candidate saved naming the version it read, with is_default
 *     and the encrypted secret in the payload, and a failed test keeping the
 *     active configuration: supabase-repository-merchant-setup.test.ts, and
 *     the rules in capability-configuration.test.ts.
 *   - new override accounts kept separate from the default: both, "a new
 *     account beside the default, never the default itself".
 *   - a concurrent account edit: 409 there, and passed on here.
 *   - another organization refused before any provider: here.
 *   - a kept secret sent only to the provider's test, and the base URL
 *     saved from the provider: supabase-repository-merchant-setup.test.ts. A provider
 *     address in the body was ignored before; the strict body schema now
 *     refuses it (400), as it refuses any unknown key. The Payment accounts
 *     page sends none.
 *   - an explicit environment required: here, before authorization.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const mocks = vi.hoisted(() => ({
  access: vi.fn(),
  compose: vi.fn(),
  save: vi.fn(),
  dispose: vi.fn(),
}));
vi.mock("@/lib/auth/access", () => ({ currentUserCanAccessOrg: mocks.access }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({}) }));
vi.mock("@/lib/payments/compose", () => ({ composePayments: mocks.compose }));

import { POST } from "../route";

const id = "11111111-1111-1111-1111-111111111111";
const account = "22222222-2222-2222-2222-222222222222";

function invoke(body: unknown, orgId = id, raw?: string) {
  return POST(
    new NextRequest(`https://mgm.test/api/organizations/${orgId}/payment-accounts`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: raw ?? JSON.stringify(body),
    }),
    { params: Promise.resolve({ id: orgId }) }
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.access.mockResolvedValue(true);
  mocks.save.mockResolvedValue({ ok: true, data: { accountId: account, changed: true, message: "Connected. Pesapal authentication succeeded." } });
  mocks.compose.mockResolvedValue({ ok: true, data: { payments: { saveMerchantAccount: mocks.save }, dispose: mocks.dispose } });
});

describe("POST /api/organizations/[id]/payment-accounts refuses", () => {
  it("an organization id that is not one: 400, before reading the body", async () => {
    const response = await invoke({ consumerKey: "key", sandbox: true }, "nope");
    expect(response.status).toBe(400);
    expect(mocks.access).not.toHaveBeenCalled();
  });

  it.each([
    ["a body that is not JSON", undefined, "{", { error: "Body must be an object." }],
    ["a body that is not an object", null, undefined, { error: "Body must be an object." }],
    ["no environment", { consumerKey: "key", consumerSecret: "candidate" }, undefined, { error: "sandbox must be boolean" }],
    ["a blank key", { consumerKey: "  ", sandbox: true }, undefined, { error: "consumerKey must be a non-empty string.", reason: "invalid_config" }],
    ["an account id that is not one", { consumerKey: "key", sandbox: true, accountId: "nope" }, undefined, { error: "Invalid account id" }],
  ])("%s: 400 with the route's own answer, before authorization or any provider", async (_label, body, raw, answer) => {
    const response = await invoke(body, id, raw);
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual(answer);
    expect(mocks.access).not.toHaveBeenCalled();
    expect(mocks.save).not.toHaveBeenCalled();
  });

  it("a provider address in the body: 400, so a kept secret goes only where the server picks", async () => {
    const response = await invoke({ consumerKey: "key", sandbox: false, baseUrl: "https://merchant-moved.example.com" });
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ code: "invalid_body", error: "Unknown field: baseUrl" });
    expect(mocks.save).not.toHaveBeenCalled();
  });

  it("another organization: 403, before composing Payments or any provider", async () => {
    mocks.access.mockResolvedValue(false);
    const response = await invoke({ consumerKey: "key", consumerSecret: "candidate", sandbox: true });
    expect(response.status).toBe(403);
    expect(mocks.compose).not.toHaveBeenCalled();
    expect(mocks.save).not.toHaveBeenCalled();
  });

  it("what composing Payments refuses, with its status and code", async () => {
    mocks.compose.mockResolvedValue({ ok: false, status: 401, code: "payments_unauthenticated", message: "Authentication required." });
    const response = await invoke({ consumerKey: "key", consumerSecret: "candidate", sandbox: true });
    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({ error: "Authentication required.", reason: "payments_unauthenticated" });
  });

  it.each([
    [503, "auth_failed", "Test failed"],
    [409, "payments_account_conflict", "Account changed or could not be saved. Reload and try again."],
    [404, "payments_account_unavailable", "Merchant account unavailable"],
  ])("what the capability refuses (%s %s), and disposes the composition", async (status, code, message) => {
    mocks.save.mockResolvedValue({ ok: false, status, code, message });
    const response = await invoke({ consumerKey: "key", consumerSecret: "candidate", sandbox: true });
    expect(response.status).toBe(status);
    expect(await response.json()).toEqual({ error: message, reason: code });
    expect(mocks.dispose).toHaveBeenCalledTimes(1);
  });

  it("passes on the field the capability names", async () => {
    mocks.save.mockResolvedValue({ ok: false, status: 400, code: "payments_secret_required", message: "A consumer secret is required for the first configuration.", field: "consumerSecret" });
    const response = await invoke({ consumerKey: "key", sandbox: true });
    expect(await response.json()).toEqual({ error: "A consumer secret is required for the first configuration.", reason: "payments_secret_required", field: "consumerSecret" });
  });
});

describe("POST /api/organizations/[id]/payment-accounts saves", () => {
  it("through the capability, with the parsed body, and answers without the secret", async () => {
    const response = await invoke({ consumerKey: " key ", consumerSecret: "candidate-secret", sandbox: true, createOverride: false, accountId: account });
    expect(response.status).toBe(200);
    const answer = await response.json();
    expect(answer).toEqual({ status: "success", message: "Connected. Pesapal authentication succeeded.", accountId: account, changed: true });
    expect(JSON.stringify(answer)).not.toContain("candidate-secret");
    expect(mocks.compose).toHaveBeenCalledWith({ supabase: {}, organizationId: id });
    expect(mocks.save).toHaveBeenCalledWith({ consumerKey: "key", consumerSecret: "candidate-secret", sandbox: true, createOverride: false, accountId: account });
    expect(mocks.dispose).toHaveBeenCalledTimes(1);
  });

  it("a blank account id as absent: the organization default", async () => {
    const response = await invoke({ consumerKey: "key", sandbox: true, accountId: "" });
    expect(response.status).toBe(200);
    expect(mocks.save).toHaveBeenCalledWith({ consumerKey: "key", sandbox: true });
  });

  it("says when nothing changed", async () => {
    mocks.save.mockResolvedValue({ ok: true, data: { accountId: account, changed: false, message: "No changes to save." } });
    const response = await invoke({ consumerKey: "key", sandbox: true });
    expect(await response.json()).toMatchObject({ status: "success", changed: false, accountId: account });
  });
});
