/**
 * Which pages and routes go beyond what the caller's own token grants, and
 * why each one is safe.
 *
 * Middleware verifies only the access token's signature and expiry
 * (getClaims), and a session signed out elsewhere still passes that until
 * its token expires. Anything that reaches the service role or a stored
 * credential therefore has to settle the session itself. Each such src/app
 * file is one of:
 *   - "session": asks Supabase Auth with getUser(), directly or through a
 *     helper that does (currentUser*, authorizeOrganization, or a composer
 *     that runs it), before the privileged call;
 *   - "public": serves callers with no MGM session by design and has its
 *     own gate, which the reason names;
 *   - "unreleased": middleware answers 404 before any session check
 *     (src/lib/mgm/released-routes.ts). Releasing it means moving it to
 *     "session" or "public" first.
 *   - "worker": an application job's route (RFC #398 § 5), on WORKER_ROUTES
 *     (src/lib/runtime/worker-routes.ts), which middleware lets through with
 *     no session; it calls schedulerRefusal (the scheduler's header secret)
 *     before anything privileged, then leases one run and acts for that
 *     run's worker. Its reason says what it reaches and why. A route on
 *     WORKER_ROUTES is listed with this kind and no other, and an entry of
 *     this kind is on WORKER_ROUTES.
 *
 * "Reaches" follows the whole import graph of src/: `@/` and relative
 * imports, re-exports and import() are resolved, and type-only imports are
 * skipped. A file is privileged if it imports a privileged module, imports a
 * privileged export of another privileged file, or names a privileged
 * registry, which code reaches by name rather than by import. Every
 * privileged file outside src/app is listed in MODULES with the exports that
 * pass the privilege on, so a new indirect path fails here until someone has
 * decided what its importers inherit. A module that settles the session
 * before anything privileged passes nothing on through the export that does
 * so; session-ended-elsewhere.test.ts checks that the composers listed that
 * way refuse a session Auth has ended before they open a scope.
 *
 * The test fails until every privileged src/app file is listed in ENTRIES
 * with a reason a reviewer can check. It checks that a "session" file calls
 * one of the session checks, that a "public" path gets through middleware
 * without a session, and that an "unreleased" path is refused. It does not
 * prove the check comes first; the reason says where it is. If middleware
 * goes back to getUser(), the "session" entries stop being the only line of
 * defence, but the lists stay true.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import * as path from "node:path";
import ts from "typescript";
import { NextRequest } from "next/server";
import { WORKER_ROUTES, isWorkerRoute } from "@/lib/runtime/worker-routes";

const REPO_ROOT = path.resolve(__dirname, "../../..");
const SRC = path.join(REPO_ROOT, "src");

/** Modules that reach the service role or a stored credential themselves. */
const PRIVILEGED_MODULES: Record<string, string> = {
  "src/lib/supabase/service.ts": "The service-role client, which bypasses RLS.",
  "src/lib/openems/config.ts": "Decrypts stored OpenEMS credentials on the service role.",
  "src/lib/mgm/organization-exists.ts": "Counts organizations on the service role.",
};

/**
 * Root registries through which code reaches something privileged by a call
 * the import graph cannot follow. Code reaches one by name
 * (ctx.meteringProviders, an inject list, getMgmRuntime().meteringProviders),
 * so naming it is privileged. paymentProviderRegistry is not here: its
 * factories are handed a secret the payments repository has already read, and
 * read none themselves. If a payment factory starts reading credentials, add it.
 */
const PRIVILEGED_REGISTRIES: Record<string, string> = {
  meteringProviders:
    "Builds metering providers; the OpenEMS provider calls getMicrogridEmsConfig when it reads. The tenant app's usage source builds them on a service client, so the config read takes fn_tenant_home's microgrid as its authorization.",
  mgmSurface:
    "Holds contributed loaders, signals, search and prepare functions, which compose capabilities that can build credentialed providers; a call made through it cannot be followed by import, so every caller settles the session first.",
};

type Module = {
  /** The exports an importer inherits the privilege through; "all" for any import. */
  privilegedExports: "all" | readonly string[];
  reason: string;
};

