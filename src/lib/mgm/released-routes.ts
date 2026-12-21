/**
 * The web and API routes shipped by released MGM slices. Keep this list
 * explicit: anything not listed here returns 404 from middleware, so an
 * inherited legacy surface cannot become callable through deep links or
 * direct API requests before its release.
 *
 * Release 1: organization, community, microgrid, and tenant management.
 * Release 2 (issue #4): OpenEMS connection setup, meter discovery and
 * registration, tenant meter detail, and the metering APIs.
 * Release 3 (issue #5): tariffs, billing periods, bill generation, invoice
 * exports, and manual payments. Online payment gateways, payment links,
 * customer portals, and automated notifications stay gated for future work.
 * Release 4 (payments): Pesapal as the first provider plugin — org-default
 * merchant accounts with community overrides, stable payment links, hosted
 * checkout, verified receipts, and manager reconciliation.
 * Operations: the daily operations view of a microgrid (battery level, power
 * cuts, dark time and who served the houses), read through the metering
 * capability, what the site saved, and the grid tariffs and savings
 * settings that value it.
 * Install metadata: the web app manifest.
 * GUI host: contributed views, signals and search for the signed-in person's
 * organization, and the step that prepares an action's form and
 * confirmation. That step writes nothing; the write goes to the action's own
 * route, which keeps its own gate. /go/<nav> opens a navigation entry by its
 * id.
 * Email senders (RFC #186): an organization's mail server for its notices,
 * with a test send before saving. It never sends sign-in links or codes.
 * Sign-in by email (RFC #186): the link's landing page, and the route that
 * sends the link.
 * Tenant access (RFC mgm#197 § 6): the route an organization manager uses,
 * from the tenant record, to give and remove a person's access to a unit's
 * tenant pages.
 * Tenant app (RFC mgm#197): a tenant's home and their unit's use by month and
 * by day, served by the tenant app's views through the GUI host.
 * Investigations (#133 A2-13): a microgrid's investigations and one stored
 * investigation, served by the operations plugin's views through the GUI
 * host, and the routes that start, continue, cancel and ask the assistant
 * about one. The plugin is off for
 * every organization until a manager turns it on, so releasing these gives
 * nobody a page or a write by itself.
 * Command line (RFC #259, #300): sign-in from the terminal (discovery, the
 * consent and code pages, the route that records the person's approval, and
 * logout), the GUI host's manifest and action catalog, which the `mgm`
 * command line reads, and the agent listing, which `mgm mcp` reads with an
 * agent client's token. The release that carries the command line's archive
 * releases them.
 * Connected apps (#273): Settings → Connected apps, where a person sees the
 * apps that are not a browser they have approved, and the route that revokes
 * one with their browser session; /oauth/apps, the same list for everyone,
 * tenant-only people included; and the tenant app's /my/apps, which lists a
 * tenant's apps and links to /oauth/apps. An administrator ends another
 * person's app from the Users page (/api/users/<id>/apps/end) or from a
 * unit's access list (/api/tenants/<id>/access/<access id>/apps/end).
 * Workers (#462, RFC #398 § 4.12): the installation's workers view, for a
 * super admin, and the routes that pause and resume a duty. They act on the
 * workers that exist: notifying-deliver (#469), monitoring-evaluate
 * (#472) and erpnext-sync (RFC #494), each a duty a super admin can pause
 * for at most 24 hours, so
 * releasing these can pause them. If a job's worker is added or removed,
 * revisit this.
 * Notifying (RFC #454 § 7.2, #470): a person's own subscriptions in an
 * organization, served by Notifying's view through the GUI host, and the
 * routes that subscribe, unsubscribe and send a test notice. The plugin is
 * off for every organization until a manager turns it on, so releasing
 * these gives nobody a page or a write by itself — if Notifying's
 * defaultEnabled (src/lib/plugins/bundled.ts) or its place in
 * mgm_plugin_enabled_for_org's default-off list changes, revisit.
 * Monitoring (RFC #454 § 7.1, #473): a microgrid's incidents, one incident
 * and the microgrid's rules, served by Monitoring's views through the GUI
 * host, and the route that sets one rule. The plugin is off for every
 * organization until a manager turns it on, and its incident pages show
 * only stored incidents, so releasing these gives nobody a write and shows
 * no incident by itself — if Monitoring's defaultEnabled
 * (src/lib/plugins/bundled.ts) or its place in mgm_plugin_enabled_for_org's
 * default-off list changes, revisit.
 * Site checks (RFC #525, ADR-013): a microgrid's runs of a checklist, one
 * run line by line and its print view, and the routes that import a
 * checklist, start a run, record a line, add a photo, submit a run and
 * export one. The plugin is off for every organization until a manager
 * turns it on, so releasing these gives nobody a page or a write by itself.
 * Worker routes (RFC #398 § 5): the routes pg_cron calls with the
 * scheduler's header secret, one per application job, each listed in
 * WORKER_ROUTES (src/lib/runtime/worker-routes.ts), which makes it a public
 * path in middleware. Notifying's delivery (#469) and Monitoring's
 * scheduled check (#472) are the first two. A run takes work only from
 * organizations with the plugin on, which is off until a manager turns it
 * on, so releasing a route sends nothing and checks no site by itself.
 */
