/**
 * Payments capability behavior with in-memory fakes (no DB, no provider).
 *
 * Covers architecture/access acceptance slices that do not need PostgREST:
 * - Disabling either plugin stops new checkouts but preserves history.
 * - Missing contact produces an actionable error.
 * - needs_reconciliation blocks further automated checkout.
 * - Secret redaction: public account projections never carry secrets.
 */
import { describe, expect, it, vi } from "vitest";
import { PaymentsCapability } from "../capability";
import { PaymentError } from "../errors";
import { ATTEMPT_NOT_OPEN, type ProviderFactory } from "../repository";
import { stablePaymentLinkPath } from "../payment-link";
import {
  ATTEMPT,
  COMMUNITY,
  LINE_ITEM,
  ORG,
  attempt,
  baseRepo,
  providers,
  scope,
  verifiedProvider,
} from "./fixtures";

describe("PaymentsCapability access gates", () => {
  it("stops new checkouts when payments is disabled but keeps history readable", async () => {
    const repo = baseRepo({ isPaymentsEnabled: async () => false });
    const cap = new PaymentsCapability(repo, scope(), providers(), () => true, (p) => p);
    const checkout = await cap.ensureCheckout(LINE_ITEM);
    expect(checkout.ok).toBe(false);
    if (!checkout.ok) expect(checkout.code).toBe("payments_disabled");

    const history = await cap.listHistory(LINE_ITEM);
    expect(history.ok).toBe(true);
  });

  it("stops new checkouts when pesapal is disabled", async () => {
    const repo = baseRepo({ isPesapalEnabled: async () => false });
    const cap = new PaymentsCapability(repo, scope(), providers(), () => true, (p) => p);
    const checkout = await cap.ensureCheckout(LINE_ITEM);
    expect(checkout.ok).toBe(false);
    if (!checkout.ok) expect(checkout.code).toBe("pesapal_disabled");
  });

  it("errors actionably when customer contact is missing", async () => {
    const repo = baseRepo({
      loadBillSnapshot: async () => ({
        lineItemId: LINE_ITEM,
        orgId: ORG,
        communityId: COMMUNITY,
        totalAmount: 5000,
        currency: "UGX",
        updatedAt: null,
        paymentStatus: "unpaid",
      periodStatus: "draft",
        contactEmail: null,
        contactPhone: null,
        contactFirstName: "",
        contactLastName: "",
        periodLabel: "2026-09-01 – 2026-09-30",
      }),
    });
    const cap = new PaymentsCapability(repo, scope(), providers(), () => true, (p) => p);
    const checkout = await cap.ensureCheckout(LINE_ITEM);
    expect(checkout.ok).toBe(false);
    if (!checkout.ok) {
      expect(checkout.code).toBe("payments_missing_contact");
      expect(checkout.status).toBe(400);
    }
  });

  it("blocks automated checkout while reconciliation is pending", async () => {
    const repo = baseRepo({
      listAttemptsForLineItem: async () => [
        {
          id: "55555555-5555-5555-5555-555555555555",
          org_id: ORG,
          line_item_id: LINE_ITEM,
          community_id: COMMUNITY,
          merchant_account_id: "acc-1",
          merchant_account_version: 1,
          amount: 5000,
          currency: "UGX",
          bill_revision_total: 5000,
          bill_revision_updated_at: null,
          merchant_reference: "INV-X-1",
          provider_tracking_id: "TRACK-1",
          provider: "pesapal",
          status: "needs_reconciliation",
          checkout_url: null,
          failure_code: "amount_mismatch",
          failure_message: "diff",
          created_at: new Date().toISOString(),
        },
      ],
    });
    const cap = new PaymentsCapability(repo, scope(), providers(), () => true, (p) => p);
    const createSpy = vi.spyOn(repo, "createAttempt");
    const checkout = await cap.ensureCheckout(LINE_ITEM);
    expect(checkout.ok).toBe(false);
    if (!checkout.ok) expect(checkout.code).toBe("payments_needs_reconciliation");
    expect(createSpy).not.toHaveBeenCalled();
  });

  // docs/payments-rollout.md tells operators what a link preview's checkout
  // does once the bill's total changes. The attempt below is the state
  // `fn_payment_bill_revision` (20261010202643_payments_integrity.sql) leaves
  // an open checkout in; if that trigger stops flagging open checkouts, or
  // ensureCheckout stops refusing on them, revisit that paragraph.
  it("refuses a checkout after the total changes under one a link preview opened", async () => {
    const repo = baseRepo({
      loadBillSnapshot: async () => ({
        lineItemId: LINE_ITEM,
        orgId: ORG,
        communityId: COMMUNITY,
        totalAmount: 5500,
        currency: "UGX",
        updatedAt: "2026-11-19T10:00:00.000Z",
        paymentStatus: "unpaid",
        periodStatus: "draft",
        contactEmail: "aaron@example.com",
        contactPhone: null,
        contactFirstName: "Aaron",
        contactLastName: "NFE",
        periodLabel: "2026-09-01 – 2026-09-30",
      }),
      listAttemptsForLineItem: async () => [
        {
          id: "66666666-6666-6666-6666-666666666666",
          org_id: ORG,
          line_item_id: LINE_ITEM,
          community_id: COMMUNITY,
          merchant_account_id: "acc-1",
          merchant_account_version: 1,
          amount: 5000,
          currency: "UGX",
          bill_revision_total: 5000,
          bill_revision_updated_at: "2026-11-18T10:00:00.000Z",
          merchant_reference: "INV-X-2",
          provider_tracking_id: "TRACK-2",
          provider: "pesapal",
          status: "needs_reconciliation",
          checkout_url: "https://pay.example/checkout/2",
          failure_code: "bill_revised",
          failure_message: "Bill amount changed after checkout was created",
          created_at: new Date().toISOString(),
        },
      ],
    });
    const factory = providers();
    const forAccount = vi.spyOn(factory, "forAccount");
    const cap = new PaymentsCapability(repo, scope(), factory, () => true, (p) => p);
    const createSpy = vi.spyOn(repo, "createAttempt");
    const checkout = await cap.ensureCheckout(LINE_ITEM);
    expect(checkout).toMatchObject({ ok: false, status: 409, code: "payments_needs_reconciliation" });
    expect(createSpy).not.toHaveBeenCalled();
    expect(forAccount).not.toHaveBeenCalled();
  });

  it("errors instead of falling back on a broken override", async () => {
    const repo = baseRepo({
      resolveMerchantAccount: async () => ({
        ok: false as const,
        code: "override_broken" as const,
        message: "broken override",
      }),
    });
    const cap = new PaymentsCapability(repo, scope(), providers(), () => true, (p) => p);
    const checkout = await cap.ensureCheckout(LINE_ITEM);
    expect(checkout.ok).toBe(false);
    if (!checkout.ok) expect(checkout.code).toBe("payments_override_broken");
  });
});

