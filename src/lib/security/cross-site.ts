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
 * A route that takes a cookie session's write from MGM's own pages only
 * calls it before it reads anything.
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