const RELEASE_1_PAGE_ROUTES = [
  /^\/$/,
  /^\/(?:login|accept-invite|forgot-password|reset-password|no-access|setup)$/,
  /^\/review$/,
  /^\/organizations(?:\/[^/]+)?$/,
  /^\/communities(?:\/[^/]+)?$/,
  /^\/microgrids(?:\/[^/]+)?$/,
  /^\/microgrids\/[^/]+\/setup\/tenants$/,
  /^\/settings\/(?:profile|plugins|users|connected-apps)$/,
];

const RELEASE_2_PAGE_ROUTES = [
  // Setup hub (redirects to the edges tab).
  /^\/microgrids\/[^/]+\/setup$/,
  // Connection setup: configure + test the OpenEMS backend.
  /^\/microgrids\/[^/]+\/setup\/openems-backend$/,
  // Discovery and explicit registration (edge detail + shared devices).
  /^\/microgrids\/[^/]+\/setup\/edges(?:\/[^/]+(?:\/shared)?)?$/,
  // Tenant meter detail: assignment history, gaps, opening register.
  /^\/microgrids\/[^/]+\/setup\/tenants\/[^/]+$/,
];

const RELEASE_1_API_ROUTES = [
  /^\/api\/mgm\/bootstrap$/,
  /^\/api\/mgm\/health$/,
  /^\/api\/organizations(?:\/[^/]+(?:\/(?:plugins|delete-preview))?)?$/,
  /^\/api\/communities(?:\/[^/]+(?:\/delete-preview)?)?$/,
  /^\/api\/microgrids(?:\/[^/]+(?:\/delete-preview)?)?$/,
  /^\/api\/tenants\/(?:with-meter|[^/]+)$/,
  /^\/api\/users(?:\/invite|\/[^/]+(?:\/(?:profile|role|resend-invite|apps\/end))?)?$/,
];

const RELEASE_2_API_ROUTES = [
  // Connection save + safe test-without-save + discovery.
  /^\/api\/microgrids\/[^/]+\/openems-backend(?:\/(?:discover|test))?$/,
  // Explicit edge registration.
  /^\/api\/microgrids\/[^/]+\/edges\/register$/,
  // Edge device discovery and the delete-preview read DeleteEntityButton
  // fetches before it sends DELETE /api/edges/<id>. If DeleteEntityButton
  // stops fetching the preview first, delete-preview can come out of here.
  /^\/api\/edges(?:\/[^/]+(?:\/(?:discover-devices|delete-preview))?)?$/,
  // Device registration and reclassification.
  /^\/api\/devices(?:\/[^/]+)?$/,
  // Metering capability reads and writes.
  /^\/api\/metering\/readings$/,
  /^\/api\/tenants\/[^/]+\/assignments$/,
  /^\/api\/meter-readings\/opening$/,
];

const RELEASE_3_PAGE_ROUTES = [
  // Each microgrid's newest billing period, a tile on Today (the home page).
  /^\/billing$/,
  // Billing period list, detail, history, close checklist, send queue and
  // the tenants not billed.
  /^\/microgrids\/[^/]+\/billing(?:\/[^/]+(?:\/(?:history|close|send|not-billed))?)?$/,
  // Tariff setup.
  /^\/microgrids\/[^/]+\/setup\/rates$/,
  // Invoice branding for PDF exports.
  /^\/communities\/[^/]+\/invoice$/,
  // A community's stored invoice settings, as the billing.invoice-settings view (#310).
  /^\/communities\/[^/]+\/invoice\/settings$/,
];