describe("PaymentsCapability stable payment link", () => {
  it("is the application URL of stablePaymentLinkPath, the path a billing view builds the same link from", async () => {
    const repo = baseRepo({});
    const create = vi.spyOn(repo, "createAttempt");
    const cap = new PaymentsCapability(repo, scope(), providers(), () => true, (p) => `https://mgm.example.org${p}`);
    expect(await cap.stablePaymentLink(LINE_ITEM)).toEqual({
      ok: true,
      data: { url: `https://mgm.example.org${stablePaymentLinkPath(LINE_ITEM)}` },
    });
    expect(stablePaymentLinkPath(LINE_ITEM)).toBe(`/api/billing-line-items/${LINE_ITEM}/pay`);
    // Handing out the link starts no checkout.
    expect(create).not.toHaveBeenCalled();
  });

  it("refuses a bill of another organization", async () => {
    const repo = baseRepo({ getLineItemOrganization: async () => ({ lineItemId: LINE_ITEM, orgId: "99999999-9999-4999-8999-999999999999" }) });
    const cap = new PaymentsCapability(repo, scope(), providers(), () => true, (p) => p);
    expect(await cap.stablePaymentLink(LINE_ITEM)).toMatchObject({ ok: false, status: 403, code: "payments_scope_mismatch" });
  });
});

