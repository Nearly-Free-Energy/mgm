/**
 * The only routes an agent client may call (RFC #259 § 2 and D1, ADR-008
 * decision 6, ADR-007 decisions 1 and 4 to 7), each read with GET:
 *
 * - the action catalog, for one organization's catalog only (`entity=` is
 *   refused, decided on #259 for D1);
 * - the view route, only through the assistant read interface: views on
 *   ASSISTANT_READS that an agent client may read, with what the interface
 *   withholds, and, for an agent client signed in as a tenant, the tenant
 *   views on that list about the person's own units (RFC #259 § 5, ADR-007
 *   decision 10), never another unit's and never for a staff member's
 *   assistant;
 * - the signals route, only from watchers on ASSISTANT_READS that an agent
 *   client may read;
 * - the agent listing, the organizations where the assistant plugin is on
 *   with their places and the views and watchers it may read there, and the
 *   person's own units where the tenant app and the assistant are both on,
 *   with the tenant views it may read there, and no email or user id.
 *
 * Each asks the assistant plugin's gate for the organization before any
 * other gate, available(), loader or watcher, and for a tenant view the
 * organization is the unit's; the listing leaves out the organizations and
 * units where it refuses (src/lib/gui/host/server/agent.ts). Each entry's
 * `serves` says what the route gives an assistant.
 * Middleware refuses an agent client every other request, whatever its
 * method, before any route runs (403 `agent_route_refused`), and the GUI
 * host's routes refuse it again unless they opt in (openHostRequest in
 * src/lib/gui/host/server/http.ts). The manifest stays off the list: it
 * carries the person's email.
 *
 * `GET /api/gui/catalog` and `GET /api/gui/agent/places` are listed while
 * the release allowlist (src/lib/mgm/released-routes.ts) still leaves them
 * out until the CLI ships (RFC #259 § 7), on purpose: middleware answers the
 * allowlist's 404 before it looks at any token, so the entries open nothing
 * yet. The view and signals routes are released, so an agent client reaches
 * them now, behind the assistant gate. If a route is released without being
 * ready for an assistant, take it off this list first.
 *
 * agent-routes.test.ts pins this list. Adding a route widens what an
 * assistant can reach on the person's behalf: it needs the same review as a
 * change to the data boundary (ADR-007 decision 6).
 */
export const AGENT_ROUTES: readonly Readonly<{ method: "GET"; path: string; serves: string }>[] = Object.freeze([
  Object.freeze({
    method: "GET",
    path: "/api/gui/agent/places",
    serves: "the organizations where the assistant is on, with their places, and the person's own units, with the tenant views it may read",
  }),
  Object.freeze({ method: "GET", path: "/api/gui/catalog", serves: "one organization's action catalog" }),
  Object.freeze({ method: "GET", path: "/api/gui/signals", serves: "one organization's signals from listed watchers" }),
  Object.freeze({
    method: "GET",
    path: "/api/gui/view",
    serves: "listed organization views, and, to a tenant's own agent client, listed tenant views about the person's own units",
  }),
]);

/** True only for a request an agent client may make: an exact method and path on the list. */
export function isAgentRoute(method: string, pathname: string): boolean {
  return AGENT_ROUTES.some((route) => route.method === method && route.path === pathname);
}