const RELEASE_3_API_ROUTES = [
  // Tariffs.
  /^\/api\/rate-schedules(?:\/[^/]+)?$/,
  // Read-only review preview.
  /^\/api\/billing-review\/preview$/,
  // Billing periods: manual create, draft delete + operator close; audit + CSV
  // export; a draft's bills generated from meter data.
  /^\/api\/billing-periods(?:\/[^/]+(?:\/(?:audit-log|export-csv|close|generate-from-meters))?)?$/,
  // One tenant with no bill in a draft period, billed from readings typed by hand.
  /^\/api\/billing-periods\/[^/]+\/tenants\/[^/]+\/bill-from-readings$/,
  // Line items: manual paid/unpaid, PDF invoice, usage corrections, one bill regenerated.
  /^\/api\/billing-line-items\/[^/]+(?:\/(?:payment-status|pdf|usage|regenerate))?$/,
  // Invoice branding backing the PDF renderer.
  /^\/api\/communities\/[^/]+\/invoice-config$/,
  /^\/api\/communities\/[^/]+\/invoice-preview$/,
  /^\/api\/communities\/[^/]+\/invoice-logo$/,
];

const RELEASE_4_PAGE_ROUTES = [
  /^\/payment\/callback$/,
  /^\/organizations\/[^/]+\/payments$/,
  // Community payment configuration (org default + override states).
  /^\/communities\/[^/]+\/payment$/,
  // A billing period's bills and one bill's payment attempts (?bill=), as
  // the payments.bill-attempts view.
  /^\/microgrids\/[^/]+\/billing\/[^/]+\/payments$/,
  // The community's payment readiness, as the payments.payment-setup view.
  /^\/microgrids\/[^/]+\/billing\/[^/]+\/payment-setup$/,
  // Stable customer-facing payment-link indirection (no session).
  /^\/p\/[^/]+$/,
];

const RELEASE_4_API_ROUTES = [
  // Stable MGM payment link (compat: legacy long URLs kept).
  /^\/api\/billing-line-items\/[^/]+\/pay$/,
  // Pesapal IPN webhook (unauthenticated server-to-server).
  /^\/api\/payments\/ipn$/,
  // Payment attempts: refresh, reconcile, worker.
  /^\/api\/payments\/attempts\/[^/]+\/(?:refresh|reconcile)$/,
  /^\/api\/payments\/reconcile-worker$/,
  // Org-default merchant accounts + community overrides.
  /^\/api\/organizations\/[^/]+\/payment-accounts(?:\/[^/]+)?$/,
  /^\/api\/communities\/[^/]+\/payment(?:\/override)?$/,
];

const OPERATIONS_PAGE_ROUTES = [
  /^\/microgrids\/[^/]+\/operations$/,
  // What the site saved, the billing.savings view shown under the day.
  /^\/microgrids\/[^/]+\/operations\/savings$/,
];

// The GUI host's page that opens a navigation entry by its id
// (src/app/(gui)/go/[nav]/page.tsx). It sends the person on only to another
// released page, because go.ts checks each target here; if that check goes,
// revisit.
const GUI_HOST_PAGE_ROUTES = [/^\/go\/[^/]+$/];

// The GUI host (src/app/api/gui/). Each name here is a release decision in the
// pull request that adds its route.
const GUI_HOST_API_ROUTES = [/^\/api\/gui\/(?:view|prepare|signals|search|manifest|catalog|agent\/places)$/];

// Install metadata browsers fetch on their own: the web app manifest
// (src/app/manifest.ts). The icons it and the root layout name are static
// image files that the middleware matcher skips, so they need no entry; if
// the matcher stops skipping them, list them here.
const PUBLIC_METADATA_ROUTES = [
  /^\/manifest\.webmanifest$/,
];

