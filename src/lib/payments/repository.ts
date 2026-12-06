/**
 * repository.ts — persistence boundary for the Payments plugin.
 *
 * The Payments capability consumes ONLY these interfaces. The
 * Supabase/PostgREST implementation lives in `infrastructure/`, provider
 * wiring in `compose.ts`. Billing and shared UI never import provider
 * modules directly — see `__tests__/payments-import-boundary.test.ts`.
 */
import type { UserRoleRecord } from "@/lib/types/domain";

export type PaymentsScope = {
  organizationId: string;
  userId: string | null;
  roles: UserRoleRecord[];
  /**
   * The OAuth client the person acts through (`clientIdOf(mgmRequest.caller)`),
   * null for a browser session and the public surfaces. Recorded on the
   * audit rows Payments writes for the person on the service role.
   */
  clientId: string | null;
};

export type PaymentsResult<T> =
  | { ok: true; data: T }
  | {
      ok: false;
      status: 400 | 401 | 403 | 404 | 409 | 422 | 428 | 500 | 502 | 503;
      code: string;
      message: string;
      field?: string;
      reason?: string;
    };

export function paymentsFailure(
  error: Omit<Extract<PaymentsResult<never>, { ok: false }>, "ok">
): Extract<PaymentsResult<never>, { ok: false }> {
  return { ok: false, ...error };
}

/**
 * A database error as the repository passes it on: its SQLSTATE, message
 * and, where the function raised one, its DETAIL, which names a refusal
 * (fn_payment_close_unpaid raises its codes there).
 */
export type RepositoryError = { code?: string; message: string; details?: string };

/** updateAttemptTracking({ requireOpen: true }) found the attempt no longer open. */
export const ATTEMPT_NOT_OPEN = "attempt_not_open";

/**
 * The path of the notification route the provider is told to call
 * (src/app/api/payments/ipn/route.ts). The provider's configuration test
 * registers appUrl(PAYMENT_NOTIFICATION_PATH), and saveMerchantAccount
 * compares an account's stored ipn_url with the same URL to decide whether
 * a send changes it, so both read this one constant. If the route moves,
 * change it here (and the middleware's public paths and the plugin catalog,
 * which name the route itself).
 */
export const PAYMENT_NOTIFICATION_PATH = "/api/payments/ipn";

export type MerchantAccountPublic = {
  id: string;
  org_id: string;
  provider: "pesapal";
  display_name: string;
  sandbox: boolean;
  consumer_key: string;
  base_url: string;
  ipn_id: string | null;
  ipn_url: string | null;
  version: number;
  disabled: boolean;
  last_tested_at: string | null;
  last_test_status: string | null;
  last_test_message: string | null;
  /** Origin: org default or community override. Never includes secrets. */
  origin: "org_default" | "community_override";
  community_id: string | null;
};

export type MerchantAccountSecret = MerchantAccountPublic & {
  secret: string;
};

/**
 * A merchant account as setup reads it (saveMerchantAccount): what decides
 * whether a send changes it. Never the secret.
 */
export type MerchantAccountSetup = {
  id: string;
  version: number;
  is_default: boolean;
  display_name: string;
  sandbox: boolean;
  consumer_key: string;
  ipn_id: string | null;
  ipn_url: string | null;
  disabled: boolean;
  last_test_status: string | null;
};

/** What a provider answers when asked to test candidate credentials (ProviderFactory.testConfiguration). */
export type MerchantConfigurationTest =
  | { ok: true; baseUrl: string; ipnId: string; ipnUrl: string }
  | { ok: false; reason: string; message: string };

/** saveMerchantAccount's input: POST /api/organizations/[id]/payment-accounts's body (SaveMerchantAccountBody in ./schemas.ts). */
export type SaveMerchantAccountInput = {
  displayName?: string;
  consumerKey: string;
  /** Blank or absent keeps the saved account's secret. */
  consumerSecret?: string;
  sandbox: boolean;
  /** Configure a new account, not the organization default. */
  createOverride?: boolean;
  /** The account to configure; absent or blank means the organization default. */
  accountId?: string;
  /**
   * Test the account with the provider and register the notification URL
   * again even when the send changes nothing. An existing account only.
   */
  retest?: boolean;
};