/** Privileged files outside src/app, and what their importers inherit. */
const MODULES: Record<string, Module> = {
  "src/lib/metering/openems-provider.ts": {
    privilegedExports: "all",
    reason: "Builds the OpenEMS provider, which calls getMicrogridEmsConfig when it reads.",
  },
  "src/lib/metering/infrastructure/openems-connection.ts": {
    privilegedExports: "all",
    reason: "Calls getMicrogridEmsConfig for connection tests and edge discovery.",
  },
  "src/lib/metering/infrastructure/openems-edge-status.ts": {
    privilegedExports: "all",
    reason:
      "Calls getMicrogridEmsConfig to build an OpenEMS client for each microgrid's edge status and meter history. createEdgeStatusReader takes a MeteringComposition, so its caller has run composeMetering (authorizeOrganization, getUser) first; its one caller is the metering.edge-status watcher.",
  },
  "src/lib/metering/infrastructure/meter-activity.ts": {
    privilegedExports: [],
    reason:
      "Imports only openems-provider's pure sample helpers (toEpochMs, queryBatchOrEach); it reads no configuration and builds no client, but asks the client it is handed, which openems-edge-status.ts builds after composeMetering. Its exports reach nothing privileged.",
  },
  "src/lib/metering/surface/edge-status-signals.ts": {
    privilegedExports: [],
    reason:
      "loadEdgeStatusSignals runs composeMetering (authorizeOrganization, getUser) and builds the edge-status reader only from the composition it returns, so nothing privileged runs before the session is settled; the host calls it only through mgmSurface.",
  },
  "src/lib/metering/index.ts": {
    privilegedExports: "all",
    reason: "Re-exports the OpenEMS provider.",
  },
  "src/lib/metering/providers-plugin.ts": {
    privilegedExports: [],
    reason:
      "Registers the OpenEMS factory into meteringProviders; the factory runs only through that registry, which is tracked by name.",
  },
  "src/lib/metering/fixture/plugin.ts": {
    privilegedExports: [],
    reason:
      "Registers the synthetic factory into meteringProviders when MGM_METERING_FIXTURES is on; the factory reads no credentials and runs only through that registry, which is tracked by name.",
  },
  "src/lib/examples/flat-rate/provider-plugin.ts": {
    privilegedExports: [],
    reason:
      "The plugin tutorial's example (docs/build/tutorial.md). Registers the flat-rate factory into meteringProviders; the factory reads no credentials and ignores the client it is handed, and it runs only through that registry, which is tracked by name. Nothing loads the plugin but the tests under src/lib/examples/__tests__; if PLATFORM_PLUGINS comes to list it, this reason still holds.",
  },
  "src/lib/examples/flat-rate/usage-estimate-plugin.ts": {
    privilegedExports: ["UsageEstimatePlugin"],
    reason:
      "The plugin tutorial's example. UsageEstimatePlugin binds meteringProviders to the request's client in whatever scope loads it, as MeteringPlugin does, so a read through it can build a bundled provider. Nothing loads it but the files under src/lib/examples/__tests__: the example's composer (compose-usage-estimate.ts) after authorizeOrganization (getUser), and lifecycle.test.ts and isolation.test.ts directly, into scopes they open on fake clients; a file outside the tests that imports it inherits the privilege and is listed here or in ENTRIES.",
  },
  "src/lib/organization-directory/surface-plugin.ts": {
    privilegedExports: [],
    reason:
      "Registers the plugin's GUI contribution on mgmSurface; anything the contribution runs is called only through that registry, which is tracked by name.",
  },
  "src/lib/community-management/surface-plugin.ts": {
    privilegedExports: [],
    reason:
      "Registers the plugin's GUI contribution on mgmSurface; anything the contribution runs is called only through that registry, which is tracked by name.",
  },
  "src/lib/metering/surface-plugin.ts": {
    privilegedExports: [],
    reason:
      "Registers the plugin's GUI contribution on mgmSurface; anything the contribution runs is called only through that registry, which is tracked by name.",
  },
  "src/lib/billing/surface-plugin.ts": {
    privilegedExports: [],
    reason:
      "Registers the plugin's GUI contribution on mgmSurface; anything the contribution runs is called only through that registry, which is tracked by name.",
  },
  "src/lib/payments/surface-plugin.ts": {
    privilegedExports: [],
    reason:
      "Registers the plugin's GUI contribution on mgmSurface; anything the contribution runs is called only through that registry, which is tracked by name.",
  },
  "src/lib/tenant-app/surface-plugin.ts": {
    privilegedExports: [],
    reason:
      "Registers the plugin's GUI contribution on mgmSurface; anything the contribution runs is called only through that registry, which is tracked by name.",
  },
  "src/lib/operations/surface-plugin.ts": {
    privilegedExports: [],
    reason:
      "Registers the plugin's GUI contribution on mgmSurface; anything the contribution runs is called only through that registry, which is tracked by name.",
  },
  "src/lib/notifying/surface-plugin.ts": {
    privilegedExports: [],
    reason:
      "Registers the plugin's GUI contribution on mgmSurface; anything the contribution runs is called only through that registry, which is tracked by name.",
  },
  "src/lib/monitoring/surface-plugin.ts": {
    privilegedExports: [],
    reason:
      "Registers the plugin's GUI contribution on mgmSurface; anything the contribution runs is called only through that registry, which is tracked by name.",
  },
  "src/lib/site-checks/surface-plugin.ts": {
    privilegedExports: [],
    reason:
      "Registers the plugin's GUI contribution on mgmSurface; anything the contribution runs is called only through that registry, which is tracked by name.",
  },
  "src/lib/erpnext/surface-plugin.ts": {
    privilegedExports: [],
    reason:
      "Registers the plugin's GUI contribution on mgmSurface; anything the contribution runs is called only through that registry, which is tracked by name.",
  },
  "src/lib/erpnext/infrastructure/connection-secret.ts": {
    privilegedExports: "all",
    reason:
      "Decrypts the ERPNext connection's API secret (fn_erpnext_connection_secret) and records a connection test's result (fn_erpnext_connection_verified) on the service role; it authorizes nothing itself, so its only importer is composeErpnext, which makes the store after authorizeOrganization (getUser) and the plugin gate.",
  },
  "src/lib/erpnext/compose.ts": {
    privilegedExports: [],
    reason:
      "composeErpnext runs authorizeOrganization (getUser) and the plugin gate before it makes the service store (infrastructure/connection-secret.ts) and loads ErpnextPlugin with it; ErpnextPlugin builds nothing privileged itself, it is handed the store. Its other exports pass nothing on. If ErpnextPlugin comes to build the store or a service client itself, list it here.",
  },
  "src/lib/metering/compose.ts": {
    privilegedExports: ["MeteringPlugin"],
    reason:
      "composeMetering runs authorizeOrganization (getUser) before it opens a scope; MeteringPlugin builds providers in whatever scope loads it.",
  },
  "src/lib/operations/compose.ts": {
    privilegedExports: [],
    reason:
      "composeOperations runs authorizeOrganization (getUser) before it loads MeteringPlugin, whose providers it reaches only through the scope it opened after that check; OperationsPlugin builds nothing privileged, it is handed metering's capability. Its other exports pass nothing on. If OperationsPlugin comes to build a provider or read a credential itself, list it here.",
  },
  "src/lib/billing/compose.ts": {
    privilegedExports: ["BillingPlugin"],
    reason:
      "composeBilling runs authorizeOrganization (getUser) before it opens a scope; BillingPlugin builds a provider in whatever scope loads it.",
  },
  "src/lib/tenant-app/compose.ts": {
    privilegedExports: ["TenantAppPlugin"],
    reason:
      "composeTenantApp runs authorizeTenant (getUser, the caller's tenant row, fn_tenant_home) before it opens a scope; TenantAppPlugin builds the usage source, which reads edges and builds the microgrid's metering provider on the service role, in whatever scope loads it. The tenant views' loaders (src/lib/tenant-app/surface/home.ts and usage.ts) import only composeTenantApp, so they inherit nothing here: their usage reads reach the service role only inside the scope it opened after that check, and the host calls them only through mgmSurface.",
  },
  "src/lib/tenant-app/infrastructure/usage-source.ts": {
    privilegedExports: "all",
    reason:
      "Reads the unit's edges and builds the microgrid's metering provider, which decrypts its stored credential, on the service role, for the microgrid fn_tenant_home named and the device rows the tenant's own client returned; the shared-use days come from fn_tenant_shared_meter_days on the tenant's own client, not the service role. Only TenantAppPlugin calls it, after composeTenantApp's authorizeTenant.",
  },
  "src/lib/cordis/billing-review.ts": {
    privilegedExports: ["composeBillingReview", "BillingReviewPlugin"],
    reason: "composeBillingReview checks no session, so its callers must.",
  },
  "src/lib/payments/compose.ts": {
    privilegedExports: ["composePaymentsPublic"],
    reason:
      "composePayments runs authorizeOrganization (getUser) before it builds the service-role repository; composePaymentsPublic serves callers with no session by design.",
  },
  "src/lib/payments/infrastructure/supabase-repository.ts": {
    privilegedExports: "all",
    reason: "Reads merchant account secrets on the service role.",
  },
  "src/lib/gui/host/server/snapshot.ts": {
    privilegedExports: ["surfaceSnapshot"],
    reason:
      "Names mgmSurface: the host's one read of the registry. Its importers settle the session before they call what the snapshot holds.",
  },
  "src/lib/gui/host/server/view.ts": {
    privilegedExports: ["dispatchView"],
    reason:
      "Runs a contributed view's loader from the snapshot. dispatchView takes a HostContext, which hostContext issues only from a getUser()-backed access read.",
  },
  "src/lib/gui/host/server/prepare.ts": {
    privilegedExports: ["prepareAction"],
    reason:
      "Runs a contributed action's available() and prepare from the snapshot. prepareAction takes a HostContext, which hostContext issues only from a getUser()-backed access read.",
  },
  "src/lib/gui/host/server/catalog.ts": {
    privilegedExports: ["buildActionCatalog"],
    reason:
      "Reads the snapshot and runs contributed actions' available() from it. buildActionCatalog takes a HostContext, which hostContext issues only from a getUser()-backed access read. readCatalogQuery reads only the search parameters.",
  },
  "src/lib/gui/host/server/signals.ts": {
    privilegedExports: ["collectSignals", "assistantSignals"],
    reason:
      "Reads the snapshot and runs contributed watchers from it. collectSignals and assistantSignals take a HostContext, which hostContext issues only from a getUser()-backed access read. collectStatus runs only the status entries its caller passes.",
  },
  "src/lib/gui/host/server/agent-read.ts": {
    privilegedExports: ["agentView", "agentSignals"],
    reason:
      "Reads through readForAssistant for an agent client. agentView and agentSignals take a HostContext, which hostContext issues only from a getUser()-backed access read, and ask the assistant plugin's gate first.",
  },
  "src/lib/gui/host/server/harness-read.ts": {
    privilegedExports: ["hostReadPort"],
    reason:
      "Reads through readForAssistant for the harness, in the person's own session. hostReadPort takes a HostContext, which hostContext issues only from a getUser()-backed access read (it throws for one that was not, and for an agent client's), and every read asks the assistant plugin's gate for its organization first. readRefusalFor and wholeViewProjection read nothing. If the harness is ever run outside a request that checked the session, list what checks it here.",
  },
  "src/lib/gui/host/server/agent-places.ts": {
    privilegedExports: ["agentPlaces"],
    reason:
      "Reads the snapshot and the places on the agent's own client. agentPlaces takes a HostContext, which hostContext issues only from a getUser()-backed access read.",
  },
  "src/lib/gui/host/server/assistant-read.ts": {
    privilegedExports: ["readForAssistant"],
    reason:
      "Reads the snapshot and dispatches views and watchers through dispatchView and assistantSignals. readForAssistant takes a HostContext, which hostContext issues only from a getUser()-backed access read.",
  },
  "src/lib/gui/host/server/search.ts": {
    privilegedExports: ["runSearch"],
    reason:
      "Reads the snapshot and runs contributed searches from it. runSearch takes a HostContext, which hostContext issues only from a getUser()-backed access read.",
  },
  "src/lib/gui/host/server/manifest.ts": {
    privilegedExports: ["buildManifest", "getManifest", "preloadManifest", "serveManifest"],
    reason:
      "Reads the snapshot and runs contributed status loaders from it. buildManifest and serveManifest take a HostContext, which hostContext issues only from a getUser()-backed access read; getManifest and preloadManifest read the session with getRequestUserAccess first. All four are listed, so a page or route that imports any of them is itself listed. readManifestQuery reads only the search parameters.",
  },
  "src/lib/gui/host/server/render-view.tsx": {
    privilegedExports: ["renderView", "resolveInitialView"],
    reason:
      "renderView loads a contributed view through dispatchView on a HostContext it builds from the access its caller passes, which must be getRequestUserAccess's (getUser) read in this render; with no user, hostContext refuses before any load. Only when the host found no organization for that person does it call organizationExists, which tells only whether any organization exists, to choose /setup or /no-access as the (gui) layout does. resolveInitialView reads only the registered view definitions from the snapshot and runs no loader.",
  },
  "src/lib/gui/host/server/tenant-pages.ts": {
    privilegedExports: ["isTenantPage", "tenantOnlyRedirect"],
    reason:
      "Reads only the registered view definitions from the snapshot, to tell whether a path is a tenant view's page, and runs no loader. tenantOnlyRedirect takes the roles its caller read. keepTenantOnlyToTenantPages passes nothing on: it reads the user and their rows with getRequestUserAccess (getUser) first, and reaches the snapshot only for a signed-in person whose rows are all tenant rows.",
  },
  "src/lib/gui/host/server/go.ts": {
    privilegedExports: ["resolveGoTarget"],
    reason:
      "Reads the manifest with getManifest, which reads the session with getRequestUserAccess first. goTarget only reads a manifest it is handed.",
  },
  "src/lib/runtime/root.ts": {
    privilegedExports: [],
    reason:
      "Creates the registries and hands them out on getMgmRuntime(); every reader names meteringProviders or mgmSurface and is tracked.",
  },
  "src/lib/runtime/services.ts": {
    privilegedExports: [],
    reason:
      "Declares the metering registry's class and the service types, including mgmSurface's; an instance builds nothing until a plugin registers into it.",
  },
};

