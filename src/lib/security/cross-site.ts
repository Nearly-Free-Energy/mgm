import "server-only";
import { getAppOrigin } from "@/lib/config/app-url";

/**
 * Whether a browser says `request` was sent from a page of another site or
 * origin: Sec-Fetch-Site present and neither `same-origin` nor `none` (the
 * person typed the address or used a bookmark), or, where a browser sends no
 * Sec-Fetch-Site, an Origin that is neither the request's own nor
 * MGM_APP_URL's.
 *
 * A request carrying neither header is not cross-site by this test: the CLI
 * and other clients that are not a browser send neither, and a browser sends
 * at least Origin with every POST. A route that must take only its own
 * pages' requests, as the consent page's approvals route does, refuses a
 * request without either too, and uses its own check.
 *
 * Middleware asks it of every write under /api that carries no bearer token
 * (ownPagesOnlyRefusal below), before any route runs.
 */
export function isCrossSiteRequest(request: Request & { nextUrl?: URL }): boolean {
  const site = request.headers.get("sec-fetch-site");
  if (site !== null) return site !== "same-origin" && site !== "none";
  const origin = request.headers.get("origin");
  if (origin === null) return false;
  const own = new Set([request.nextUrl?.origin ?? new URL(request.url).origin]);
  try {
    own.add(getAppOrigin());
  } catch {
    // MGM_APP_URL unset or invalid: the request's own origin only.
  }
  return !own.has(origin);
}

/**
 * Middleware's answer to a write it takes from MGM's own pages only: 403
 * `{ error, code }`. The OpenAPI document lists the code with the others
 * (MIDDLEWARE_CODES in src/lib/gui/host/server/error-codes.ts) and names it
 * on every write it describes.
 */
export const CROSS_SITE_REFUSAL = {
  status: 403,
  code: "cross_site_request",
  error: "Send this from MGM's own pages.",
} as const;

/** The methods middleware checks: the writes. */
export const CHECKED_METHODS: ReadonlySet<string> = new Set(["POST", "PUT", "PATCH", "DELETE"]);

/**
 * Write handlers under /api that middleware does not hold to MGM's own
 * pages, keyed `METHOD /api/route` with every bracket spelled `[id]`, as
 * UNGATED_WRITES is (src/lib/runtime/__tests__/route-rules.ts). Each is
 * sent by a server, not a person's browser, and authenticates in a way of
 * its own; none reads a cookie session. Each reason says what would make
 * it wrong ("Wrong once …"). A new webhook, worker or other route that
 * authenticates with its own header secret goes here, with its reason;
 * cross-site-writes.test.ts fails for a write handler a browser's request
 * from another page would reach and that is not listed, and for an entry
 * whose handler is gone.
 *
 * Requests with a bearer token are not listed: middleware decides them
 * before this check (bearerRequest in src/middleware.ts), and a client sends
 * neither header the check reads.
 */
export const OWN_PAGES_EXEMPT_WRITES: Readonly<Record<string, string>> = {
  "POST /api/payments/ipn":
    "Pesapal's server-to-server payment notification, sent with no session; the route settles a payment only once Pesapal itself confirms it (handleNotification). Wrong once it reads a cookie session or settles a payment on the notification's word alone.",
  "POST /api/payments/reconcile-worker":
    "The scheduled payments worker, authenticated by its own header secret (x-payments-worker-secret) with no session. Wrong once it reads a cookie session or runs without that secret.",
  "POST /api/workers/notifying-deliver":
    "Notifying's delivery job, called by pg_cron and authenticated by the scheduler's own header secret (x-mgm-scheduler-secret, schedulerRefusal) with no session. Wrong once it reads a cookie session or runs without that secret.",
  "POST /api/workers/monitoring-evaluate":
    "Monitoring's scheduled check, called by pg_cron with the scheduler's header secret (x-mgm-scheduler-secret, checked first by schedulerRefusal) and no session; it takes no id from its request. Wrong once it reads a cookie session, acts for a signed-in person or runs without that secret.",
  "POST /api/workers/erpnext-sync":
    "The ERPNext plugin's job, called by pg_cron with the scheduler's header secret (x-mgm-scheduler-secret, checked first by schedulerRefusal) and no session; it never reads its body and takes no id from its request. Wrong once it reads a cookie session, acts for a signed-in person or runs without that secret.",
};

/** The route pattern of each exemption, as a regular expression on the path. */
const EXEMPT: readonly { method: string; path: RegExp }[] = Object.keys(OWN_PAGES_EXEMPT_WRITES).map((key) => {
  const [method, route] = key.split(" ");
  const pattern = route
    .split("/")
    .map((segment) => (segment === "[id]" ? "[^/]+" : segment.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")))
    .join("/");
  return { method, path: new RegExp(`^${pattern}$`) };
});

/** Whether middleware holds a `method` request to `pathname` to MGM's own pages. */
export function ownPagesOnly(method: string, pathname: string): boolean {
  if (!CHECKED_METHODS.has(method.toUpperCase())) return false;
  if (!pathname.startsWith("/api/")) return false;
  return !EXEMPT.some((e) => e.method === method.toUpperCase() && e.path.test(pathname));
}

/**
 * Whether middleware refuses `request`, which carries no bearer token: a
 * write under /api, not exempt, that a browser says came from a page of
 * another site or origin.
 */
export function ownPagesOnlyRefusal(request: Request & { nextUrl: URL }): boolean {
  return ownPagesOnly(request.method, request.nextUrl.pathname) && isCrossSiteRequest(request);
}