/** setCommunityOverride's input: choose an account (null: none), or clear the override. */
export type CommunityOverrideInput =
  | { action: "set"; merchantAccountId: string | null }
  | { action: "clear" };

export type PaymentReadiness =
  | { state: "disabled"; message: string }
  | { state: "unconfigured"; message: string }
  | { state: "sandbox"; message: string; account: MerchantAccountPublic }
  | { state: "ready"; message: string; account: MerchantAccountPublic }
  | { state: "connection_error"; message: string; account?: MerchantAccountPublic };

export type AttemptStatus =
  | "pending"
  | "confirmation_pending"
  | "verified"
  | "failed"
  | "reversed"
  | "needs_reconciliation"
  | "resolved";

export type PaymentAttempt = {
  id: string;
  org_id: string;
  line_item_id: string;
  community_id: string | null;
  merchant_account_id: string | null;
  merchant_account_version: number;
  amount: number;
  currency: string;
  bill_revision_total: number;
  bill_revision_updated_at: string | null;
  merchant_reference: string;
  provider_tracking_id: string | null;
  provider: "pesapal";
  status: AttemptStatus;
  checkout_url: string | null;
  failure_code: string | null;
  failure_message: string | null;
  created_at: string;
};

export type PaymentReceipt = {
  id: string;
  attempt_id: string;
  amount: number;
  currency: string;
  provider_status: string;
  provider_tracking_id: string | null;
  confirmation_code: string | null;
  payment_method: string | null;
  created_at: string;
};

export type BillSnapshot = {
  lineItemId: string;
  orgId: string;
  communityId: string;
  totalAmount: number;
  currency: string;
  updatedAt: string | null;
  paymentStatus: string;
  periodStatus: "draft" | "closed";
  contactEmail: string | null;
  contactPhone: string | null;
  contactFirstName: string;
  contactLastName: string;
  periodLabel: string;
};

/**
 * The failure code ensureCheckout writes when the provider never accepted a
 * checkout (no order exists there, and the customer is told to retry).
 */
export const CHECKOUT_NOT_SUBMITTED = "checkout_not_submitted";

/**
 * The failure code of an attempt a manager closed unpaid
 * (fn_payment_close_unpaid, 20261206110000): the provider had not reported
 * it paid, and the bill may get a new checkout.
 */
export const CLOSED_UNPAID = "closed_unpaid";

/**
 * An attempt that needs a manager's attention, as listAttention returns it:
 * no amount, reference or provider detail. `reachedProvider` says only
 * whether the provider knows of it (a tracking id was saved, or a receipt
 * recorded), never the id or the receipt.
 */
export type AttentionAttempt = {
  id: string;
  lineItemId: string;
  status: "needs_reconciliation" | "failed";
  failureCode: string | null;
  updatedAt: string;
  /** The community the checkout was reserved for (payment_attempts.community_id); null on attempts older than that column. */
  communityId: string | null;
  reachedProvider: boolean;
};

/** The most attempts listAttention reads at once; `truncated` says when there were more. */
export const MAX_ATTENTION_ATTEMPTS = 500;

