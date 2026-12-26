/**
 * The scheduler's header secret (RFC #398 § 4.2 and § 5, ADR-010
 * decision 7): what a worker route (./worker-routes.ts) checks first, before
 * it reads anything or leases a run.
 *
 * pg_cron calls each worker route with `net.http_post`, reading the secret
 * from Supabase Vault (`mgm_scheduler_secret`), and sends it in its own
 * header, SCHEDULER_SECRET_HEADER, never in `Authorization: Bearer`:
 * middleware reads every bearer header on a released path as a client's
 * token and refuses it before any route runs. The application holds the same
 * value as MGM_SCHEDULER_SECRET (docs/setup.md). It identifies the
 * installation's scheduler, never a worker: the route leases one run and
 * acts for that run's worker (./worker-lease.ts). It is not the payments
 * worker's secret (PAYMENTS_WORKER_SECRET, x-payments-worker-secret), which
 * stays that route's own.
 */
import "server-only";

import { NextResponse } from "next/server";
import { secretMatches } from "@/lib/security/constant-time";

/** The request header the scheduler sends its secret in. */
export const SCHEDULER_SECRET_HEADER = "x-mgm-scheduler-secret";

/** The application's copy of the secret. */
export const SCHEDULER_SECRET_ENV = "MGM_SCHEDULER_SECRET";

/**
 * A worker route's first step: the response to send when the request is not
 * the scheduler's, or `null` to go on.
 *
 * - 503 `scheduler_not_configured` while MGM_SCHEDULER_SECRET is unset or
 *   blank, so a deployment without it runs no job, whatever is sent;
 * - 403 `scheduler_refused` when the header is missing or differs, compared
 *   in constant time (secretMatches), as the payments worker compares its
 *   own. The secret is never read from the query string or the body.
 */
export function schedulerRefusal(request: Request): NextResponse | null {
  const secret = (process.env[SCHEDULER_SECRET_ENV] ?? "").trim();
  if (!secret) {
    return NextResponse.json(
      { error: "The scheduler is not configured for this installation.", code: "scheduler_not_configured" },
      { status: 503 }
    );
  }
  if (!secretMatches(secret, request.headers.get(SCHEDULER_SECRET_HEADER))) {
    return NextResponse.json({ error: "Forbidden", code: "scheduler_refused" }, { status: 403 });
  }
  return null;
}