const OPERATIONS_API_ROUTES = [
  // Grid tariff versions (add, delete) and savings settings (upsert) that
  // value the operations view's solar savings and battery arbitrage.
  /^\/api\/microgrids\/[^/]+\/grid-tariffs(?:\/[^/]+)?$/,
  /^\/api\/microgrids\/[^/]+\/savings-settings$/,
];

const EMAIL_SENDER_PAGE_ROUTES = [/^\/organizations\/[^/]+\/email$/, /^\/auth\/confirm$/];

const EMAIL_SENDER_API_ROUTES = [
  /^\/api\/organizations\/[^/]+\/email-sender$/,
  /^\/api\/auth\/sign-in-link$/,
];

// The tenant home, the month, the day and the tenant's connected apps. The
// unit, month and date are query parameters, never path segments, so each
// page is exactly one path.
const TENANT_APP_PAGE_ROUTES = [/^\/my(?:\/usage(?:\/day)?|\/apps)?$/];

// Give access (POST), remove one access by its id (DELETE), and end one of
// that person's connected apps (POST, #273).
const TENANT_ACCESS_API_ROUTES = [/^\/api\/tenants\/[^/]+\/access(?:\/[^/]+(?:\/apps\/end)?)?$/];

// The list of a microgrid's investigations, one investigation by its id and
// the assistant's run of it (a section under that page, #133 A3-10), all
// served by views of the operations plugin.
const INVESTIGATION_PAGE_ROUTES = [/^\/microgrids\/[^/]+\/investigations(?:\/[^/]+(?:\/run)?)?$/];

// Start one (POST on the collection), and cancel, continue or ask the assistant
// about a running one (#133 A3-8; the assistant is off for every organization
// until a manager turns it on, and the run is the scripted double unless the installation holds a model key, A3-12).
const INVESTIGATION_API_ROUTES = [/^\/api\/microgrids\/[^/]+\/investigations(?:\/[^/]+\/(?:cancel|continue|assist))?$/];

// A person's own subscriptions in an organization, served by the
// notifying.subscriptions view.
const NOTIFYING_PAGE_ROUTES = [/^\/organizations\/[^/]+\/notifications$/];

// Subscribe, unsubscribe and the test send, each a POST (#470).
const NOTIFYING_API_ROUTES = [/^\/api\/organizations\/[^/]+\/notifying\/(?:subscribe|unsubscribe|test-send)$/];

// A microgrid's incidents, one incident by its id, and the microgrid's rules,
// served by Monitoring's views (#473).
const MONITORING_PAGE_ROUTES = [/^\/microgrids\/[^/]+\/(?:incidents(?:\/[^/]+)?|setup\/monitoring)$/];

// Set one rule of a microgrid (PUT, #473).
const MONITORING_API_ROUTES = [/^\/api\/microgrids\/[^/]+\/monitoring\/rules$/];

// The ERPNext setup page, its mapping tab and its postings, served by the
// erpnext.setup, erpnext.mapping and erpnext.postings views (RFC #494 § 6.3).
const ERPNEXT_PAGE_ROUTES = [/^\/organizations\/[^/]+\/erpnext(?:\/(?:mapping|postings))?$/];

// Save an organization's ERPNext connection (PUT) and test it (POST),
// erpnext.save-connection and erpnext.test-connection (RFC #494 § 4.3, § 14
// amendment 10); save its account mapping (PUT), erpnext.save-mapping (RFC
// #494 § 7); choose what MGM records (PUT), erpnext.save-selection; retry a
// posting (POST), erpnext.retry-posting; and open a posting's document in
// the books (GET, a redirect; RFC #494 § 6.3). The plugin is off for every
// organization until a manager turns it on.
const ERPNEXT_API_ROUTES = [
  /^\/api\/organizations\/[^/]+\/erpnext\/(?:connection|test|mapping|selection|postings\/[^/]+\/(?:retry|document))$/,
];

// Site checks (RFC #525, ADR-013, slices 1 and 2): a microgrid's runs, one
// run line by line, and its print view, page.tsx pages under
// microgrids/[id]/.
const SITE_CHECKS_PAGE_ROUTES = [/^\/microgrids\/[^/]+\/checks(?:\/[^/]+(?:\/print)?)?$/];

