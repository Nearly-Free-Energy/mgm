import { createRateLimiter } from "@/lib/rate-limit/in-memory";

/**
 * The payment link's two per-address limits
 * (src/app/api/billing-line-items/[lineItemId]/pay/route.ts), each over a
 * sliding minute, per process.
 *
 * Starting a checkout (the POST) keeps the link's original 10 a minute in
 * the shared default store (`checkRateLimit`). Showing the page (the GET)
 * is counted in a store of its own, at a higher limit, so a chat app's
 * preview fetches or a tenant reloading the page never use up the presses
 * of Pay from that address: on mobile data many phones share one. The page
 * reads three rows and contacts no provider, so a looser limit costs little.
 */
export const PAY_PRESSES_PER_WINDOW = 10;
export const PAY_PAGE_VIEWS_PER_WINDOW = 30;
export const PAYMENT_LINK_WINDOW_MS = 60_000;

/** The page views' own store. */
export const payPageViews = createRateLimiter();