export interface PaymentsRepository {
  isPaymentsEnabled(organizationId: string): Promise<boolean>;
  isPesapalEnabled(organizationId: string): Promise<boolean>;
  getLineItemOrganization(
    lineItemId: string
  ): Promise<{ lineItemId: string; orgId: string } | null>;
  loadBillSnapshot(lineItemId: string): Promise<BillSnapshot | null>;
  resolveMerchantAccount(input: {
    orgId: string;
    communityId: string;
  }): Promise<
    | { ok: true; account: MerchantAccountSecret; origin: MerchantAccountPublic["origin"] }
    | { ok: false; code: "unconfigured" | "override_broken" | "disabled"; message: string }
  >;
  loadAttemptAccount(attempt: PaymentAttempt): Promise<MerchantAccountSecret | null>;
  commitVerification(input: {
    attemptId: string; amount: number; currency: string; providerStatus: string;
    trackingId: string; confirmationCode: string | null; paymentMethod: string | null; rawPayload: unknown;
  }): Promise<{ error: RepositoryError | null }>;
  loadMerchantAccountPublic(input: {
    orgId: string;
    communityId: string;
  }): Promise<
    | { ok: true; account: MerchantAccountPublic | null; hasOverride: boolean }
    | { ok: false; code: string; message: string }
  >;
  findActiveAttempt(input: {
    lineItemId: string;
    amount: number;
    currency: string;
  }): Promise<PaymentAttempt | null>;
  findBlockedAttempt(lineItemId: string): Promise<PaymentAttempt | null>;
  createAttempt(input: {
    orgId: string;
    lineItemId: string;
    communityId: string;
    merchantAccountId: string;
    merchantAccountVersion: number;
    amount: number;
    currency: string;
    billRevisionTotal: number;
    billRevisionUpdatedAt: string | null;
    merchantReference: string;
  }): Promise<{ attempt: PaymentAttempt | null; error: RepositoryError | null }>;
  updateAttemptTracking(input: {
    attemptId: string;
    providerTrackingId: string;
    /** Omitted: leave the stored checkout URL unchanged. */
    checkoutUrl?: string;
    status?: AttemptStatus;
    /**
     * Write only while the attempt is still open (pending or
     * confirmation_pending). When it is not — another request superseded
     * it, or it settled — nothing is written and the error carries code
     * ATTEMPT_NOT_OPEN, so the caller knows the attempt is no longer its own.
     */
    requireOpen?: boolean;
  }): Promise<RepositoryError | null>;
  /** Changes the status of an open attempt only; a closed one is left as it is. */
  markAttemptStatus(input: {
    attemptId: string;
    status: AttemptStatus;
    failureCode?: string | null;
    failureMessage?: string | null;
  }): Promise<RepositoryError | null>;
  /**
   * Marks an attempt failed only while it is still open and still has
   * neither a tracking ID nor a checkout URL, in one conditional update.
   * `failed` is false when the row no longer matches, because another
   * request linked or closed it in the meantime.
   */
  failUnlinkedAttempt(input: {
    attemptId: string;
    failureCode: string;
    failureMessage: string;
  }): Promise<{ failed: boolean; error: RepositoryError | null }>;
  getAttempt(attemptId: string): Promise<PaymentAttempt | null>;
  listAttemptsForLineItem(lineItemId: string): Promise<PaymentAttempt[]>;
  /**
   * The organization's attempts in `status`, most recently changed first,
   * changed at or after `since` when given, without those whose failure
   * code is in `exceptFailureCodes`, or only those whose failure code is
   * `onlyFailureCode`, at most `limit`; throws when the read fails, as
   * listAttemptsForLineItem does.
   */
  listAttentionAttempts(input: {
    orgId: string;
    status: AttentionAttempt["status"];
    since?: string;
    /** Left out; an attempt with no failure code is kept. */
    exceptFailureCodes?: readonly string[];
    onlyFailureCode?: string;
    limit: number;
  }): Promise<AttentionAttempt[]>;
  recordReceipt(input: {
    orgId: string;
    attemptId: string;
    amount: number;
    currency: string;
    providerStatus: string;
    providerTrackingId: string | null;
    confirmationCode: string | null;
    paymentMethod: string | null;
    rawPayload: unknown;
  }): Promise<{ created: boolean; error: RepositoryError | null }>;
  listExternalAdjustments(lineItemId: string): Promise<{ amount: number; reference: string | null; notes: string | null; at: string }[]>;
  /** The attempt's receipts, oldest first; throws when the read fails, as listAttemptsForLineItem does. */
  listReceiptsForAttempt(attemptId: string): Promise<PaymentReceipt[]>;
  upsertNotification(input: {
    orgId: string | null;
    provider: "pesapal";
    trackingId: string;
    merchantReference: string;
    rawPayload: unknown;
  }): Promise<{ id: string; error: RepositoryError | null }>;
  markNotification(input: {
    id: string;
    status: "processed" | "failed";
    lastError?: string | null;
    processedAttemptId?: string | null;
    retryInSeconds?: number | null;
  }): Promise<RepositoryError | null>;
  dueNotifications(limit: number): Promise<
    { id: string; tracking_id: string; merchant_reference: string; attempt_count: number; raw_payload: unknown }[]
  >;
  findAttemptByReference(merchantReference: string): Promise<PaymentAttempt | null>;
  findAttemptByTracking(trackingId: string): Promise<PaymentAttempt | null>;
  applyBillPayment(input: {
    lineItemId: string;
    toStatus: "paid" | "failed" | "refunded";
    rawPayload: unknown;
    actorRef: string;
  }): Promise<{ error: RepositoryError | null }>;
  /**
   * One merchant account of the organization, read on the caller's own
   * client: by id, or the organization default.
   */
  findSetupAccount(
    input: { orgId: string; accountId: string } | { orgId: string; isDefault: true }
  ): Promise<{ account: MerchantAccountSetup | null; error: RepositoryError | null }>;
  /** The organization's accounts that are not its default, with this consumer key and environment; `error` when they could not be read. */
  findOverrideAccounts(input: {
    orgId: string;
    consumerKey: string;
    sandbox: boolean;
  }): Promise<{ accounts: MerchantAccountSetup[]; error: RepositoryError | null }>;
  /** A saved account's secret, after the caller's own client has read the account; null when it cannot. */
  readSetupSecret(accountId: string): Promise<string | null>;
  /**
   * Encrypts the secret and saves the tested account (fn_payment_save_account),
   * creating it when `accountId` is null. A version other than
   * `expectedVersion` refuses the save. `error.code` is "encrypt_failed"
   * when the secret could not be encrypted.
   */
  saveMerchantAccount(input: {
    accountId: string | null;
    expectedVersion: number | null;
    orgId: string;
    displayName: string;
    isDefault: boolean;
    sandbox: boolean;
    consumerKey: string;
    secret: string;
    baseUrl: string;
    ipnId: string;
    ipnUrl: string;
  }): Promise<{ id: string | null; error: RepositoryError | null }>;
  /** The community's organization, read on the caller's own client; null when it cannot see it. Throws when the read fails. */
  getCommunityOrganization(communityId: string): Promise<string | null>;
  /** The merchant account's organization, read on the caller's own client; null when it cannot see it. Throws when the read fails. */
  getMerchantAccountOrganization(accountId: string): Promise<string | null>;
  /** The community's override, or null when it has none. Throws when the read fails. */
  getCommunityOverride(communityId: string): Promise<{ merchantAccountId: string | null } | null>;
  saveCommunityOverride(input: {
    orgId: string;
    communityId: string;
    merchantAccountId: string | null;
  }): Promise<RepositoryError | null>;
  clearCommunityOverride(communityId: string): Promise<RepositoryError | null>;
  reconcileAttempt(input: {
    attemptId: string;
    action: "accept_exact" | "record_external";
    externalAmount?: number;
    externalReference?: string | null;
    notes?: string | null;
    actorUserId: string;
    /** Recorded on the payment event as actor_client_id; null for a browser session. */
    actorClientId: string | null;
  }): Promise<{ error: RepositoryError | null }>;
  /**
   * Closes an open attempt unpaid (fn_payment_close_unpaid): `closed`, or
   * `already_closed` for one it closed before. Refusals come back as the
   * error, with the function's DETAIL code in `details`.
   */
  closeUnpaidAttempt(input: {
    attemptId: string;
    actorUserId: string;
    /** Recorded in the attempt's resolve notes; null for a browser session. */
    actorClientId: string | null;
  }): Promise<{ outcome: "closed" | "already_closed" | null; error: RepositoryError | null }>;
}

