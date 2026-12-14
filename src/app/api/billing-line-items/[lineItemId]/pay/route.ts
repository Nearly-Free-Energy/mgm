/**
 * GET  /api/billing-line-items/[lineItemId]/pay  — the bill and a Pay button
 * POST /api/billing-line-items/[lineItemId]/pay  — Pay: start or reuse the checkout
 *
 * Public, stable payment link embedded in the consumer-facing PDF invoice
 * (#202 / D6) and copied from the period's payment links page. The tenant
 * opens it from WhatsApp or email; the short `/p/<slug>` form (#223)
 * resolves to it with a 302. Until #219 the GET started the checkout and
 * redirected straight to it; chat and email apps fetch a pasted link to
 * build a preview, so a preview could start a checkout. Now the GET only
 * shows the bill, and the checkout starts when the tenant presses Pay,
 * which posts the page's form back here. The link itself is unchanged, so
 * links already sent keep working: they open the page.
 *
 *   - NO session auth (the line-item ID is the access token; UUID v4 entropy
 *     + per-IP rate limits defend against scraping).
 *   - Service-role Supabase client (RLS bypassed by design).
 *   - Per-IP sliding-window limits, per Vercel instance, not cluster-wide
 *     (src/lib/payments/payment-link-limits.ts): 10 presses of Pay a minute,
 *     in the shared store as before #219, and 30 page views a minute in a
 *     store of their own, so views never use up the presses. A coordinated
 *     attacker across instances bypasses them; a future ticket can swap in
 *     Upstash / Vercel KV when abuse signal appears. Only allowed requests
 *     count toward a window: a refused one is not recorded, so pressing Try
 *     again on the 429 page cannot lengthen the wait. A replacement limiter
 *     must keep that, or the page's promise breaks;
 *     `src/lib/rate-limit/__tests__/in-memory.test.ts` pins it.
 *
 * GET — what anyone holding the link sees, signed in or not: the amount,
 * its currency and "Utility bill for <period>", as the provider's checkout
 * already shows, and a Pay button. No tenant, unit, meter, address or
 * organization (src/lib/payments/payment-link-bill.ts). The page is shown
 * for any bill that exists, paid or not and whether or not online payment
 * is on; pressing Pay gets the refusal the bill's state calls for.
 *
 *   | Condition                    | Status | Body                                 |
 *   |------------------------------|--------|--------------------------------------|
 *   | The bill exists              | 200    | HTML: the bill and a Pay button      |
 *   | Malformed line-item id       | 400    | HTML "isn't valid"                   |
 *   | Rate-limit exceeded          | 429    | HTML "Too many tries" + Retry-After  |
 *   | Line item not found          | 404    | HTML "not available"                 |
 *   | The bill could not be read   | 502    | HTML "could not be retrieved"        |
 *
 * The page's policy lets its form post here and the answer send the
 * browser on to the provider's checkout (CHECKOUT_ORIGINS), and its
 * referrer goes to this site only, so the post carries its Origin past
 * middleware's own-pages check (formPageSecurityHeaders).
 *
 * POST — Pay. The Payments capability's `ensureCheckout`
 * (`composePaymentsPublic`) starts a checkout or reuses the open one, and
 * the answer is a 303 to it. It is the route file's only capability call,
 * and it refuses while Payments or Pesapal is off, which is how the route
 * surface test counts this write as gated (route-surface.test.ts).
 *
 *   | Condition                                              | Status      | Body                                 |
 *   |--------------------------------------------------------|-------------|--------------------------------------|
 *   | Happy path                                             | 303         | Redirect to the checkout URL         |
 *   | Malformed line-item id                                 | 400         | HTML "isn't valid"                   |
 *   | Rate-limit exceeded                                    | 429         | HTML "Too many tries" + Retry-After  |
 *   | Line item not found (or PESAPAL_LINE_ITEM_NOT_FOUND)   | 404         | HTML "not available"                 |
 *   | Payments cannot be composed for the organization       | as returned | HTML "Please contact your operator"  |
 *   | Online payment off or no account (ONLINE_PAYMENT_OFF)  | 409         | HTML "pay the usual way"             |
 *   | Any other checkout refusal                             | as returned | HTML "cannot accept another checkout"|
 *   | Community has no payment provider (PAYMENT_NOT_CONFIG) | 409         | HTML "not configured"                |
 *   | Checkout URL not on a CHECKOUT_ORIGINS origin          | 502         | HTML "could not be retrieved"        |
 *   | Any other error (Pesapal upstream / auth / etc)        | 502         | HTML "could not be retrieved"        |
 *
 * The 303 makes the browser GET the checkout, whatever the method of the
 * request it answers, and carries `Referrer-Policy: no-referrer`, so the
 * provider is not told the link.
 *
 * The HTML pages come from src/lib/public-html/payment-link.ts, in the
 * language the request's Accept-Language picks, with the frame's security
 * headers, Content-Language and Vary. This file chooses each status and the
 * Retry-After; every response is `Cache-Control: no-store`.
 * `__tests__/responses.test.ts` pins all of it.
 *
 *   "Soft-deleted" is NOT a case — `billing_line_items` has no soft-delete
 *   column (verified at 00001_schema.sql:237-248). Hard-deletes cascade from
 *   `billing_periods.ON DELETE CASCADE` and surface here as 404.
 *
 * Audit logging: each request writes a structured line,
 * `payment.pay_page` for the GET and `payment.pay_redirect` for the POST,
 * via `scrubSecretValues(payload, { extra: [redirectUrl].filter(Boolean) })`
 * so the persisted Pesapal URL never lands in stdout. The line holds the
 * truncated IP, line_item_id, and outcome (the status). An unknown bill on
 * the POST, payments that cannot be composed and a checkout refusal write
 * no line, as before #219.
 */