/** Calls that ask Supabase Auth about the session (getUser) or wrap one that does. */
const SESSION_CHECKS = new Set([
  "getUser",
  "currentUserIsSuperAdmin",
  "currentUserCanAccessOrg",
  "currentUserCanAccessCommunity",
  "currentUserCanAccessMicrogrid",
  "authorizeOrganization",
  // src/lib/runtime/scope.ts: getUser() before the caller's tenant row.
  "authorizeTenant",
  "composeBilling",
  "composeCommunityManagement",
  "composeMetering",
  "composeOperations",
  "composeNotifying",
  "composeErpnext",
  "composePayments",
  "composeTenantApp",
  // src/lib/auth/access.ts: getUser() and the caller's role rows.
  "getCurrentUserAccess",
  // src/lib/gui/host/server/http.ts: getCurrentUserAccess (getUser) on the
  // request's client before the route reads anything, then the agent check.
  "openHostRequest",
  // The request-scoped helpers in src/lib/auth/request-access.ts, added by
  // mgm#89, which read getUser() once per render. Drop these if that file
  // does not land.
  "getRequestUserAccess",
  "requestUserIsSuperAdmin",
  "requestUserCanAccessMicrogrid",
]);

type Entry =
  | { kind: "session"; reason: string }
  | { kind: "public"; path: string; reason: string }
  | { kind: "unreleased"; path: string; reason: string }
  | { kind: "worker"; path: string; reason: string };