describe("PaymentsCapability verified payment regressions", () => {
  it.each(["pending", "confirmation_pending"] as const)("never resubmits a %s attempt without a checkout URL, even with force", async status => {
    const saved = { ...attempt(status), checkout_url: null };
    const repo = baseRepo({ listAttemptsForLineItem: async () => [saved] });
    const create = vi.spyOn(repo, "createAttempt");
    const cap = new PaymentsCapability(repo, scope(), providers(), () => true, p => p);
    expect((await cap.ensureCheckout(LINE_ITEM, { force: true })).ok).toBe(false);
    expect(create).not.toHaveBeenCalled();
  });
  it.each(["verified", "resolved", "reversed"] as const)("does not charge again after %s", async status => {
    const repo = baseRepo({ listAttemptsForLineItem: async () => [attempt(status)] });
    const create = vi.spyOn(repo, "createAttempt");
    expect((await new PaymentsCapability(repo, scope(), providers(), () => true, p => p).ensureCheckout(LINE_ITEM)).ok).toBe(false);
    expect(create).not.toHaveBeenCalled();
  });
  it("blocks manually paid bills without requiring online history", async () => {
    const repo = baseRepo(); const bill = await repo.loadBillSnapshot(LINE_ITEM);
    repo.loadBillSnapshot = async () => ({ ...bill!, paymentStatus: "paid" });
    const create = vi.spyOn(repo, "createAttempt");
    const result = await new PaymentsCapability(repo, scope(), providers(), () => true, p => p).ensureCheckout(LINE_ITEM);
    expect(result).toMatchObject({ ok: false, code: "payments_already_settled" }); expect(create).not.toHaveBeenCalled();
  });
  it("reuses an unchanged checkout and cannot force a second one", async () => {
    const saved = attempt();
    const repo = baseRepo({ listAttemptsForLineItem: async () => [saved], findActiveAttempt: async () => saved });
    const create = vi.spyOn(repo, "createAttempt");
    const result = await new PaymentsCapability(repo, scope(), providers(), () => true, p => p).ensureCheckout(LINE_ITEM, { force: true });
    expect(result).toMatchObject({ ok: true, data: { reused: true } }); expect(create).not.toHaveBeenCalled();
  });
  it("blocks old revision checkout reuse", async () => {
    const saved = { ...attempt(), bill_revision_updated_at: "2026-09-01T00:00:00Z" };
    const repo = baseRepo({ listAttemptsForLineItem: async () => [saved] });
    expect(await new PaymentsCapability(repo, scope(), providers(), () => true, p => p).ensureCheckout(LINE_ITEM)).toMatchObject({ ok: false, code: "payments_confirmation_pending" });
  });
  it("does not acknowledge a notification when its accounting transaction fails", async () => {
    const saved = attempt(); const repo = baseRepo({ getAttempt: async () => saved, findAttemptByReference: async () => saved,
      commitVerification: async () => ({ error: { message: "permission denied" } }) });
    const mark = vi.spyOn(repo, "markNotification"); const provider = verifiedProvider();
    const cap = new PaymentsCapability(repo, scope(), provider.factory, () => true, p => p);
    expect(await cap.handleNotification({ OrderTrackingId: "TRACK-1", OrderMerchantReference: "MGM-test" })).toMatchObject({ ok: true, data: { processed: false } });
    expect(mark).not.toHaveBeenCalledWith(expect.objectContaining({ status: "processed" }));
  });
  it("queries verified payments again so provider reversals are recorded", async () => {
    const saved = attempt("verified"); const repo = baseRepo({ getAttempt: async () => saved, findAttemptByReference: async () => saved });
    const commit = vi.spyOn(repo, "commitVerification"); const provider = verifiedProvider({ status: "reversed" });
    await new PaymentsCapability(repo, scope(), provider.factory, () => true, p => p).handleNotification({ OrderTrackingId: "TRACK-1", OrderMerchantReference: "MGM-test" });
    expect(provider.getTransaction).toHaveBeenCalledWith("TRACK-1"); expect(commit).toHaveBeenCalledWith(expect.objectContaining({ providerStatus: "reversed" }));
  });
  it("refreshes using the saved account version even while plugins are disabled", async () => {
    const saved = attempt(); const repo = baseRepo({ getAttempt: async () => saved, isPaymentsEnabled: async () => false, isPesapalEnabled: async () => false });
    const load = vi.spyOn(repo, "loadAttemptAccount"); const resolve = vi.spyOn(repo, "resolveMerchantAccount"); const provider = verifiedProvider();
    expect((await new PaymentsCapability(repo, scope(), provider.factory, () => true, p => p).refreshPaymentStatus(ATTEMPT)).ok).toBe(true);
    expect(load).toHaveBeenCalledWith(saved); expect(resolve).not.toHaveBeenCalled();
  });
  it("lets a failed receipts read fail the history, but still answers a refresh it has applied", async () => {
    const saved = attempt();
    const repo = baseRepo({ getAttempt: async () => saved, listAttemptsForLineItem: async () => [saved], listReceiptsForAttempt: async () => { throw new Error("Could not load payment receipts"); } });
    const cap = new PaymentsCapability(repo, scope(), verifiedProvider().factory, () => true, p => p);
    await expect(cap.listHistory(LINE_ITEM)).rejects.toThrow("Could not load payment receipts");
    expect(await cap.refreshPaymentStatus(ATTEMPT)).toMatchObject({ ok: true, data: { receipts: [] } });
  });
  it.each([{ amount: undefined }, { currency: undefined }, { merchantReference: undefined }])("rejects incomplete provider evidence %j", async missing => {
    const repo = baseRepo({ getAttempt: async () => attempt() }); const commit = vi.spyOn(repo, "commitVerification"); const provider = verifiedProvider(missing);
    expect(await new PaymentsCapability(repo, scope(), provider.factory, () => true, p => p).refreshPaymentStatus(ATTEMPT)).toMatchObject({ ok: false, code: "payments_incomplete_evidence" }); expect(commit).not.toHaveBeenCalled();
  });
  it("rejects a forged tracking identity before querying the provider", async () => {
    const saved = attempt(); const repo = baseRepo({ findAttemptByReference: async () => saved }); const provider = verifiedProvider();
    expect((await new PaymentsCapability(repo, scope(), provider.factory, () => true, p => p).handleNotification({ OrderTrackingId: "OTHER", OrderMerchantReference: "MGM-test" })).ok).toBe(false);
    expect(provider.getTransaction).not.toHaveBeenCalled();
  });
  it("does not bind a first tracking identity without matching server reference", async () => {
    const saved = { ...attempt(), provider_tracking_id: null }; const repo = baseRepo({ findAttemptByReference: async () => saved });
    const bind = vi.spyOn(repo, "updateAttemptTracking"); const provider = verifiedProvider({ merchantReference: "WRONG" });
    await new PaymentsCapability(repo, scope(), provider.factory, () => true, p => p).handleNotification({ OrderTrackingId: "TRACK-1", OrderMerchantReference: "MGM-test" }); expect(bind).not.toHaveBeenCalled();
  });
  it("keeps already verified state when an upstream refresh fails", async () => {
    const repo = baseRepo({ getAttempt: async () => attempt("verified") }); const mark = vi.spyOn(repo, "markAttemptStatus"); const provider = verifiedProvider();
    provider.getTransaction.mockRejectedValueOnce(new Error("network failure"));
    expect((await new PaymentsCapability(repo, scope(), provider.factory, () => true, p => p).refreshPaymentStatus(ATTEMPT)).ok).toBe(false); expect(mark).not.toHaveBeenCalled();
  });
  it("requires an actual signed external adjustment with reference and notes", async () => {
    const repo = baseRepo({ getAttempt: async () => attempt("needs_reconciliation"), isPaymentsEnabled: async () => false });
    const reconcile = vi.spyOn(repo, "reconcileAttempt"); const cap = new PaymentsCapability(repo, scope(), providers(), () => true, p => p);
    expect((await cap.reconcile(ATTEMPT, { action: "record_external", externalReference: "receipt" })).ok).toBe(false);
    expect(reconcile).not.toHaveBeenCalled();
    expect((await cap.reconcile(ATTEMPT, { action: "record_external", externalAmount: -500, externalReference: "refund", notes: "Completed externally", confirmation: { acknowledged: [], typed: "Aaron NFE" } })).ok).toBe(true);
    expect(reconcile).toHaveBeenCalledWith(expect.objectContaining({ externalAmount: -500, actorUserId: "user-1", actorClientId: null }));
  });
  it("passes the client the person acts through to the reconcile write, for its payment event", async () => {
    const clientId = "55555555-5555-4555-8555-555555555555";
    const repo = baseRepo({ getAttempt: async () => attempt("needs_reconciliation") });
    const reconcile = vi.spyOn(repo, "reconcileAttempt");
    const cap = new PaymentsCapability(repo, { ...scope(), clientId }, providers(), () => true, p => p);
    expect((await cap.reconcile(ATTEMPT, { action: "accept_exact" })).ok).toBe(true);
    expect(reconcile).toHaveBeenCalledWith(expect.objectContaining({ action: "accept_exact", actorUserId: "user-1", actorClientId: clientId }));
  });
});