export interface ProviderFactory {
  /**
   * Tests candidate credentials with the provider and registers MGM's
   * notification URL there, before anything is saved. Creates no checkout.
   */
  testConfiguration(input: {
    provider: MerchantAccountPublic["provider"];
    consumerKey: string;
    consumerSecret: string;
    sandbox: boolean;
  }): Promise<MerchantConfigurationTest>;
  forAccount(
    account: MerchantAccountSecret
  ): Promise<
    | { ok: true; provider: import("./providers/types").PaymentProviderClient }
    | { ok: false; code: string; message: string }
  >;
}

export interface PaymentsCapabilityContract {
  getReadiness(communityId: string): Promise<PaymentsResult<PaymentReadiness>>;
  stablePaymentLink(lineItemId: string): Promise<PaymentsResult<{ url: string }>>;
  ensureCheckout(
    lineItemId: string,
    input?: { callbackUrl?: string; force?: boolean }
  ): Promise<
    PaymentsResult<{
      redirectUrl: string;
      attempt: PaymentAttempt;
      reused: boolean;
    }>
  >;
  refreshPaymentStatus(
    attemptId: string
  ): Promise<PaymentsResult<{ attempt: PaymentAttempt; receipts: PaymentReceipt[] }>>;
  /**
   * Closes an open attempt the provider has not reported paid
   * (POST /api/payments/attempts/[id]/close). `closed` is false when asking
   * the provider settled it instead (it reported the attempt paid or
   * failed).
   */
  closeUnpaidAttempt(
    attemptId: string
  ): Promise<PaymentsResult<{ attempt: PaymentAttempt; receipts: PaymentReceipt[]; closed: boolean }>>;
  handleNotification(
    raw: unknown,
    input?: { orgId?: string | null }
  ): Promise<PaymentsResult<{ processed: boolean; attemptId: string | null }>>;
  reconcile(
    attemptId: string,
    input: unknown
  ): Promise<PaymentsResult<{ attempt: PaymentAttempt }>>;
  /**
   * Tests and saves a merchant account (POST
   * /api/organizations/[id]/payment-accounts). A send that changes nothing
   * the account holds asks no provider and saves nothing: `changed` false.
   */
  saveMerchantAccount(
    input: SaveMerchantAccountInput
  ): Promise<PaymentsResult<{ accountId: string; changed: boolean; message: string }>>;
  /**
   * Chooses the merchant account a community uses, or clears its choice so
   * it inherits the organization default (PUT and DELETE
   * /api/communities/[id]/payment/override). Asks no provider. A choice
   * already in place writes nothing: `changed` false.
   */
  setCommunityOverride(
    communityId: string,
    input: CommunityOverrideInput
  ): Promise<PaymentsResult<{ changed: boolean }>>;
  listHistory(
    lineItemId: string
  ): Promise<PaymentsResult<{ attempts: PaymentAttempt[]; receipts: PaymentReceipt[]; currentTotal: number; currency: string; received: number; difference: number }>>;
  /**
   * The organization's attempts that need a manager: `{ status:
   * "needs_reconciliation" }`, or `{ status: "failed", since }` for failures
   * changed since an instant, leaving out the failures MGM records for its
   * own bookkeeping (a checkout replaced by a newer one, or never
   * submitted). `{ status: "failed", since, failureCode:
   * CHECKOUT_NOT_SUBMITTED }` lists only the checkouts the provider never
   * accepted, which say nothing about one bill but, repeated, about the
   * payment account. Most recently changed first, at most
   * MAX_ATTENTION_ATTEMPTS.
   */
  listAttention(
    input: unknown
  ): Promise<PaymentsResult<{ attempts: AttentionAttempt[]; truncated: boolean }>>;
}