const ENTRIES: Record<string, Entry> = {
  // ── Pages and layouts ────────────────────────────────────────────────────
  "src/app/(gui)/layout.tsx": {
    kind: "session",
    reason:
      "getUser() redirects to /login; organizationExists() tells only whether any organization exists, so it may run alongside. preloadManifest and getManifest read the session with getRequestUserAccess (getUser) before the manifest's reads; resolveInitialView runs only after the redirects and runs no view loader; tenantOnlyRedirect runs only after getUser() and runs no view loader either.",
  },
  "src/app/(gui)/[[...path]]/page.tsx": {
    kind: "session",
    reason:
      "getRequestUserAccess (getUser) redirects to /login before renderView, which loads the view for that read's user. An /api path or an unreleased one answers 404 before either.",
  },
  "src/app/(gui)/go/[nav]/page.tsx": {
    kind: "session",
    reason:
      "getRequestUserAccess (getUser) redirects to /login before resolveGoTarget, whose getManifest reads the session again before the manifest's reads.",
  },
  "src/app/oauth/consent/page.tsx": {
    kind: "session",
    reason:
      "getUser() redirects to /login before fn_client_authorization_read, a service_role-only read of the sign-in's client for that user's id, which names nothing about a sign-in Supabase Auth bound to someone else.",
  },
  "src/app/setup/page.tsx": {
    kind: "session",
    reason: "getUser() redirects to /login before organizationExists().",
  },
  "src/app/(gui)/communities/[id]/invoice/page.tsx": {
    kind: "session",
    reason:
      "currentUserCanAccessCommunity calls notFound() before the service-role logo read.",
  },
  "src/app/(gui)/microgrids/[id]/setup/edges/page.tsx": {
    kind: "session",
    reason: "getMicrogridEmsConfig waits for currentUserCanAccessMicrogrid.",
  },
  "src/app/(gui)/microgrids/[id]/setup/edges/[edgeId]/page.tsx": {
    kind: "session",
    reason: "getMicrogridEmsConfig waits for currentUserCanAccessMicrogrid.",
  },
  "src/app/(gui)/microgrids/[id]/setup/openems-backend/page.tsx": {
    kind: "session",
    reason:
      "currentUserCanAccessMicrogrid calls notFound() before getEmsSecretForMicrogrid.",
  },
  "src/app/payment/callback/route.ts": {
    kind: "public",
    path: "/payment/callback",
    reason:
      "The provider's customer redirect; the order reference must match a stored attempt and the provider confirms the status server-side. For a matched attempt it also reads its community's name, its organization's name and the community's invoice branding (colour, WhatsApp number, a PNG or JPEG logo of at most 6 KB) to brand the page, with enumerated columns; an unmatched reference reads nothing more.",
  },

  // ── Released API routes ──────────────────────────────────────────────────
  "src/app/api/mgm/bootstrap/route.ts": {
    kind: "session",
    reason:
      "getUser() answers 401 before the service-role bootstrap RPC (after the bootstrap token check).",
  },
  "src/app/api/auth/logout/route.ts": {
    kind: "session",
    reason:
      "Middleware answers a bearer request it does not accept first. The route takes its client from createClient, which builds a bearer client only for a token middleware accepted, refuses every caller but an operator client with 403, and getUser() answers 401, before fn_client_sessions_end ends one session as the service role, for the getUser() id and the same token's client_id and session_id; it never reads the body (ADR-008 decision 5).",
  },
  "src/app/api/auth/oauth/approvals/route.ts": {
    kind: "session",
    reason:
      "Middleware answers a bearer request it does not accept and a client's token in the cookie first; the route itself refuses any Authorization header and a cross-site request before reading anything, then getUser() answers 401, and a client's token in the cookie 401, before fn_client_approval_record writes the approval for that user's id as the service role (ADR-008 decision 2), then, for a record that call wrote, emails the connected-app notice to that user's address through the deployment's sender (sendNotice with no organization, so no organization's sender is read or decrypted) after the response (ADR-008 decision 3, #273).",
  },
  "src/app/api/users/invite/route.ts": {
    kind: "session",
    reason:
      "currentUserIsSuperAdmin or currentUserCanAccessOrg answers 403 before the Auth admin calls and the invitation notice, which decrypts the organization's mail sender.",
  },
  "src/app/api/tenants/[id]/access/route.ts": {
    kind: "session",
    reason:
      "composeCommunityManagement (authorizeOrganization, getUser) answers 401 or 403, and the community-management gate 409 or 503, before the service client is created for the Auth admin calls, fn_tenant_access_grant with the getUser id as _actor, and the access notice, which decrypts the organization's mail sender.",
  },
  "src/app/api/users/[id]/resend-invite/route.ts": {
    kind: "session",
    reason:
      "getUser() answers 401, and the target-role check 403, before any Auth admin call and the invitation notice, which decrypts the organization's mail sender.",
  },
  "src/app/api/microgrids/[id]/openems-backend/route.ts": {
    kind: "session",
    reason:
      "currentUserCanAccessMicrogrid answers 403 before any stored secret is decrypted, and saveEmsConfigForMicrogrid asks it again before the service-role save.",
  },
  "src/app/api/microgrids/[id]/investigations/[operationId]/assist/route.ts": {
    kind: "session",
    reason:
      "getUser() answers 401, an agent client 403 and composeOperations (authorizeOrganization, getUser) 401, 403 or 409 before hostContext is issued from a getUser()-backed access read and hostReadPort made for the microgrid's organization; every read of the port asks the assistant plugin's gate for it first, and the route reaches no service-role call of its own.",
  },
  "src/app/api/microgrids/[id]/openems-backend/discover/route.ts": {
    kind: "session",
    reason: "currentUserCanAccessMicrogrid answers 403 before getMicrogridEmsConfig.",
  },
  "src/app/api/microgrids/[id]/openems-backend/test/route.ts": {
    kind: "session",
    reason: "composeMetering answers 401 or 403 before getMicrogridEmsConfig.",
  },
  "src/app/api/edges/[id]/discover-devices/route.ts": {
    kind: "session",
    reason: "currentUserCanAccessMicrogrid answers 404 before getMicrogridEmsConfig.",
  },
  "src/app/api/billing-periods/[periodId]/export-csv/route.ts": {
    kind: "session",
    reason: "getUser() answers 401 before the service client is created.",
  },
  "src/app/api/billing-line-items/[lineItemId]/pdf/route.ts": {
    kind: "session",
    reason: "getUser() answers 401 before any read, the service-role logo read included.",
  },
  "src/app/api/billing-line-items/[lineItemId]/usage/route.ts": {
    kind: "session",
    reason:
      "getUser() answers 401 and currentUserCanAccessMicrogrid 403 before meteringProviders.forRequest.",
  },
  "src/app/api/billing-review/preview/route.ts": {
    kind: "session",
    reason: "getUser() answers 401 before composeBillingReview.",
  },
  "src/app/api/communities/[id]/invoice-logo/route.ts": {
    kind: "session",
    reason: "currentUserCanAccessOrg answers 403 before the service-role storage write.",
  },
  "src/app/api/communities/[id]/invoice-preview/route.ts": {
    kind: "session",
    reason: "currentUserCanAccessOrg answers 403 before the service-role logo read.",
  },
  "src/app/api/organizations/[id]/notifying/test-send/route.ts": {
    kind: "session",
    reason:
      "composeNotifying (authorizeOrganization, getUser) answers 401 or 403, and Notifying's gate 409 or 503, and fn_notifying_test_send, with the caller's own client, counts the send and answers the caller's own address (429 past the day's limit), before the service client is created for the channel's send, which decrypts the organization's mail sender inside sendNotice.",
  },
  "src/app/api/organizations/[id]/email-sender/route.ts": {
    kind: "session",
    reason: "currentUserCanAccessOrg answers 403 before the service client decrypts or writes the sender.",
  },
  "src/app/api/payments/attempts/[id]/refresh/route.ts": {
    kind: "session",
    reason: "getUser() answers 401 before the service-role attempt lookup.",
  },
  "src/app/api/payments/attempts/[id]/reconcile/route.ts": {
    kind: "session",
    reason: "getUser() answers 401 before the service-role attempt lookup.",
  },
  "src/app/api/gui/view/route.ts": {
    kind: "session",
    reason:
      "openHostRequest (getCurrentUserAccess, getUser) answers 401 or 403 before the snapshot is read or any loader runs.",
  },
  "src/app/api/gui/prepare/route.ts": {
    kind: "session",
    reason:
      "openHostRequest (getCurrentUserAccess, getUser) answers 401 or 403 before the body is read, the snapshot is read or any prepare runs.",
  },
  "src/app/api/gui/signals/route.ts": {
    kind: "session",
    reason: "openHostRequest (getCurrentUserAccess, getUser) answers 401 or 403 before the snapshot is read or any watcher runs.",
  },
  "src/app/api/gui/search/route.ts": {
    kind: "session",
    reason:
      "openHostRequest (getCurrentUserAccess, getUser) answers 401 or 403 before the query is read, the snapshot is read or any search runs.",
  },
  "src/app/api/gui/manifest/route.ts": {
    kind: "session",
    reason:
      "openHostRequest (getCurrentUserAccess, getUser) answers 401 or 403 before the query is read, the snapshot is read or any status loader runs.",
  },
  "src/app/api/gui/agent/places/route.ts": {
    kind: "session",
    reason:
      "openHostRequest (getCurrentUserAccess, getUser) answers 401 or 403 before the snapshot is read or any place is read.",
  },
  "src/app/api/gui/catalog/route.ts": {
    kind: "session",
    reason:
      "openHostRequest (getCurrentUserAccess, getUser) answers 401 or 403 before the query is read, the snapshot is read or any available() runs.",
  },
  "src/app/api/billing-line-items/[lineItemId]/pay/route.ts": {
    kind: "public",
    path: "/api/billing-line-items/12345678-1234-1234-1234-123456789012/pay",
    reason:
      "The customer's payment link: the GET shows the bill's amount, currency and period, read with enumerated columns and nothing about the tenant, and the POST its Pay button sends starts the checkout through the Payments capability. The line-item id is the bearer token, with a UUID check and a per-IP rate limit on each.",
  },
  "src/app/p/[slug]/route.ts": {
    kind: "public",
    path: "/p/Kp9XrA",
    reason: "The short payment link; the slug is the bearer token and must match its format.",
  },
  "src/app/api/auth/sign-in-link/route.ts": {
    kind: "public",
    path: "/api/auth/sign-in-link",
    reason:
      "Sign-in by email runs before a session exists (RFC #186). It claims the rate limit, finds a person with an MGM role, asks Supabase Auth for a token and sends it through the deployment's sender; it decrypts no stored credential.",
  },
  "src/app/api/auth/discovery/route.ts": {
    kind: "public",
    path: "/api/auth/discovery",
    reason:
      "What mgm login --url asks before anyone is signed in (RFC #259 § 1): it reads only client_id and kind from mgm_clients as the service role, after a per-address rate limit, and answers with values that are already public; it decrypts nothing.",
  },
  "src/app/api/payments/ipn/route.ts": {
    kind: "public",
    path: "/api/payments/ipn",
    reason:
      "The provider's server-to-server notification; the status is always confirmed with the provider before anything is recorded.",
  },
  "src/app/api/payments/reconcile-worker/route.ts": {
    kind: "public",
    path: "/api/payments/reconcile-worker",
    reason: "The scheduled retry worker; it requires the worker secret header.",
  },

  // ── Worker routes (RFC #398 § 5, WORKER_ROUTES) ──────────────────────────
  "src/app/api/workers/notifying-deliver/route.ts": {
    kind: "worker",
    path: "/api/workers/notifying-deliver",
    reason:
      "Notifying's delivery job (RFC #454 § 5.2): after schedulerRefusal it builds the service client, the job's database identity (RFC #398 open question 1, option (a)), leases one run and calls only Notifying's worker functions, each granted to service_role alone and checking that run's live lease. It hands the client to each notice channel, whose email channel decrypts the organization's mail password inside sendNotice; it reads no site and decrypts no OpenEMS credential.",
  },
  "src/app/api/workers/monitoring-evaluate/route.ts": {
    kind: "worker",
    path: "/api/workers/monitoring-evaluate",
    reason:
      "Monitoring's scheduled check (RFC #454 § 5.1). It checks the scheduler's secret first, leases one run of its worker, and then, on the service role, reads each due microgrid's present values through Metering's site reader, which decrypts the microgrid's stored OpenEMS credential and, only while the microgrid's meter voltage rule runs (meterDetectorRuns), reads the microgrid's time zone and the meters linked to a tenant that day, by device id only (getHouseMeterIds), and writes incidents through Monitoring's lease-checked worker functions. It takes no id from its request: the microgrids are those fn_monitoring_due names, of organizations with Monitoring on.",
  },

  "src/app/api/workers/erpnext-sync/route.ts": {
    kind: "worker",
    path: "/api/workers/erpnext-sync",
    reason:
      "The ERPNext plugin's job (RFC #494 § 4.4). It checks the scheduler's secret first, leases one run of its worker, and then, on the service role, reads each due organization's issued invoices and customer accounts through billing's and community management's readers (filtered to the organization in the query), decrypts the organization's ERPNext secret through fn_erpnext_connection_secret bound to the connection version, address and key the run read, and records postings through the job's lease-checked worker functions. It takes no id from its request: the organizations are those fn_erpnext_sync_due names, with ERPNext on and a verified connection.",
  },

  // ── Unreleased routes (404 in middleware) ────────────────────────────────
  "src/app/api/openems/status/route.ts": {
    kind: "unreleased",
    path: "/api/openems/status",
    reason: "Decrypts after gateRoute only; needs a getUser-backed check before release.",
  },
  "src/app/api/openems/channels/route.ts": {
    kind: "unreleased",
    path: "/api/openems/channels",
    reason: "Decrypts after gateRoute only; needs a getUser-backed check before release.",
  },
};

