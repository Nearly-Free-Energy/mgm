/**
 * Whether a request comes from one of MGM's own pages, for the routes only a
 * person's browser session may call from MGM's pages: the consent page's
 * approvals route (ADR-008 decision 2) and Connected apps' Revoke (#273).
 *
 * A browser sends Sec-Fetch-Site on every fetch it makes; where it sends
 * none, the Origin must be this request's own origin or MGM_APP_URL's.
 * No client import, so importing it reaches nothing privileged
 * (service-role-session-check.test.ts).
 */
import type { NextRequest } from "next/server";
import { getAppOrigin } from "@/lib/config/app-url";

/** True when the request comes from one of this site's own pages. */
export function fromThisSite(request: NextRequest): boolean {
  const site = request.headers.get("sec-fetch-site");
  if (site !== null) return site === "same-origin";
  const origin = request.headers.get("origin");
  if (origin === null) return false;
  const allowed = new Set([request.nextUrl.origin]);
  try {
    allowed.add(getAppOrigin());
  } catch {
    // MGM_APP_URL unset or invalid: the request's own origin only.
  }
  return allowed.has(origin);
}
