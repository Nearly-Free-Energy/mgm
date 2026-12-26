/**
 * The worker routes (RFC #398 § 5, ADR-010 decision 7): the routes pg_cron
 * calls, one per application job, at `/api/workers/<job>`, each with the
 * scheduler's header secret (./scheduler.ts) and never a bearer token.
 *
 * Middleware reads its public paths from this list (isWorkerRoute in
 * src/middleware.ts), as it reads AGENT_ROUTES through isAgentRoute, so a
 * worker route is listed once. A worker route therefore reaches its handler
 * with no MGM session, and the scheduler's secret, checked first in the
 * handler, is its only gate: a route listed here that does not check it is
 * open to anyone. worker-routes.test.ts pins that each listed route's file
 * calls schedulerRefusal.
 *
 * A job's route comes with the job's own work (RFC #454 NTF 2 and MON 5),
 * not with this list, and adds, in the same commit:
 *   - its WORKER_JOBS entry (./worker-jobs.ts), an application job whose
 *     `route` is this path, and its entry here;
 *   - the route in its plugin's catalog `routes` (src/lib/plugins/bundled.ts)
 *     and in released-routes.ts;
 *   - its entries in service-role-session-check.test.ts (kind `worker`),
 *     UNDESCRIBED_WRITES (`permanent`, "no person sends it") and
 *     UNGATED_WRITES (src/lib/runtime/__tests__/route-rules.ts), and
 *     OWN_PAGES_EXEMPT_WRITES (src/lib/security/cross-site.ts), each with its
 *     reason and, where the list asks for one, its "Wrong once …" clause.
 * worker-routes.test.ts fails while any of these but the session-check
 * entry is missing for a listed route, or a route file under
 * src/app/api/workers is not listed; service-role-session-check.test.ts
 * fails while the session-check entry is missing.
 *
 * The first is Notifying's (NTF 2, #469); Monitoring's (MON 5, #472) and
 * the ERPNext plugin's (RFC #494) follow.
 */
export type WorkerRoute = Readonly<{
  method: "POST";
  /** `/api/workers/<job>`. */
  path: string;
  /** The application job in WORKER_JOBS the route runs. */
  job: string;
}>;

export const WORKER_ROUTES: readonly WorkerRoute[] = Object.freeze([
  Object.freeze({ method: "POST", path: "/api/workers/notifying-deliver", job: "notifying-deliver" } as const),
  Object.freeze({ method: "POST", path: "/api/workers/monitoring-evaluate", job: "monitoring-evaluate" } as const),
  Object.freeze({ method: "POST", path: "/api/workers/erpnext-sync", job: "erpnext-sync" } as const),
]);

/**
 * True for a path on the list: middleware lets it through with no session,
 * whatever the method; the route file exports POST alone, so any other
 * method gets Next.js's 405.
 */
export function isWorkerRoute(pathname: string, routes: readonly WorkerRoute[] = WORKER_ROUTES): boolean {
  return routes.some((route) => route.path === pathname);
}