function relative(file: string): string {
  return path.relative(REPO_ROOT, file).split(path.sep).join("/");
}

/** Every non-test source file under src/. */
function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) return name === "__tests__" ? [] : sourceFiles(full);
    return /\.tsx?$/.test(name) && !/\.(test|d)\.tsx?$/.test(name) ? [full] : [];
  });
}

const parsed = new Map<string, ts.SourceFile>();
function parse(file: string): ts.SourceFile {
  let source = parsed.get(file);
  if (!source) {
    source = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true);
    parsed.set(file, source);
  }
  return source;
}

/** The file an `@/` or relative specifier names, null for a package, undefined if missing. */
function resolve(from: string, specifier: string): string | null | undefined {
  let base: string;
  if (specifier.startsWith("@/")) base = path.join(SRC, specifier.slice(2));
  else if (specifier.startsWith(".")) base = path.resolve(path.dirname(from), specifier);
  else return null;
  const candidates = [base, `${base}.ts`, `${base}.tsx`, path.join(base, "index.ts"), path.join(base, "index.tsx")];
  const found = candidates.find((file) => existsSync(file) && statSync(file).isFile());
  return found ? relative(found) : undefined;
}

type Edge = { target: string; names: Set<string> };

/**
 * The files a file imports or re-exports at run time, statically or with
 * import(), and the names it takes from each; "*" for a namespace, a star
 * re-export or import(). A side-effect import takes no names.
 */