describe("PaymentsCapability closeUnpaidAttempt", () => {
  const cap = (repo: ReturnType<typeof baseRepo>, factory: ProviderFactory = providers()) =>
    new PaymentsCapability(repo, scope(), factory, () => true, (p) => p);

  it("asks the provider first and closes an attempt it still has no outcome for", async () => {
    let status: "pending" | "confirmation_pending" | "failed" = "pending";
    const close = vi.fn(async () => {
      status = "failed";
      return { outcome: "closed" as const, error: null };
    });
    const mark = vi.fn(async () => {
      status = "confirmation_pending";
      return null;
    });
    const repo = baseRepo({
      getAttempt: async () => ({ ...attempt(status), ...(status === "failed" ? { failure_code: "closed_unpaid" } : {}) }),
      markAttemptStatus: mark,
      closeUnpaidAttempt: close,
    });
    const result = await cap(repo).closeUnpaidAttempt(ATTEMPT);
    expect(result).toMatchObject({ ok: true, data: { closed: true, attempt: { status: "failed", failure_code: "closed_unpaid" } } });
    expect(mark).toHaveBeenCalledWith({ attemptId: ATTEMPT, status: "confirmation_pending" });
    expect(close).toHaveBeenCalledWith({ attemptId: ATTEMPT, actorUserId: "user-1", actorClientId: null });
  });

  it("records a payment the provider reports instead of closing the attempt", async () => {
    let status: "pending" | "verified" = "pending";
    const commit = vi.fn(async () => {
      status = "verified";
      return { error: null };
    });
    const close = vi.fn();
    const repo = baseRepo({ getAttempt: async () => attempt(status), commitVerification: commit, closeUnpaidAttempt: close });
    const result = await cap(repo, verifiedProvider().factory).closeUnpaidAttempt(ATTEMPT);
    expect(result).toMatchObject({ ok: true, data: { closed: false, attempt: { status: "verified" } } });
    expect(commit).toHaveBeenCalled();
    expect(close).not.toHaveBeenCalled();
  });

  it("closes nothing when the provider cannot be asked", async () => {
    const close = vi.fn();
    const factory = providers();
    const original = factory.forAccount;
    factory.forAccount = async (account) => {
      const built = await original(account);
      return built.ok ? { ...built, provider: { ...built.provider, getTransaction: async () => { throw new Error("down"); } } } : built;
    };
    const repo = baseRepo({ getAttempt: async () => attempt(), closeUnpaidAttempt: close });
    expect(await cap(repo, factory).closeUnpaidAttempt(ATTEMPT)).toMatchObject({ ok: false, status: 502, code: "payments_provider_error" });
    expect(close).not.toHaveBeenCalled();
  });

  it("answers an attempt it closed before as it is, asking no provider", async () => {
    const provider = verifiedProvider();
    const close = vi.fn();
    const repo = baseRepo({ getAttempt: async () => ({ ...attempt("failed"), failure_code: "closed_unpaid" }), closeUnpaidAttempt: close });
    expect(await cap(repo, provider.factory).closeUnpaidAttempt(ATTEMPT)).toMatchObject({ ok: true, data: { closed: true } });
    expect(provider.forAccount).not.toHaveBeenCalled();
    expect(close).not.toHaveBeenCalled();
  });

  it.each(["verified", "failed", "needs_reconciliation", "resolved", "reversed"] as const)(
    "refuses a %s attempt as not open, asking no provider",
    async (status) => {
      const provider = verifiedProvider();
      const repo = baseRepo({ getAttempt: async () => attempt(status) });
      expect(await cap(repo, provider.factory).closeUnpaidAttempt(ATTEMPT)).toMatchObject({ ok: false, status: 409, code: "payments_attempt_not_open" });
      expect(provider.forAccount).not.toHaveBeenCalled();
    }
  );

  it("refuses an attempt with no tracking id, whose outcome must be investigated", async () => {
    const repo = baseRepo({ getAttempt: async () => ({ ...attempt(), provider_tracking_id: null }) });
    expect(await cap(repo).closeUnpaidAttempt(ATTEMPT)).toMatchObject({ ok: false, status: 409, code: "payments_no_tracking" });
  });

  it("refuses another organization's attempt and a missing session", async () => {
    const other = baseRepo({ getAttempt: async () => ({ ...attempt(), org_id: "99999999-9999-9999-9999-999999999999" }) });
    expect(await cap(other).closeUnpaidAttempt(ATTEMPT)).toMatchObject({ ok: false, status: 403 });
    const anonymous = new PaymentsCapability(baseRepo({ getAttempt: async () => attempt() }), { ...scope(), userId: null }, providers(), () => true, (p) => p);
    expect(await anonymous.closeUnpaidAttempt(ATTEMPT)).toMatchObject({ ok: false, status: 401 });
  });

  it.each([
    ["forbidden", "42501", 403, "payments_scope_mismatch"],
    ["attempt_not_open", "P0001", 409, "payments_attempt_not_open"],
    ["unknown_outcome", "P0001", 409, "payments_no_tracking"],
    ["attempt_paid", "P0001", 409, "payments_attempt_paid"],
    ["attempt_not_found", "P0002", 404, "payments_attempt_not_found"],
    [undefined, "XX000", 500, "payments_unavailable"],
  ] as const)("maps the function's %s refusal by its DETAIL, never by message", async (details, code, status, answer) => {
    const repo = baseRepo({
      getAttempt: async () => attempt("confirmation_pending"),
      closeUnpaidAttempt: async () => ({ outcome: null, error: { code, message: "nothing to reconcile", ...(details ? { details } : {}) } }),
    });
    const result = await cap(repo).closeUnpaidAttempt(ATTEMPT);
    expect(result).toMatchObject({ ok: false, status, code: answer });
    expect(JSON.stringify(result)).not.toContain("nothing to reconcile");
  });
});