import { NextRequest, NextResponse } from "next/server";

import { PaymentError } from "@/lib/payments";
import { CHECKOUT_ORIGINS, isCheckoutUrl } from "@/lib/payments/checkout-origins";
import { composePaymentsPublic } from "@/lib/payments/compose";
import { loadPaymentLinkBill } from "@/lib/payments/payment-link-bill";
import {
  PAY_PAGE_VIEWS_PER_WINDOW,
  PAY_PRESSES_PER_WINDOW,
  PAYMENT_LINK_WINDOW_MS,
  payPageViews,
} from "@/lib/payments/payment-link-limits";
import { resolveOrgForLineItem } from "@/lib/payments/resolve-org";
import { createServiceClient } from "@/lib/supabase/service";
import { scrubSecretValues } from "@/lib/logging/scrub-secrets";
import { checkRateLimit, type RateLimitResult } from "@/lib/rate-limit/in-memory";
import {
  payPageResponse,
  paymentLinkResponse,
  wholeSecondsToWait,
  type PaymentLinkNotice,
} from "@/lib/public-html/payment-link";

/**
 * Seconds this function may run. Declared rather than left to the hosting
 * default so the Pesapal client's per-request timeout
 * (`PESAPAL_REQUEST_TIMEOUT_MS`, two requests per checkout) and the window
 * after which an unpayable attempt is superseded
 * (`UNPAYABLE_ATTEMPT_WINDOW_MS`) can be sized against it. Changing it means
 * revisiting both.
 */
export const maxDuration = 30;

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Checkout refusals that mean the tenant cannot pay this bill online at
 * all, so the page tells them to pay their operator the usual way. The codes
 * are the plugin gate's and the merchant-account resolution's in
 * `ensureCheckout` (src/lib/payments/capability.ts); if a code there is
 * renamed or a new "off" state is added, update this list and its copy in
 * `__tests__/responses.test.ts`, which fails when one of these codes no
 * longer appears in capability.ts.
 */
const ONLINE_PAYMENT_OFF: ReadonlySet<string> = new Set([
  "payments_disabled",
  "pesapal_disabled",
  "payments_not_configured",
  "payments_account_disabled",
  // A bill built from synthetic readings, which no real provider may collect
  // for (ADR-005, #506).
  "payments_synthetic_bill",
]);

type PayEvent = "payment.pay_page" | "payment.pay_redirect";

/** The link's path; the id has passed the UUID check, so it is a path on this site. */
const payPath = (lineItemId: string) => `/api/billing-line-items/${lineItemId}/pay`;