// Import a checklist (POST), checks.import-checklist; start a run (POST),
// checks.start-run; record a line (PUT), checks.record-result; add a photo
// to it (POST), checks.add-photo; submit a run (POST), checks.submit-run;
// and a run's JSON export (GET). The plugin is off for every organization
// until a manager turns it on, so releasing these gives nobody a page or a
// write by itself — if Site checks' defaultEnabled
// (src/lib/plugins/bundled.ts) or its place in mgm_plugin_enabled_for_org's
// default-off list changes, revisit.
const SITE_CHECKS_API_ROUTES = [
  /^\/api\/checks\/(?:organizations\/[^/]+\/checklists|microgrids\/[^/]+\/runs|results\/[^/]+(?:\/photos)?|runs\/[^/]+\/(?:submit|export))$/,
];

// Sign-in for clients that are not a browser (#271, ADR-008): the page
// Supabase Auth sends a person to for consent, the page that shows the
// terminal its sign-in code, and Connected apps for everyone, staff and
// tenant-only people alike (#273).
const CLIENT_SIGN_IN_PAGE_ROUTES = [/^\/oauth\/(?:consent|code|apps)$/];

// What `mgm login` asks before anyone is signed in, the route that records
// the person's approval on the consent page, `mgm logout`'s route, and the
// route Connected apps revokes one app through (DELETE, by the client's id).
const CLIENT_SIGN_IN_API_ROUTES = [/^\/api\/auth\/(?:discovery|logout|oauth\/approvals|connected-apps\/[^/]+)$/];

// The workers view (org.workers), served through the GUI host.
const WORKERS_PAGE_ROUTES = [/^\/workers$/];

// Pause and resume a duty (org.pause-worker, org.resume-worker).
const WORKERS_API_ROUTES = [/^\/api\/mgm\/workers\/(?:pause|resume)$/];

// The application jobs' routes (WORKER_ROUTES), each POST only: Notifying's
// delivery (#469), Monitoring's scheduled check (#472) and the ERPNext
// plugin's job (RFC #494), which pg_cron calls with the scheduler's header
// secret. The ERPNext job takes nothing from an organization until a
// manager turns the plugin on, saves and verifies a connection and turns a
// mode on, so releasing its route sends nothing anywhere by itself.
const WORKER_JOB_API_ROUTES = [/^\/api\/workers\/(?:notifying-deliver|monitoring-evaluate|erpnext-sync)$/];

export function isReleasedRoute(pathname: string): boolean {
  const path = pathname.replace(/\/$/, "") || "/";
  return [
    ...RELEASE_1_PAGE_ROUTES,
    ...RELEASE_2_PAGE_ROUTES,
    ...RELEASE_3_PAGE_ROUTES,
    ...RELEASE_4_PAGE_ROUTES,
    ...OPERATIONS_PAGE_ROUTES,
    ...GUI_HOST_PAGE_ROUTES,
    ...EMAIL_SENDER_PAGE_ROUTES,
    ...TENANT_APP_PAGE_ROUTES,
    ...INVESTIGATION_PAGE_ROUTES,
    ...NOTIFYING_PAGE_ROUTES,
    ...MONITORING_PAGE_ROUTES,
    ...ERPNEXT_PAGE_ROUTES,
    ...SITE_CHECKS_PAGE_ROUTES,
    ...CLIENT_SIGN_IN_PAGE_ROUTES,
    ...WORKERS_PAGE_ROUTES,
    ...PUBLIC_METADATA_ROUTES,
    ...RELEASE_1_API_ROUTES,
    ...RELEASE_2_API_ROUTES,
    ...RELEASE_3_API_ROUTES,
    ...RELEASE_4_API_ROUTES,
    ...GUI_HOST_API_ROUTES,
    ...OPERATIONS_API_ROUTES,
    ...EMAIL_SENDER_API_ROUTES,
    ...TENANT_ACCESS_API_ROUTES,
    ...INVESTIGATION_API_ROUTES,
    ...NOTIFYING_API_ROUTES,
    ...MONITORING_API_ROUTES,
    ...ERPNEXT_API_ROUTES,
    ...SITE_CHECKS_API_ROUTES,
    ...CLIENT_SIGN_IN_API_ROUTES,
    ...WORKERS_API_ROUTES,
    ...WORKER_JOB_API_ROUTES,
  ].some((pattern) => pattern.test(path));
}