describe("PaymentsCapability reconcile", () => {
  const RECORD = { action: "record_external", externalAmount: -500, externalReference: "refund", notes: "Completed externally" };
  const named = (typed: string) => ({ ...RECORD, confirmation: { acknowledged: [], typed } });
  const setup = (overrides: Parameters<typeof baseRepo>[0] = {}) => {
    const repo = baseRepo({ getAttempt: async () => attempt("needs_reconciliation"), ...overrides });
    const reconcileAttempt = vi.spyOn(repo, "reconcileAttempt");
    return { cap: new PaymentsCapability(repo, scope(), providers(), () => true, (p) => p), reconcileAttempt };
  };

  it("names the first missing field of a completed adjustment, in the form's order", async () => {
    const { cap, reconcileAttempt } = setup();
    for (const [body, field] of [
      [{ ...RECORD, externalAmount: undefined }, "externalAmount"],
      [{ ...RECORD, externalAmount: undefined, externalReference: "" }, "externalAmount"],
      [{ ...RECORD, externalReference: "  " }, "externalReference"],
      [{ ...RECORD, notes: "" }, "notes"],
    ] as const) {
      expect(await cap.reconcile(ATTEMPT, body)).toMatchObject({ ok: false, status: 400, code: "payments_invalid_action", field });
    }
    expect(reconcileAttempt).not.toHaveBeenCalled();
  });

  it("refuses a completed adjustment without the tenant's name typed, before writing", async () => {
    const { cap, reconcileAttempt } = setup();
    for (const body of [RECORD, named(""), named("   ")]) {
      expect(await cap.reconcile(ATTEMPT, body)).toEqual({
        ok: false,
        status: 428,
        code: "payments_reconcile_name_required",
        message: "Recording a completed adjustment needs the tenant's name typed: use Record completed adjustment.",
      });
    }
    expect(reconcileAttempt).not.toHaveBeenCalled();
  });

  it("refuses another name, and accepts the tenant's name with any spacing", async () => {
    const { cap, reconcileAttempt } = setup();
    expect(await cap.reconcile(ATTEMPT, named("Aaron"))).toEqual({
      ok: false,
      status: 428,
      code: "payments_reconcile_name_mismatch",
      message: "The name typed does not match this bill's tenant.",
    });
    expect(reconcileAttempt).not.toHaveBeenCalled();
    expect((await cap.reconcile(ATTEMPT, named("  Aaron   NFE "))).ok).toBe(true);
    expect(reconcileAttempt).toHaveBeenCalledTimes(1);
  });

  it("compares the name to the bill's tenant as the snapshot splits it", async () => {
    const { cap } = setup({
      loadBillSnapshot: async () => ({ ...(await baseRepo().loadBillSnapshot(LINE_ITEM))!, contactFirstName: "Akello", contactLastName: "Grace Mary" }),
    });
    expect((await cap.reconcile(ATTEMPT, named("Akello Grace Mary"))).ok).toBe(true);
  });

  it("answers 404 when the bill cannot be read, and 500 with fixed copy when reading it fails", async () => {
    expect(await setup({ loadBillSnapshot: async () => null }).cap.reconcile(ATTEMPT, named("Aaron NFE"))).toMatchObject({ ok: false, status: 404 });
    const failed = await setup({
      loadBillSnapshot: async () => {
        throw new Error("Could not load bill");
      },
    }).cap.reconcile(ATTEMPT, named("Aaron NFE"));
    expect(failed).toEqual({ ok: false, status: 500, code: "payments_unavailable", message: "Could not reconcile this attempt right now." });
  });

  it("accepts exact receipts without a name, whatever confirmation is sent", async () => {
    const { cap, reconcileAttempt } = setup();
    expect((await cap.reconcile(ATTEMPT, { action: "accept_exact" })).ok).toBe(true);
    expect((await cap.reconcile(ATTEMPT, { action: "accept_exact", externalAmount: 0, confirmation: { acknowledged: [], typed: "Someone" } })).ok).toBe(true);
    expect(reconcileAttempt).toHaveBeenCalledTimes(2);
    expect(reconcileAttempt).toHaveBeenCalledWith(expect.objectContaining({ action: "accept_exact", externalAmount: 0 }));
  });

  it("refuses an amount on an exact acceptance", async () => {
    const { cap, reconcileAttempt } = setup();
    expect(await cap.reconcile(ATTEMPT, { action: "accept_exact", externalAmount: 5 })).toEqual({
      ok: false,
      status: 400,
      code: "payments_accept_takes_no_amount",
      message: "Accepting exact receipts takes no amount: record a completed adjustment instead.",
      field: "externalAmount",
    });
    expect(reconcileAttempt).not.toHaveBeenCalled();
  });

  it("refuses an attempt that needs no reconciliation with fixed copy", async () => {
    const { cap } = setup({ getAttempt: async () => attempt("verified") });
    expect(await cap.reconcile(ATTEMPT, { action: "accept_exact" })).toMatchObject({ status: 409, message: "This attempt does not need reconciliation." });
  });

  it.each([
    [{ message: "receipts are not exact settlement" }, 409, "payments_not_exact", "The verified receipts do not come to exactly the current bill: record a completed adjustment instead."],
    [{ message: "external collection/refund must exactly reconcile balance and include reference and notes" }, 409, "payments_adjustment_inexact", "The amount must bring the received total to exactly the current bill, with a reference and notes."],
    [{ message: "unknown submission outcome must be investigated with provider" }, 409, "payments_unknown_outcome", "A checkout for this bill has an unknown outcome: investigate its reference with the provider before reconciling."],
    [{ message: "mixed receipt currencies require provider investigation" }, 409, "payments_mixed_currencies", "This bill's receipts are in more than one currency: investigate them with the provider before reconciling."],
    [{ message: "nothing to reconcile" }, 409, "payments_nothing_to_reconcile", "This attempt does not need reconciliation."],
    [{ code: "42501", message: "manager authorization required" }, 403, "payments_scope_mismatch", "Not authorized to act on this organization."],
    [{ code: "XX000", message: "connection reset by peer at 10.0.0.1" }, 500, "payments_unavailable", "Could not reconcile this attempt right now."],
  ])("answers the database's %o with fixed copy", async (error, status, code, message) => {
    const { cap } = setup({ reconcileAttempt: async () => ({ error }) });
    const result = await cap.reconcile(ATTEMPT, named("Aaron NFE"));
    expect(result).toEqual({ ok: false, status, code, message });
    expect(JSON.stringify(result)).not.toContain(error.message);
  });
});