function edges(file: string, unresolved: string[]): Edge[] {
  const found = new Map<string, Set<string>>();
  const add = (specifier: string, names: string[]) => {
    const target = resolve(file, specifier);
    if (target === null) return;
    if (target === undefined) {
      unresolved.push(`${relative(file)}: ${specifier}`);
      return;
    }
    const set = found.get(target) ?? new Set<string>();
    names.forEach((name) => set.add(name));
    found.set(target, set);
  };
  const visit = (node: ts.Node) => {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      const clause = node.importClause;
      if (!clause) {
        add(node.moduleSpecifier.text, []);
      } else if (!clause.isTypeOnly) {
        const names: string[] = clause.name ? ["default"] : [];
        const bindings = clause.namedBindings;
        if (bindings && ts.isNamespaceImport(bindings)) names.push("*");
        if (bindings && ts.isNamedImports(bindings)) {
          for (const element of bindings.elements) {
            if (!element.isTypeOnly) names.push((element.propertyName ?? element.name).text);
          }
        }
        if (names.length > 0) add(node.moduleSpecifier.text, names);
      }
    } else if (
      ts.isExportDeclaration(node) &&
      !node.isTypeOnly &&
      node.moduleSpecifier &&
      ts.isStringLiteral(node.moduleSpecifier)
    ) {
      const clause = node.exportClause;
      const names =
        clause && ts.isNamedExports(clause)
          ? clause.elements
              .filter((element) => !element.isTypeOnly)
              .map((element) => (element.propertyName ?? element.name).text)
          : ["*"];
      if (names.length > 0) add(node.moduleSpecifier.text, names);
    } else if (
      ts.isCallExpression(node) &&
      node.expression.kind === ts.SyntaxKind.ImportKeyword &&
      node.arguments[0] &&
      ts.isStringLiteral(node.arguments[0])
    ) {
      add(node.arguments[0].text, ["*"]);
    }
    ts.forEachChild(node, visit);
  };
  visit(parse(file));
  return [...found].map(([target, names]) => ({ target, names }));
}