/** A malformed id (400) or the limit reached (429), with its audit line, or null to go on. */
function refuseEarly(
  event: PayEvent,
  lineItemId: string,
  ipFull: string,
  startedAt: number,
  acceptLanguage: string | null,
  limit: (ip: string) => RateLimitResult,
): Response | null {
  const ipTruncated = truncateIp(ipFull);
  if (!UUID_RE.test(lineItemId)) {
    logPayEvent(event, { lineItemId, ipTruncated, outcome: "400", durationMs: Date.now() - startedAt });
    return paymentLinkResponse(400, acceptLanguage, { notice: "invalidLink" });
  }
  const rl = limit(ipFull);
  if (rl.ok) return null;
  logPayEvent(event, { lineItemId, ipTruncated, outcome: "429", durationMs: Date.now() - startedAt });
  // Whole seconds and at least 1, so Retry-After is always a valid
  // positive integer and the page's wait matches it.
  const retryAfter = wholeSecondsToWait(rl.retryAfter, PAYMENT_LINK_WINDOW_MS / 1000);
  return paymentLinkResponse(
    429,
    acceptLanguage,
    // Try again opens the page, from which the tenant presses Pay again.
    { notice: "tooManyTries", retryAfterSeconds: retryAfter, tryAgainHref: payPath(lineItemId) },
    { "Retry-After": String(retryAfter) },
  );
}

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ lineItemId: string }> },
): Promise<Response> {
  const startedAt = Date.now();
  const { lineItemId } = await params;
  const ipFull = readClientIp(request);
  const ipTruncated = truncateIp(ipFull);
  const acceptLanguage = request.headers.get("accept-language");

  const early = refuseEarly("payment.pay_page", lineItemId, ipFull, startedAt, acceptLanguage, (ip) =>
    payPageViews.check(ip, PAY_PAGE_VIEWS_PER_WINDOW, PAYMENT_LINK_WINDOW_MS),
  );
  if (early) return early;

  let bill;
  try {
    bill = await loadPaymentLinkBill(createServiceClient(), lineItemId);
  } catch {
    console.warn(
      JSON.stringify({
        event: "payment.pay_page.error",
        line_item_id: lineItemId,
        ip_truncated: ipTruncated,
        at: new Date().toISOString(),
      }),
    );
    logPayEvent("payment.pay_page", { lineItemId, ipTruncated, outcome: "502", durationMs: Date.now() - startedAt });
    return paymentLinkResponse(502, acceptLanguage, { notice: "linkUnavailable" });
  }
  if (!bill) {
    logPayEvent("payment.pay_page", { lineItemId, ipTruncated, outcome: "404", durationMs: Date.now() - startedAt });
    return paymentLinkResponse(404, acceptLanguage, { notice: "billNotFound" });
  }

  logPayEvent("payment.pay_page", { lineItemId, ipTruncated, outcome: "200", durationMs: Date.now() - startedAt });
  return payPageResponse(acceptLanguage, { bill, payPath: payPath(lineItemId) }, CHECKOUT_ORIGINS);
}

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ lineItemId: string }> },
): Promise<Response> {
  const startedAt = Date.now();
  const { lineItemId } = await params;
  const ipFull = readClientIp(request);
  const acceptLanguage = request.headers.get("accept-language");

  const early = refuseEarly("payment.pay_redirect", lineItemId, ipFull, startedAt, acceptLanguage, (ip) =>
    checkRateLimit(ip, PAY_PRESSES_PER_WINDOW, PAYMENT_LINK_WINDOW_MS),
  );
  if (early) return early;

  const supabase = createServiceClient();
  let result;
  try {
    const orgScope = await resolveOrgForLineItem(supabase, lineItemId);
    if (!orgScope) return paymentLinkResponse(404, acceptLanguage, { notice: "billNotFound" });
    const composed = await composePaymentsPublic({ supabase, organizationId: orgScope.orgId });
    if (!composed.ok) return paymentLinkResponse(composed.status, acceptLanguage, { notice: "paymentUnavailable" });
    try {
      const checkout = await composed.data.payments.ensureCheckout(lineItemId);
      if (!checkout.ok) {
        const notice = ONLINE_PAYMENT_OFF.has(checkout.code) ? "onlinePaymentOff" : "checkoutRefused";
        return paymentLinkResponse(checkout.status, acceptLanguage, { notice });
      }
      result = { redirectUrl: checkout.data.redirectUrl };
    } finally { await composed.data.dispose(); }
  } catch (err) {
    return handleError(err, { lineItemId, ipTruncated: truncateIp(ipFull), startedAt, acceptLanguage });
  }

  // The page's form-action policy allows only these origins, and a browser
  // that checks the redirect would stop on a blank refusal; this says why.
  if (!isCheckoutUrl(result.redirectUrl)) {
    console.warn(
      JSON.stringify({
        event: "payment.pay_redirect.error",
        line_item_id: lineItemId,
        ip_truncated: truncateIp(ipFull),
        err_code: "checkout_origin_unlisted",
        err_message: "The checkout URL is on no origin in CHECKOUT_ORIGINS.",
        at: new Date().toISOString(),
      }),
    );
    logPayEvent("payment.pay_redirect", {
      lineItemId,
      ipTruncated: truncateIp(ipFull),
      outcome: "502",
      durationMs: Date.now() - startedAt,
      redirectUrl: result.redirectUrl,
    });
    return paymentLinkResponse(502, acceptLanguage, { notice: "linkUnavailable" });
  }

  logPayEvent("payment.pay_redirect", {
    lineItemId,
    ipTruncated: truncateIp(ipFull),
    outcome: "303",
    durationMs: Date.now() - startedAt,
    redirectUrl: result.redirectUrl,
  });

  // 303 with no-store so the URL never gets cached by intermediate proxies
  // or the browser. Pesapal session URLs are sensitive even in our "stable
  // link" model — the *MGM* URL is stable; the *Pesapal* URL it resolves
  // to is one-shot-ish.
  return NextResponse.redirect(result.redirectUrl, {
    status: 303,
    headers: {
      "Cache-Control": "no-store",
      "Referrer-Policy": "no-referrer",
    },
  });
}

