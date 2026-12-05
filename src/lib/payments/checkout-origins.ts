/**
 * The origins a payment provider serves its hosted checkout from: where the
 * payment link sends a tenant after they press Pay. The link's page names
 * them in its form-action policy, because a browser checks the redirect
 * that follows the form against it, and the link sends a tenant on only to
 * a checkout URL on one of them.
 *
 * Pesapal's checkout is on the host of its API, live and sandbox
 * (PESAPAL_BASE_URL_PROD and PESAPAL_BASE_URL_SANDBOX in
 * src/lib/payments/providers/pesapal/provider.ts);
 * `__tests__/checkout-origins.test.ts` fails while this list and those
 * hosts differ. Wrong once a second provider is added, or Pesapal serves its
 * checkout from another host: add that origin here, or every tenant's Pay
 * ends on the "could not be retrieved" page.
 */
export const CHECKOUT_ORIGINS: readonly string[] = Object.freeze([
  "https://pay.pesapal.com",
  "https://cybqa.pesapal.com",
]);

/** Whether `url` is an https URL on one of CHECKOUT_ORIGINS. */
export function isCheckoutUrl(url: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  return parsed.protocol === "https:" && CHECKOUT_ORIGINS.includes(parsed.origin);
}