/** The privileged registries a file names, as an identifier, property or string. */
function namedRegistries(file: string): string[] {
  const names = new Set<string>();
  const visit = (node: ts.Node) => {
    if (
      (ts.isIdentifier(node) || ts.isStringLiteralLike(node)) &&
      Object.hasOwn(PRIVILEGED_REGISTRIES, node.text)
    ) {
      names.add(node.text);
    }
    ts.forEachChild(node, visit);
  };
  visit(parse(file));
  return [...names];
}

/** Whether importing these names from a privileged file passes the privilege on. */
function inherits(target: string, names: Set<string>): boolean {
  const exports = Object.hasOwn(MODULES, target) ? MODULES[target].privilegedExports : "all";
  if (exports === "all") return true;
  return names.has("*") || exports.some((name) => names.has(name));
}

/** The privileged files under src/, by the rules in the header. */
function privilegedFiles() {
  const unresolved: string[] = [];
  const files = sourceFiles(SRC).map(relative);
  const graph = new Map(files.map((file) => [file, edges(path.join(REPO_ROOT, file), unresolved)]));
  const privileged = new Set(
    files.filter(
      (file) =>
        Object.hasOwn(PRIVILEGED_MODULES, file) ||
        namedRegistries(path.join(REPO_ROOT, file)).length > 0
    )
  );
  for (let grew = true; grew; ) {
    grew = false;
    for (const [file, out] of graph) {
      if (privileged.has(file)) continue;
      if (out.some((edge) => privileged.has(edge.target) && inherits(edge.target, edge.names))) {
        privileged.add(file);
        grew = true;
      }
    }
  }
  return { files, privileged: [...privileged].sort(), unresolved };
}

