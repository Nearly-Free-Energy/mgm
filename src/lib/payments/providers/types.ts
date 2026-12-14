/**
 * providers/types.ts — provider-neutral contracts for the Payments capability.
 *
 * Payments owns checkout attempts, reconciliation and audit history; each
 * provider plugin (Pesapal first) supplies an implementation of
 * `PaymentProviderClient`. Billing and shared UI consume only these contracts
 * — never provider credentials, API types, or status mappings.
 */

export type PaymentProviderKind = "pesapal";

/**
 * The provider name of a synthetic payment provider, the only kind that may
 * collect for a bill built from synthetic readings (ADR-005, #506). None is
 * registered yet, and payment_merchant_accounts admits 'pesapal' only, so a
 * synthetic bill cannot be paid online at all today. The database holds the
 * same rule (trg_payment_attempt_synthetic_guard, 20261214120000); if this
 * name changes, change it there in a new migration.
 */
export const SYNTHETIC_PAYMENT_PROVIDER = "synthetic";

/**
 * Whether a merchant account of `provider` may collect for a bill: any for
 * a real bill, only the synthetic provider for a synthetic one.
 */
export function providerMayCollect(bill: { synthetic: boolean }, provider: string): boolean {
  return !bill.synthetic || provider === SYNTHETIC_PAYMENT_PROVIDER;
}

export interface ContactDetails {
  email?: string;
  phone?: string;
  firstName?: string;
  lastName?: string;
}

export interface CheckoutRequest {
  merchantReference: string;
  amount: number;
  currency: string;
  description: string;
  callbackUrl: string;
  contact: ContactDetails;
}

export interface CheckoutResult {
  redirectUrl: string;
  providerTrackingId: string;
  merchantReference: string;
}

export type VerifiedProviderStatus =
  | "completed"
  | "failed"
  | "reversed"
  | "pending"
  | "unknown";

export interface TransactionSnapshot {
  /** Identity of the authenticated provider lookup, never a redirect claim. */
  trackingId: string;
  status: VerifiedProviderStatus;
  amount?: number;
  currency?: string;
  paymentMethod?: string;
  confirmationCode?: string;
  merchantReference?: string;
  raw: unknown;
}

export interface NotificationEnvelope {
  trackingId: string;
  merchantReference: string;
  raw: unknown;
}

export interface ConnectionTestResult {
  ok: boolean;
  reason: string;
  message: string;
}

/**
 * Whether a failed provider request could have created an order:
 * `not_submitted` when the order request was never sent or the provider
 * answered without creating one, `unknown` when it may have arrived and no
 * usable answer came back. Providers set it on the error `createCheckout`
 * throws (`PaymentError.submission`).
 */
export type CheckoutSubmission = "not_submitted" | "unknown";

/**
 * True only when the error says no order was created. Errors without the
 * field read as `unknown`, so an unclassified failure keeps the cautious
 * confirmation-pending path.
 */
export function checkoutWasNotSubmitted(err: unknown): boolean {
  return (
    typeof err === "object" &&
    err !== null &&
    (err as { submission?: unknown }).submission === "not_submitted"
  );
}

export interface PaymentProviderClient {
  readonly provider: PaymentProviderKind;
  testConnection(): Promise<ConnectionTestResult>;
  createCheckout(request: CheckoutRequest): Promise<CheckoutResult>;
  getTransaction(trackingId: string): Promise<TransactionSnapshot>;
  parseNotification(raw: unknown): NotificationEnvelope | null;
}

/** Map a provider snapshot to the Payments attempt outcome. */
export function snapshotToAttemptOutcome(
  status: VerifiedProviderStatus
): "paid" | "failed" | "refunded" | null {
  switch (status) {
    case "completed":
      return "paid";
    case "failed":
      return "failed";
    case "reversed":
      return "refunded";
    default:
      return null;
  }
}