// ─── error mapping ──────────────────────────────────────────────────────────

function handleError(
  err: unknown,
  ctx: {
    lineItemId: string;
    ipTruncated: string;
    startedAt: number;
    acceptLanguage: string | null;
  },
): Response {
  const isPaymentErr = err instanceof PaymentError;
  let status = 502;
  let notice: PaymentLinkNotice = "linkUnavailable";

  if (isPaymentErr) {
    if (err.code === "PESAPAL_LINE_ITEM_NOT_FOUND") {
      status = 404;
      notice = "billNotFound";
    } else if (err.code === "PAYMENT_NOT_CONFIGURED") {
      status = 409;
      notice = "notConfigured";
    }
    // Every other PaymentError code falls through to the 502 default
    // ("upstream failed"). We deliberately do NOT surface 403 / 503 / 400
    // mappings here, as an operator-facing route would — public callers get
    // the same opaque "couldn't retrieve" page regardless of the upstream
    // error class. The scrubbed log captures the actual code.
  }

  // Server-side logging — keep error.code visible for operators but never
  // leak the message body to the public response.
  console.warn(
    JSON.stringify({
      event: "payment.pay_redirect.error",
      line_item_id: ctx.lineItemId,
      ip_truncated: ctx.ipTruncated,
      err_code: isPaymentErr ? err.code : "unknown",
      err_message: isPaymentErr ? err.message : "(non-PaymentError)",
      at: new Date().toISOString(),
    }),
  );

  logPayEvent("payment.pay_redirect", {
    lineItemId: ctx.lineItemId,
    ipTruncated: ctx.ipTruncated,
    outcome: String(status),
    durationMs: Date.now() - ctx.startedAt,
  });

  return paymentLinkResponse(status, ctx.acceptLanguage, { notice });
}

// ─── helpers ────────────────────────────────────────────────────────────────

/**
 * Read client IP from headers. Next.js 16's NextRequest does NOT expose `.ip`
 * (verified at node_modules/next/dist/server/web/spec-extension/request.d.ts).
 * Read x-forwarded-for, then x-real-ip, then fall back to the literal
 * 'unknown'.
 */
function readClientIp(request: NextRequest): string {
  const xff = request.headers.get("x-forwarded-for");
  if (xff) {
    // First comma-separated hop is the client.
    const first = xff.split(",")[0]?.trim();
    if (first) return first;
  }
  const xri = request.headers.get("x-real-ip");
  if (xri) return xri.trim();
  return "unknown";
}

/**
 * Truncate IPv4 to /24 (zero last octet) and IPv6 to /48 for the audit log.
 * The rate-limit key uses the full IP — only the audit log gets the
 * truncated form.
 */
function truncateIp(ip: string): string {
  if (!ip || ip === "unknown") return "unknown";
  // IPv4: a.b.c.d → a.b.c.0
  if (/^\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(ip)) {
    const parts = ip.split(".");
    return `${parts[0]}.${parts[1]}.${parts[2]}.0`;
  }
  // IPv6: keep first 3 hextets (≈ /48) and zero the rest.
  if (ip.includes(":")) {
    // Normalize :: by splitting carefully; we just want a coarse /48 form.
    const parts = ip.split(":");
    const head = parts.slice(0, 3).join(":");
    return `${head}::/48`;
  }
  return ip;
}

function logPayEvent(
  event: PayEvent,
  args: {
    lineItemId: string;
    ipTruncated: string;
    outcome: string;
    durationMs: number;
    redirectUrl?: string;
  },
): void {
  const payload = {
    event,
    line_item_id: args.lineItemId,
    ip_truncated: args.ipTruncated,
    outcome: args.outcome,
    duration_ms: args.durationMs,
    at: new Date().toISOString(),
  };
  const scrubbed = scrubSecretValues(payload, {
    extra: args.redirectUrl ? [args.redirectUrl] : [],
  });
  console.info(JSON.stringify(scrubbed));
}