/** Names of the functions and methods a file calls. */
function calls(source: ts.SourceFile): Set<string> {
  const names = new Set<string>();
  const visit = (node: ts.Node) => {
    if (ts.isCallExpression(node)) {
      const callee = node.expression;
      if (ts.isIdentifier(callee)) names.add(callee.text);
      else if (ts.isPropertyAccessExpression(callee)) names.add(callee.name.text);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return names;
}

/** Names a file exports at run time. */
function exportedNames(source: ts.SourceFile): Set<string> {
  const names = new Set<string>();
  for (const statement of source.statements) {
    const exported = ts.canHaveModifiers(statement)
      ? ts.getModifiers(statement)?.some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword)
      : false;
    if (exported && ts.isVariableStatement(statement)) {
      for (const declaration of statement.declarationList.declarations) {
        if (ts.isIdentifier(declaration.name)) names.add(declaration.name.text);
      }
    } else if (
      exported &&
      (ts.isFunctionDeclaration(statement) || ts.isClassDeclaration(statement)) &&
      statement.name
    ) {
      names.add(statement.name.text);
    } else if (ts.isExportDeclaration(statement) && statement.exportClause && ts.isNamedExports(statement.exportClause)) {
      statement.exportClause.elements.forEach((element) => names.add(element.name.text));
    }
  }
  return names;
}

describe("pages and routes that reach the service role or a stored credential", () => {
  const { files, privileged, unresolved } = privilegedFiles();

  it("are found through imports that all resolve", () => {
    expect(unresolved).toEqual([]);
    expect(Object.keys(PRIVILEGED_MODULES).filter((file) => !files.includes(file))).toEqual([]);
  });

  it("are each listed with the reason they are safe", () => {
    expect(privileged.filter((file) => file.startsWith("src/app/"))).toEqual(
      Object.keys(ENTRIES).sort()
    );
  });

  it("are reached outside src/app only through modules that say what their importers inherit", () => {
    expect(
      privileged.filter(
        (file) => !file.startsWith("src/app/") && !Object.hasOwn(PRIVILEGED_MODULES, file)
      )
    ).toEqual(Object.keys(MODULES).sort());
  });

  it.each(
    Object.entries(MODULES).flatMap(([file, module]) =>
      module.privilegedExports === "all" ? [] : module.privilegedExports.map((name) => [file, name] as const)
    )
  )("%s exports %s", (file, name) => {
    expect(exportedNames(parse(path.join(REPO_ROOT, file))).has(name)).toBe(true);
  });

  it.each(
    Object.entries(ENTRIES).filter(([, entry]) => entry.kind === "session")
  )("%s asks Auth about the session", (file) => {
    const called = calls(parse(path.join(REPO_ROOT, file)));
    expect([...called].filter((name) => SESSION_CHECKS.has(name))).not.toEqual([]);
  });

  // Plain loops, not it.each, so the checks stay a test whatever the number
  // of worker routes: an empty table would run no test at all.
  it("lists each worker entry's file at its WORKER_ROUTES path, checking the scheduler's secret", () => {
    for (const [file, entry] of Object.entries(ENTRIES)) {
      if (entry.kind !== "worker") continue;
      expect(isWorkerRoute(entry.path), `${file}: ${entry.path} is on WORKER_ROUTES`).toBe(true);
      expect(file, entry.path).toBe(`src/app${entry.path}/route.ts`);
      expect(calls(parse(path.join(REPO_ROOT, file))).has("schedulerRefusal"), `${file} calls schedulerRefusal`).toBe(true);
    }
  });

  it("lists a route on WORKER_ROUTES with the worker kind, and no other route with it", () => {
    for (const route of WORKER_ROUTES) {
      const file = `src/app${route.path}/route.ts`;
      expect(ENTRIES[file], file).toMatchObject({ kind: "worker", path: route.path });
    }
  });
});

// The middleware half: public entries get through with no session, and
// unreleased entries are refused before any session check.
const getClaimsMock = vi.fn();
vi.mock("@supabase/ssr", () => ({
  createServerClient: () => ({ auth: { getClaims: getClaimsMock } }),
}));

beforeEach(() => {
  getClaimsMock.mockResolvedValue({ data: null, error: null });
  vi.stubEnv("MGM_PUBLIC_SUPABASE_URL", "http://localhost:54321");
  vi.stubEnv("MGM_PUBLIC_SUPABASE_ANON_KEY", "sb_publishable_test");
});

afterEach(() => {
  vi.unstubAllEnvs();
});

async function middlewareStatus(pathname: string) {
  vi.resetModules();
  const { middleware } = await import("../../middleware");
  const res = await middleware(new NextRequest(`http://localhost${pathname}`));
  return { status: res.status, location: res.headers.get("location") };
}

describe("middleware treatment of the listed paths", () => {
  it.each(
    Object.entries(ENTRIES).flatMap(([file, entry]) =>
      entry.kind === "public" ? [[file, entry.path] as const] : []
    )
  )("%s (%s) is reachable without a session", async (_file, pathname) => {
    expect(await middlewareStatus(pathname)).toEqual({ status: 200, location: null });
  });

  it.each(
    Object.entries(ENTRIES).flatMap(([file, entry]) =>
      entry.kind === "unreleased" ? [[file, entry.path] as const] : []
    )
  )("%s (%s) is not released", async (_file, pathname) => {
    expect((await middlewareStatus(pathname)).status).toBe(404);
  });

  it("lets each worker entry's path through without a session", async () => {
    for (const [file, entry] of Object.entries(ENTRIES)) {
      if (entry.kind !== "worker") continue;
      expect(await middlewareStatus(entry.path), file).toEqual({ status: 200, location: null });
    }
  });
});