describe("PaymentsCapability checkout start failures", () => {
  function failingProvider(error: unknown): ProviderFactory {
    const factory = providers();
    return {
      testConfiguration: factory.testConfiguration,
      forAccount: async account => {
        const result = await factory.forAccount(account);
        return result.ok
          ? { ...result, provider: { ...result.provider, createCheckout: async () => { throw error; } } }
          : result;
      },
    };
  }
  const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
  const untracked = (createdAt: string) => ({ ...attempt("confirmation_pending"), provider_tracking_id: null, checkout_url: null, created_at: createdAt });

  it("fails the attempt when no order was submitted, so the next tap reserves a fresh one", async () => {
    const repo = baseRepo();
    const mark = vi.spyOn(repo, "markAttemptStatus"); const track = vi.spyOn(repo, "updateAttemptTracking");
    const cap = new PaymentsCapability(repo, scope(), failingProvider(new PaymentError("token refused", "PESAPAL_AUTH_FAILED", 401, undefined, "not_submitted")), () => true, p => p);
    expect(await cap.ensureCheckout(LINE_ITEM)).toMatchObject({ ok: false, status: 503, code: "payments_checkout_unavailable" });
    expect(mark).toHaveBeenCalledWith(expect.objectContaining({ attemptId: ATTEMPT, status: "failed", failureCode: "checkout_not_submitted" }));
    expect(mark).not.toHaveBeenCalledWith(expect.objectContaining({ status: "confirmation_pending" }));
    expect(track).not.toHaveBeenCalled();

    repo.listAttemptsForLineItem = async () => [{ ...attempt("failed"), provider_tracking_id: null, checkout_url: null }];
    const create = vi.spyOn(repo, "createAttempt");
    const retried = await new PaymentsCapability(repo, scope(), providers(), () => true, p => p).ensureCheckout(LINE_ITEM);
    expect(retried).toMatchObject({ ok: true, data: { reused: false, redirectUrl: "https://pay.example/checkout" } });
    expect(create).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["an order request that may have arrived", new PaymentError("timed out", "PESAPAL_UNREACHABLE", 503, undefined, "unknown")],
    ["an unclassified error", new Error("socket hang up")],
  ])("holds %s for confirmation instead of failing it", async (_label, error) => {
    const repo = baseRepo(); const mark = vi.spyOn(repo, "markAttemptStatus");
    const cap = new PaymentsCapability(repo, scope(), failingProvider(error), () => true, p => p);
    expect(await cap.ensureCheckout(LINE_ITEM)).toMatchObject({ ok: false, code: "payments_confirmation_pending" });
    expect(mark).toHaveBeenCalledWith(expect.objectContaining({ status: "confirmation_pending" }));
    expect(mark).not.toHaveBeenCalledWith(expect.objectContaining({ status: "failed" }));
  });

  it("writes the tracking ID on its own before the checkout URL", async () => {
    const repo = baseRepo(); const track = vi.spyOn(repo, "updateAttemptTracking");
    expect((await new PaymentsCapability(repo, scope(), providers(), () => true, p => p).ensureCheckout(LINE_ITEM)).ok).toBe(true);
    expect(track.mock.calls.map(([input]) => input)).toEqual([
      { attemptId: ATTEMPT, providerTrackingId: "TRACK-1", requireOpen: true },
      { attemptId: ATTEMPT, providerTrackingId: "TRACK-1", checkoutUrl: "https://pay.example/checkout", requireOpen: true },
    ]);
  });

  it("retries a failed tracking write once", async () => {
    const repo = baseRepo();
    const track = vi.spyOn(repo, "updateAttemptTracking").mockResolvedValueOnce({ message: "connection reset" });
    expect((await new PaymentsCapability(repo, scope(), providers(), () => true, p => p).ensureCheckout(LINE_ITEM)).ok).toBe(true);
    expect(track).toHaveBeenCalledTimes(3);
  });

  it("keeps the tracking ID when the checkout URL cannot be saved, so the attempt can be refreshed", async () => {
    const repo = baseRepo(); const mark = vi.spyOn(repo, "markAttemptStatus");
    const track = vi.spyOn(repo, "updateAttemptTracking").mockImplementation(async input => (input.checkoutUrl ? { message: "write failed" } : null));
    expect(await new PaymentsCapability(repo, scope(), providers(), () => true, p => p).ensureCheckout(LINE_ITEM)).toMatchObject({ ok: false, code: "payments_confirmation_pending" });
    expect(track).toHaveBeenCalledWith({ attemptId: ATTEMPT, providerTrackingId: "TRACK-1", requireOpen: true });
    expect(track).toHaveBeenCalledTimes(3);
    expect(mark).toHaveBeenCalledWith(expect.objectContaining({ status: "confirmation_pending", failureMessage: "Checkout URL could not be persisted" }));
  });

  it("hands out no checkout URL when the attempt was superseded before the tracking write", async () => {
    const repo = baseRepo(); const mark = vi.spyOn(repo, "markAttemptStatus");
    const track = vi.spyOn(repo, "updateAttemptTracking").mockResolvedValue({ code: ATTEMPT_NOT_OPEN, message: "closed" });
    const result = await new PaymentsCapability(repo, scope(), providers(), () => true, p => p).ensureCheckout(LINE_ITEM);
    expect(result).toMatchObject({ ok: false, status: 409, code: "payments_checkout_superseded" });
    expect(JSON.stringify(result)).not.toContain("pay.example");
    expect(track).toHaveBeenCalledTimes(1);
    expect(track).not.toHaveBeenCalledWith(expect.objectContaining({ checkoutUrl: expect.anything() }));
    expect(mark).not.toHaveBeenCalled();
  });

  it("hands out no checkout URL when the attempt is closed between the tracking and URL writes", async () => {
    const repo = baseRepo(); const mark = vi.spyOn(repo, "markAttemptStatus");
    vi.spyOn(repo, "updateAttemptTracking").mockImplementation(async input =>
      input.checkoutUrl ? { code: ATTEMPT_NOT_OPEN, message: "closed" } : null
    );
    const result = await new PaymentsCapability(repo, scope(), providers(), () => true, p => p).ensureCheckout(LINE_ITEM);
    expect(result).toMatchObject({ ok: false, status: 409, code: "payments_checkout_superseded" });
    expect(JSON.stringify(result)).not.toContain("pay.example");
    expect(mark).not.toHaveBeenCalled();
  });

  it("holds for confirmation without a URL write when the tracking ID cannot be saved", async () => {
    const repo = baseRepo(); const mark = vi.spyOn(repo, "markAttemptStatus");
    const track = vi.spyOn(repo, "updateAttemptTracking").mockRejectedValue(new Error("network"));
    expect(await new PaymentsCapability(repo, scope(), providers(), () => true, p => p).ensureCheckout(LINE_ITEM)).toMatchObject({ ok: false, code: "payments_confirmation_pending" });
    expect(track).toHaveBeenCalledTimes(2);
    expect(track).not.toHaveBeenCalledWith(expect.objectContaining({ checkoutUrl: expect.anything() }));
    expect(mark).toHaveBeenCalledWith(expect.objectContaining({ status: "confirmation_pending", failureMessage: "Checkout tracking ID could not be persisted" }));
  });

  it("supersedes an old attempt that has neither a tracking ID nor a checkout URL", async () => {
    const stale = { ...untracked(minutesAgo(20)), id: "66666666-6666-6666-6666-666666666666" };
    const repo = baseRepo({ listAttemptsForLineItem: async () => [stale] });
    const fail = vi.spyOn(repo, "failUnlinkedAttempt"); const create = vi.spyOn(repo, "createAttempt");
    expect(await new PaymentsCapability(repo, scope(), providers(), () => true, p => p).ensureCheckout(LINE_ITEM)).toMatchObject({ ok: true, data: { reused: false } });
    expect(fail).toHaveBeenCalledWith(expect.objectContaining({ attemptId: stale.id, failureCode: "checkout_superseded" }));
    expect(create).toHaveBeenCalledTimes(1);
  });

  it("keeps blocking such an attempt inside the window", async () => {
    const repo = baseRepo({ listAttemptsForLineItem: async () => [untracked(minutesAgo(5))] });
    const fail = vi.spyOn(repo, "failUnlinkedAttempt"); const create = vi.spyOn(repo, "createAttempt");
    expect(await new PaymentsCapability(repo, scope(), providers(), () => true, p => p).ensureCheckout(LINE_ITEM)).toMatchObject({ ok: false, code: "payments_confirmation_pending" });
    expect(fail).not.toHaveBeenCalled(); expect(create).not.toHaveBeenCalled();
  });

  it("never supersedes an attempt that has a tracking ID", async () => {
    const repo = baseRepo({ listAttemptsForLineItem: async () => [{ ...untracked(minutesAgo(60)), provider_tracking_id: "TRACK-1" }] });
    const fail = vi.spyOn(repo, "failUnlinkedAttempt"); const create = vi.spyOn(repo, "createAttempt");
    expect(await new PaymentsCapability(repo, scope(), providers(), () => true, p => p).ensureCheckout(LINE_ITEM)).toMatchObject({ ok: false, code: "payments_confirmation_pending" });
    expect(fail).not.toHaveBeenCalled(); expect(create).not.toHaveBeenCalled();
  });

  it.each([
    ["the write fails", { failed: false, error: { message: "write failed" } }],
    ["another request linked or closed the attempt first", { failed: false, error: null }],
  ])("does not reserve a new checkout when superseding does not apply because %s", async (_label, outcome) => {
    const repo = baseRepo({ listAttemptsForLineItem: async () => [untracked(minutesAgo(20))], failUnlinkedAttempt: async () => outcome });
    const create = vi.spyOn(repo, "createAttempt");
    expect(await new PaymentsCapability(repo, scope(), providers(), () => true, p => p).ensureCheckout(LINE_ITEM)).toMatchObject({ ok: false, code: "payments_confirmation_pending" });
    expect(create).not.toHaveBeenCalled();
  });
});
