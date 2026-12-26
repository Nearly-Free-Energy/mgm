/**
 * bundled.ts — trusted MGM plugin catalog for Release 1 (issue #3).
 *
 * Client-safe: no server imports. Server routes and UI share these definitions
 * so Settings, navigation, and mutation gates cannot drift from each other.
 * Database state lives in `mgm_plugins`. A missing row means the plugin's
 * `defaultEnabled`, which is "enabled" for every plugin but the tenant app,
 * the operations plugin, the assistant, Notifying, Monitoring, ERPNext and
 * Site checks, so
 * existing deployments keep working without a backfill.
 */

export const ORGANIZATION_DIRECTORY_PLUGIN_NAME =
  "organization-directory" as const;
export const COMMUNITY_MANAGEMENT_PLUGIN_NAME =
  "community-management" as const;
export const METERING_PLUGIN_NAME = "metering" as const;
export const BILLING_PLUGIN_NAME = "billing" as const;
export const PAYMENTS_PLUGIN_NAME = "payments" as const;
export const PESAPAL_PLUGIN_NAME = "pesapal" as const;
export const TENANT_APP_PLUGIN_NAME = "tenant-app" as const;
export const OPERATIONS_PLUGIN_NAME = "operations" as const;
export const ASSISTANT_PLUGIN_NAME = "assistant" as const;
export const NOTIFYING_PLUGIN_NAME = "notifying" as const;
export const MONITORING_PLUGIN_NAME = "monitoring" as const;
export const ERPNEXT_PLUGIN_NAME = "erpnext" as const;
export const SITE_CHECKS_PLUGIN_NAME = "site-checks" as const;

export type MgmPluginName =
  | typeof ORGANIZATION_DIRECTORY_PLUGIN_NAME
  | typeof COMMUNITY_MANAGEMENT_PLUGIN_NAME
  | typeof METERING_PLUGIN_NAME
  | typeof BILLING_PLUGIN_NAME
  | typeof PAYMENTS_PLUGIN_NAME
  | typeof PESAPAL_PLUGIN_NAME
  | typeof TENANT_APP_PLUGIN_NAME
  | typeof OPERATIONS_PLUGIN_NAME
  | typeof ASSISTANT_PLUGIN_NAME
  | typeof NOTIFYING_PLUGIN_NAME
  | typeof MONITORING_PLUGIN_NAME
  | typeof ERPNEXT_PLUGIN_NAME
  | typeof SITE_CHECKS_PLUGIN_NAME;

export const ORGANIZATION_DIRECTORY_PLUGIN_VERSION = "0.1.0";
export const COMMUNITY_MANAGEMENT_PLUGIN_VERSION = "0.1.0";
export const METERING_PLUGIN_VERSION = "0.1.0";
export const BILLING_PLUGIN_VERSION = "0.1.0";
export const PAYMENTS_PLUGIN_VERSION = "0.1.0";
export const PESAPAL_PLUGIN_VERSION = "0.1.0";
export const TENANT_APP_PLUGIN_VERSION = "0.1.0";
export const OPERATIONS_PLUGIN_VERSION = "0.1.0";
export const ASSISTANT_PLUGIN_VERSION = "0.1.0";
export const NOTIFYING_PLUGIN_VERSION = "0.1.0";
export const MONITORING_PLUGIN_VERSION = "0.1.0";
export const ERPNEXT_PLUGIN_VERSION = "0.1.0";
export const SITE_CHECKS_PLUGIN_VERSION = "0.1.0";

/**
 * The capabilities a catalog entry may list in `provides`. Each is named as a
 * behaviour, a verb phrase saying what the platform lets people, devices and
 * software do ("Measure Energy Use"), never as a domain noun ("Metering"), so
 * a capability keeps its name when its implementation changes: OpenEMS
 * measures energy use today and another metering source may tomorrow. The
 * names and their groups follow Nearly Free Energy's microgrid capability
 * map, which is not published, so this list is the source of truth in the
 * repository: a name is added or changed here, and the map follows. A plugin
 * is named for what people turn on and off, and may provide several
 * capabilities; one capability may be provided by several plugins (a
 * capability and its provider, as Payments and Pesapal). A plugin that is an
 * application on top of others (the tenant app, the assistant) provides none.
 * Add a capability here, in its group, before a plugin lists it; one MGM
 * needs that the map does not name yet goes in the last group, named the
 * same way, and moves when the map gains it.
 */
export const MGM_CAPABILITIES = [
  // Energy and reliability.
  "Measure Energy Use",
  "Observe Energy Flows",
  "Monitor Equipment Health",
  "Control Equipment",
  "Dispatch Stored Energy",
  "Detect Grid Outages",
  "Forecast Demand & Generation",
  "Optimize Energy Use",
  // Commercial and customer.
  "Configure Tariffs",
  "Calculate Charges",
  "Issue Invoices",
  "Collect Payments",
  "Vend Energy Credit",
  "Manage Customer Accounts",
  "Notify Customers & Operators",
  // Field and device operations.
  "Register Devices",
  "Provision Devices",
  "Commission Devices",
  "Configure Devices",
  "Monitor Device Connectivity",
  "Update Device Software",
  "Diagnose Device Faults",
  // Extensible, future domain capabilities.
  "Coordinate EV Charging",
  "Shift Flexible Demand",
  "Schedule Flexible Loads",
  "Manage Energy Communities",
  // The platform kernel.
  "Load Plugins",
  "Compose Services",
  "Publish / Subscribe Events",
  "Manage Configuration",
  "Manage Identity & Access",
  "Persist Data",
  "Observe Platform Health",
  // Not on the map yet. Manage Sites: the communities and microgrids an
  // organization serves. An MGM community is a place that groups microgrids
  // and shares no energy between its members, so community management does
  // not provide Manage Energy Communities; if it comes to manage energy
  // sharing, it provides that one too. Value Energy Savings: valuing a
  // site's operation against what it pays the grid.
  "Manage Sites",
  "Value Energy Savings",
] as const;

export type MgmCapability = (typeof MGM_CAPABILITIES)[number];

/**
 * The kinds of core record whose owning organization MGM can resolve. Kept
 * here, in a file with no imports, so client code can name a kind.
 * GateTarget in src/lib/runtime/gate.ts has one case per kind, and
 * gate.test.ts fails while the two lists differ, so add a kind to both in
 * the same change.
 */
export const CORE_ENTITY_KINDS = [
  "organization",
  "community",
  "microgrid",
  "edge",
  "device",
  "tenant",
  "rateSchedule",
  "billingPeriod",
  "lineItem",
  "paymentAttempt",
] as const;

export type CoreEntityKind = (typeof CORE_ENTITY_KINDS)[number];

/**
 * The entity kind the operations plugin declares: one investigation, by its
 * id (#133 A2-13, ADR-007 decision 9). It is a plugin's own kind, not a core
 * one, so a record outside the plugin gate's resolver: the host resolves it
 * through the `organizationOf` the plugin contributes (surface `entities`).
 * Written here, in a file with no imports, because the catalog's pages name
 * it and the surface module that contributes it is server-only.
 */
export const OPERATION_ENTITY_KIND = "operations.operation" as const;

/**
 * The entity kind Monitoring declares: one incident, by its id (#473; RFC
 * #454 § 7.1). Its own kind, resolved as the operations kind is, through the
 * `organizationOf` Monitoring contributes (src/lib/monitoring/surface.ts).
 * Written here for the same reason: the catalog's pages name it.
 */
export const MONITORING_INCIDENT_ENTITY_KIND = "monitoring.incident" as const;

/**
 * The entity kind the site checks plugin declares for its pages: one run of
 * a checklist at a microgrid, by its id (RFC #525, ADR-013). Its own kind,
 * resolved through the `organizationOf` the plugin contributes
 * (src/lib/site-checks/surface.ts). Written here because the catalog's
 * pages name it.
 */
export const SITE_CHECKS_RUN_ENTITY_KIND = "checks.run" as const;

/**
 * A plugin's own entity kind, namespaced by its alias ("operations.operation").
 * A catalog page may name one only when its owner's alias is the namespace
 * (catalog-pages.test.ts), and only a plugin that declares it in its
 * contribution's `entities` resolves a segment of it (contribution-schema.ts
 * accepts a kind a plugin declares nowhere but its own alias).
 */
export type PluginEntityKind = `${string}.${string}`;

/** What a catalog page's bracketed segment may be: a core kind or its plugin's own. */
export type CatalogEntityKind = CoreEntityKind | PluginEntityKind;

/** A signed-in page a plugin owns, with the entity kind of each segment. */
export interface CatalogPage {
  /** The route as spelled under src/app, with route-group folders left out. */
  path: string;
  /**
   * The kind of every bracketed segment, keyed by its name, in path order. A
   * kind that is not a core one is the owning plugin's own (its alias is its
   * prefix), declared in that plugin's surface `entities`.
   */
  params: Readonly<Record<string, CatalogEntityKind>>;
  /**
   * "view" when a contributed GUI view serves the path and no page.tsx
   * exists; absent when a page.tsx serves it. catalog-pages.test.ts checks
   * this against src/app.
   */
  servedBy?: "view";
}

export interface BundledPlugin {
  name: MgmPluginName;
  /**
   * Short prefix for the ids this plugin names, as in "billing.period":
   * lowercase letters, digits and hyphens, starting with a letter, and
   * unique in the catalog. bundled.test.ts checks both. getPluginByAlias
   * finds the plugin from it.
   */
  alias: string;
  version: string;
  displayName: string;
  description: string;
  dependencies: MgmPluginName[];
  /** Core plugins own the admin surface itself and cannot be disabled. */
  core: boolean;
  /**
   * Whether the plugin is on for an organization that has no `mgm_plugins`
   * row for it. Absent means true. `false` makes the plugin off until an
   * operator turns it on for each organization (the tenant app, RFC
   * mgm#197 § 3, the operations plugin, #133, the assistant, ADR-007
   * decision 5, and Notifying and Monitoring, RFC #454 § 3.3). The database
   * answers the
   * same question in `mgm_plugin_enabled_for_org`, which lists these plugins
   * by name; the gate, the GUI host and the composers read plugin state
   * there, Settings → Plugins reads it here (resolvePluginStatuses). If a
   * plugin's default changes, change that function's list in a new migration
   * in the same commit: default-off-plugins.test.ts fails while the two
   * lists differ.
   */
  defaultEnabled?: false;
  /**
   * The capabilities this plugin provides, from MGM_CAPABILITIES: what it
   * lets people do, not the features or records it has. Empty for an
   * application on top of other plugins.
   */
  provides: MgmCapability[];
  routes: string[];
  /**
   * The signed-in pages this plugin owns. getRouteOwner reads each path as
   * an ownership prefix too; matchCatalogPage finds the page for a URL.
   */
  pages: readonly CatalogPage[];
  tables: string[];
}

export const ORGANIZATION_DIRECTORY_PLUGIN: BundledPlugin = {
  name: ORGANIZATION_DIRECTORY_PLUGIN_NAME,
  alias: "org",
  version: ORGANIZATION_DIRECTORY_PLUGIN_VERSION,
  displayName: "Organization directory",
  description:
    "Organizations, membership roles, user invitations, and organization settings.",
  dependencies: [],
  core: true,
  provides: ["Manage Identity & Access", "Manage Configuration"],
  routes: [
    "/",
    "/organizations",
    "/settings",
    "/setup",
    "/api/mgm/bootstrap",
    // The workers view and pausing and resuming a duty (#462, RFC #398 § 4.12).
    "/workers",
    "/api/mgm/workers",
    // Sign-in by email link (RFC #186).
    "/api/auth",
    "/api/organizations",
    "/api/users",
    // The GUI host's routes, which serve every plugin's contributions to the signed-in person.
    "/api/gui",
    // The GUI host's page that opens any plugin's navigation entry by its id.
    "/go",
  ],
  pages: [
    // Today, the home page, as the org.today view.
    { path: "/", params: {}, servedBy: "view" },
    { path: "/organizations", params: {} },
    { path: "/organizations/[id]", params: { id: "organization" } },
    { path: "/organizations/[id]/email", params: { id: "organization" } },
    { path: "/settings/profile", params: {} },
    { path: "/settings/users", params: {} },
    { path: "/settings/plugins", params: {} },
    // The person's own connected apps, with Revoke (#273).
    { path: "/settings/connected-apps", params: {} },
    // Every worker of the installation, as the org.workers view, for a super admin (#462).
    { path: "/workers", params: {}, servedBy: "view" },
  ],
  tables: ["organizations", "user_roles", "user_profiles", "mgm_plugins", "organization_email_senders"],
};

export const COMMUNITY_MANAGEMENT_PLUGIN: BundledPlugin = {
  name: COMMUNITY_MANAGEMENT_PLUGIN_NAME,
  alias: "community",
  version: COMMUNITY_MANAGEMENT_PLUGIN_VERSION,
  displayName: "Community management",
  description:
    "Communities, microgrids, tenants, and hierarchy operations for one organization.",
  dependencies: [ORGANIZATION_DIRECTORY_PLUGIN_NAME],
  core: false,
  // Manage Customer Accounts includes giving a tenant sign-in access to their
  // unit, so the organization directory's Manage Identity & Access is staff
  // access only.
  provides: ["Manage Sites", "Manage Customer Accounts"],
  routes: [
    "/communities",
    "/microgrids",
    "/api/communities",
    "/api/microgrids",
    "/api/tenants",
  ],
  pages: [
    { path: "/communities", params: {} },
    { path: "/communities/[id]", params: { id: "community" } },
    { path: "/microgrids", params: {} },
    // The setup index redirects to the first setup tab, whichever plugin owns
    // that tab, so it stays with the plugin that owns the microgrid.
    { path: "/microgrids/[id]/setup", params: { id: "microgrid" } },
    { path: "/microgrids/[id]/setup/tenants", params: { id: "microgrid" } },
    {
      path: "/microgrids/[id]/setup/tenants/[tenantId]",
      params: { id: "microgrid", tenantId: "tenant" },
    },
  ],
  tables: ["communities", "microgrids", "tenants"],
};

export const METERING_PLUGIN: BundledPlugin = {
  name: METERING_PLUGIN_NAME,
  alias: "metering",
  version: METERING_PLUGIN_VERSION,
  displayName: "Metering",
  description:
    "Connects each microgrid to its metering source (OpenEMS today): connection testing, meter discovery and registration, meter-to-tenant assignments, consumption reads and the site's day, for one organization.",
  dependencies: [COMMUNITY_MANAGEMENT_PLUGIN_NAME],
  core: false,
  // Plugin-enabled and connection-ready are separate states (issue #4): the
  // toggle below gates the metering surface, while per-microgrid readiness
  // is derived from the stored OpenEMS configuration plus a successful
  // connection test or discovery run. Disabling preserves all stored
  // configuration, assignments, and readings.
  provides: [
    "Measure Energy Use",
    "Observe Energy Flows",
    "Monitor Device Connectivity",
    "Register Devices",
  ],
  routes: [
    "/api/microgrids/[id]/openems-backend",
    "/api/microgrids/[id]/edges",
    "/api/edges",
    "/api/devices",
    "/api/tenants/[id]/assignments",
    "/api/metering",
    "/api/meter-readings",
    "/api/openems",
  ],
  pages: [
    // The Operations day, as the metering.site-day view.
    {
      path: "/microgrids/[id]/operations",
      params: { id: "microgrid" },
      servedBy: "view",
    },
    { path: "/microgrids/[id]/setup/edges", params: { id: "microgrid" } },
    {
      path: "/microgrids/[id]/setup/edges/[edgeId]",
      params: { id: "microgrid", edgeId: "edge" },
    },
    { path: "/microgrids/[id]/setup/edges/shared", params: { id: "microgrid" } },
    {
      path: "/microgrids/[id]/setup/openems-backend",
      params: { id: "microgrid" },
    },
  ],
  tables: ["devices", "edges", "tenant_devices", "meter_readings"],
};

export const BILLING_PLUGIN: BundledPlugin = {
  name: BILLING_PLUGIN_NAME,
  alias: "billing",
  version: BILLING_PLUGIN_VERSION,
  displayName: "Billing",
  description:
    "Tariffs, billing periods, tenant bills, invoices, and manual payments for one organization.",
  dependencies: [METERING_PLUGIN_NAME],
  core: false,
  // Billing reads metering data through the metering capability — never a
  // vendor client. Disabling preserves tariffs, periods, bills, invoices,
  // and payment history.
  // Collect Payments is its manual payments; Payments and its provider
  // collect online.
  provides: [
    "Configure Tariffs",
    "Calculate Charges",
    "Issue Invoices",
    "Collect Payments",
    "Value Energy Savings",
  ],
  routes: [
    "/api/rate-schedules",
    "/api/billing-periods",
    "/api/billing-line-items",
    "/api/billing-review",
    "/api/communities/[id]/invoice-config",
    "/api/communities/[id]/invoice-preview",
    "/api/communities/[id]/invoice-logo",
    // Grid tariffs and savings settings value a microgrid's own operations
    // (solar savings, battery arbitrage) against what it pays the grid.
    "/api/microgrids/[id]/grid-tariffs",
    "/api/microgrids/[id]/savings-settings",
  ],
  pages: [
    // Each microgrid's newest period, as the billing.current-periods view,
    // a tile on Today.
    { path: "/billing", params: {}, servedBy: "view" },
    // A microgrid's billing periods, as the billing.periods view.
    { path: "/microgrids/[id]/billing", params: { id: "microgrid" }, servedBy: "view" },
    // A period's review, as the billing.period-review view. It moved once no
    // parity row of the period-review screen was pending
    // (src/lib/billing/parity.ts, enforced by parity.test.ts).
    {
      path: "/microgrids/[id]/billing/[periodId]",
      params: { id: "microgrid", periodId: "billingPeriod" },
      servedBy: "view",
    },
    // A period's audit history, as the billing.period-history view.
    {
      path: "/microgrids/[id]/billing/[periodId]/history",
      params: { id: "microgrid", periodId: "billingPeriod" },
      servedBy: "view",
    },
    // The close checklist, as the billing.close-checklist view.
    {
      path: "/microgrids/[id]/billing/[periodId]/close",
      params: { id: "microgrid", periodId: "billingPeriod" },
      servedBy: "view",
    },
    // The send queue, as the billing.send-queue view.
    {
      path: "/microgrids/[id]/billing/[periodId]/send",
      params: { id: "microgrid", periodId: "billingPeriod" },
      servedBy: "view",
    },
    // The tenants with no bill for a period, as the billing.not-billed view,
    // a section of the period review.
    {
      path: "/microgrids/[id]/billing/[periodId]/not-billed",
      params: { id: "microgrid", periodId: "billingPeriod" },
      servedBy: "view",
    },
    { path: "/microgrids/[id]/setup/rates", params: { id: "microgrid" } },
    { path: "/communities/[id]/invoice", params: { id: "community" } },
    // A community's stored invoice settings, with the save prefilled from
    // them, as the billing.invoice-settings view (#310).
    {
      path: "/communities/[id]/invoice/settings",
      params: { id: "community" },
      servedBy: "view",
    },
    // The savings under the Operations day, as the billing.savings view.
    {
      path: "/microgrids/[id]/operations/savings",
      params: { id: "microgrid" },
      servedBy: "view",
    },
  ],
  tables: [
    "rate_schedules",
    "billing_periods",
    "billing_line_items",
    "billing_audit_log",
    "payment_events",
    "grid_tariffs",
    "microgrid_savings_settings",
  ],
};

export const PAYMENTS_PLUGIN: BundledPlugin = {
  name: PAYMENTS_PLUGIN_NAME,
  alias: "payments",
  version: PAYMENTS_PLUGIN_VERSION,
  displayName: "Payments",
  description:
    "Online payment checkout attempts, verification, receipts, and reconciliation for one organization. Billing stays usable without an online provider.",
  dependencies: [BILLING_PLUGIN_NAME],
  core: false,
  // Payments owns checkout attempts, reconciliation and audit history.
  // Disabling stops new checkouts but preserves history and reconciliation
  // of existing attempts.
  provides: ["Collect Payments"],
  routes: [
    "/api/payments",
    "/api/billing-line-items/[id]/pay",
    "/api/organizations/[id]/payment-accounts",
    "/api/communities/[id]/payment",
  ],
  pages: [
    { path: "/organizations/[id]/payments", params: { id: "organization" } },
    { path: "/communities/[id]/payment", params: { id: "community" } },
    // A billing period's bills and one bill's payment attempts, as the
    // payments.bill-attempts view, shown as a tab of billing's period review.
    {
      path: "/microgrids/[id]/billing/[periodId]/payments",
      params: { id: "microgrid", periodId: "billingPeriod" },
      servedBy: "view",
    },
    // The community's payment readiness, with the link to its Payment page,
    // as the payments.payment-setup view, a section of billing's send queue.
    {
      path: "/microgrids/[id]/billing/[periodId]/payment-setup",
      params: { id: "microgrid", periodId: "billingPeriod" },
      servedBy: "view",
    },
  ],
  tables: [
    "payment_merchant_accounts",
    "community_payment_overrides",
    "payment_attempts",
    "payment_receipts",
    "payment_notifications",
  ],
};

export const PESAPAL_PLUGIN: BundledPlugin = {
  name: PESAPAL_PLUGIN_NAME,
  alias: "pesapal",
  version: PESAPAL_PLUGIN_VERSION,
  displayName: "Pesapal",
  description:
    "Pesapal provider implementation for the Payments capability (sandbox/live checkout, transaction lookup, notification parsing).",
  dependencies: [PAYMENTS_PLUGIN_NAME],
  core: false,
  // Pesapal supplies the provider implementation; credentials, API types and
  // status mappings stay inside this plugin. Disabling stops new Pesapal
  // checkouts but preserves history.
  // A provider of Payments' capability, so it lists the same one.
  provides: ["Collect Payments"],
  routes: ["/api/payments/ipn"],
  pages: [],
  tables: [],
};

export const TENANT_APP_PLUGIN: BundledPlugin = {
  name: TENANT_APP_PLUGIN_NAME,
  alias: "tenant",
  version: TENANT_APP_PLUGIN_VERSION,
  displayName: "Tenant app",
  description:
    "A tenant's own view of their unit, its meters and their use by day and hour, for the tenants the organization gives access to. Off until it is turned on for the organization.",
  dependencies: [METERING_PLUGIN_NAME, COMMUNITY_MANAGEMENT_PLUGIN_NAME],
  core: false,
  // Off without a state row: an operator turns it on for the organizations
  // whose tenants get the app (RFC mgm#197 § 3).
  defaultEnabled: false,
  // Read-only for tenants. It reads tenants and their meter assignments
  // through the tenant's own row-level access, and its meters' use through
  // the metering provider registry; what that read takes on the service
  // role, and why, is in src/lib/tenant-app/infrastructure/usage-source.ts.
  // It owns no API route: its views are read through /api/gui/view. Giving
  // a tenant access is community management's (/api/tenants).
  // An application on top of metering and community management, so it
  // provides no capability of its own.
  provides: [],
  routes: [],
  // Each page's unit comes from the query, not the path, so no page has a
  // bracketed segment.
  pages: [
    // The tenant's home, as the tenant.home view.
    { path: "/my", params: {}, servedBy: "view" },
    // The unit's use per day, as the tenant.usage-month view (?month=YYYY-MM).
    { path: "/my/usage", params: {}, servedBy: "view" },
    // One day's use per hour, as the tenant.usage-day view (?date=YYYY-MM-DD).
    { path: "/my/usage/day", params: {}, servedBy: "view" },
    // The tenant's connected apps, as the tenant.connected-apps view; each
    // links to /oauth/apps, a host page, to revoke (#273).
    { path: "/my/apps", params: {}, servedBy: "view" },
  ],
  tables: [],
};

export const OPERATIONS_PLUGIN: BundledPlugin = {
  name: OPERATIONS_PLUGIN_NAME,
  // ADR-007 names the plugin "operations"; its gate code is therefore
  // operations_disabled. The display name differs because metering already
  // owns a page called Operations (/microgrids/[id]/operations, the site's
  // day), which a switch named "Operations" in Settings would read as.
  alias: "operations",
  version: OPERATIONS_PLUGIN_VERSION,
  displayName: "Investigations",
  description:
    "Investigations of a site's day: read a finished day from the metering source, keep what was read, and answer from it with citations. Off until an organization manager turns it on; stored investigations stay readable while it is off.",
  // Community management only, not metering: an investigation of a site
  // whose organization has metering off records metering's refusal as
  // evidence (docs/investigation-cases.md, case C14), and
  // validatePluginToggle would refuse that setup if this listed metering. If
  // that case stops expecting the refusal as evidence, revisit.
  dependencies: [COMMUNITY_MANAGEMENT_PLUGIN_NAME],
  core: false,
  // Off without a state row (#133): investigations share one
  // installation-wide evidence budget and retention pass across
  // organizations (ADR-007 decision 3; investigation-evidence.md Q5), so
  // each organization opts in. If the budget becomes per organization,
  // revisit. Off also keeps it from blocking community management from
  // being turned off: validatePluginToggle counts a dependent with no row
  // at its default.
  defaultEnabled: false,
  // The nearest name on the map for investigations, though most of
  // docs/investigation-cases.md asks why a site went dark (grid cuts, the
  // battery floor, gateway gaps) rather than which device is faulty. If the
  // map gains a name for explaining a site's day, use that instead.
  provides: ["Diagnose Device Faults"],
  // Its tables arrive with migration 20261126190000 (#133 A2-8) and its
  // composers, composeOperations and composeOperationsReader
  // (src/lib/operations/compose.ts), with A2-11 and A2-13. Its three write
  // routes, start, cancel and continue (POST, under this prefix), are the
  // actions of its views (src/lib/operations/surface.ts).
  routes: ["/api/microgrids/[id]/investigations"],
  // Both pages are served by a view. The second's `operationId` is the
  // plugin's own kind, resolved through the `organizationOf` it contributes
  // (ADR-007 decision 9; docs/cordis-runtime.md § "Catalog pages").
  pages: [
    // The microgrid's investigations, newest first, as the operations.investigations view.
    { path: "/microgrids/[id]/investigations", params: { id: "microgrid" }, servedBy: "view" },
    // One stored investigation, as the operations.investigation view.
    {
      path: "/microgrids/[id]/investigations/[operationId]",
      params: { id: "microgrid", operationId: OPERATION_ENTITY_KIND },
      servedBy: "view",
    },
    // The assistant's run of that investigation, a section under it, as the
    // operations.investigation-run view (#133 A3-10).
    {
      path: "/microgrids/[id]/investigations/[operationId]/run",
      params: { id: "microgrid", operationId: OPERATION_ENTITY_KIND },
      servedBy: "view",
    },
  ],
  tables: ["operations", "operation_evidence", "operation_agent_runs"],
};

export const ASSISTANT_PLUGIN: BundledPlugin = {
  name: ASSISTANT_PLUGIN_NAME,
  // Its gate code is assistant_disabled. The GUI host asks this gate, as a
  // write, before every step of an agent client about one organization
  // (assistantGate in src/lib/gui/host/server/agent.ts, ADR-007 decision 5).
  alias: "assistant",
  version: ASSISTANT_PLUGIN_VERSION,
  displayName: "Assistant",
  description:
    "Lets the person's own assistant read this organization's places and the views and signals marked for an assistant, through MGM's assistant bridge. Through the bridge that assistant can also read the list of actions MGM offers in this organization: each action's description and whether it is available here, which can show whether a plugin is on. The list is about the organization as a whole, never about one record such as a tenant, a bill, a payment or a person, and that assistant cannot run an action. What it reads goes to that assistant's model provider, which is separate from the rest of this text. This switch is also this organization's consent for MGM's own assistant (Ask the assistant, on an investigation) to send that investigation's data to Anthropic (api.anthropic.com) with the key this installation holds, and there is no other setting. Nothing is sent until a person confirms a run, and the confirmation names the provider, the model and what is sent. A run sends MGM's fixed instructions and tool definitions, the conversation so far, the investigation's readings (including each tenant meter's counter readings, by device id) and values calculated from them, closed codes and citations, device types, dates, the time zone, the ids of this organization, community, microgrid, edges and devices, the ids of the investigation and its evidence records, and OpenEMS edge and component ids, and may include the names of this organization, community, microgrid and edges. Devices go by id only. It never sends device names, tenant names, ids or contact details, billing or payment data, the EMS address or user name, staff ids, anything a person typed or any credential. Anthropic also sees this installation's address, the time and size of each call and the model requested. Anthropic's own terms govern how long it keeps a call (unverified: content its safety systems flag may be kept longer, up to two years). MGM stores only a closed record of each run, never what was sent or answered. Off until an organization manager turns it on.",
  // None. It reads only through the GUI host, which asks the gate of each
  // view's and watcher's own plugin as for a page, and no other plugin
  // depends on it (ADR-007 decision 5). If it comes to read a plugin's
  // records itself, list that plugin here.
  dependencies: [],
  core: false,
  // Off without a state row: sending an organization's data to a model
  // provider is that organization's choice (ADR-007 decision 5).
  defaultEnabled: false,
  provides: [],
  // Its route is the GUI host's (GET /api/gui/agent/places, under /api/gui,
  // which the organization directory owns), and it has no page, view or
  // table. MGM's own model provider registers into the root's
  // `modelProviders` only while the installation's model credential is set
  // (src/lib/assistant-models/anthropic-plugin.ts, ADR-007 decision 5), so it
  // is not part of this entry. The description above is the one consent
  // copy: ADR-009 decision 5 (chosen by tushabe on 1 December 2026) is one
  // switch, so this plugin's being on is the organization's consent to MGM's
  // own assistant sending an investigation's data to the provider, with no
  // setting of the harness's own, and the Ask the assistant step names the
  // provider, the model and what is sent for each run, and a run starts only
  // with the digest of that step (#411; src/lib/operations/surface/
  // assist-notice.ts). It lists what ADR-009 decision 5 lists and names the
  // organization's, community's, microgrid's and edges' names that ADR-007
  // decision 6 admits. If either list changes, a second provider is added, or
  // a setting of the harness's own is added, change this together with
  // assistant-models/__tests__/consent-copy.test.ts and the ADR.
  // Its sentences about the list of actions (#427) say what the catalog
  // route gives an agent client (buildActionCatalog in
  // src/lib/gui/host/server/catalog.ts): one organization's catalog behind
  // this plugin's gate, each action as MGM describes it with its release and
  // plugin-gate reasons, `entity=` refused and no action's available() asked,
  // and nothing prepared (prepareAction). MGM's own assistant does not read
  // the catalog. "Can show whether a plugin is on" and not "shows which
  // plugins are on": Pesapal, the tenant app and this plugin contribute no
  // action, and every Payments action stays available while Payments is off
  // (whilePluginOff, WHILE_OFF_ACTIONS in gui/__tests__/gui-surface.test.ts).
  // If an agent client comes to ask about an entity, an action's available()
  // is asked for it, or another assistant reads the catalog, change those
  // sentences, the test and docs/plugins/assistant.md.
  routes: [],
  pages: [],
  tables: [],
};

export const NOTIFYING_PLUGIN: BundledPlugin = {
  name: NOTIFYING_PLUGIN_NAME,
  // Its gate code is notifying_disabled (RFC #454 § 1).
  alias: "notifying",
  version: NOTIFYING_PLUGIN_VERSION,
  displayName: "Notifying",
  description:
    "Sends this organization's staff, by email, the notices they subscribe to: what another plugin hands over when something happens, such as a site's incident. Each person subscribes themself, and only staff of the organization receive a notice. Off until an organization manager turns it on.",
  // The organization directory only, as community management (RFC #454 §
  // 3.2): Notifying knows no producer, and a producer does not depend on it
  // either, so an organization can turn Notifying off while a producer is
  // on (§ 3.3). If it comes to read a plugin's records itself, list that
  // plugin here.
  dependencies: [ORGANIZATION_DIRECTORY_PLUGIN_NAME],
  core: false,
  // Off without a state row (RFC #454 § 3.3): it makes MGM send mail in the
  // organization's name on a schedule, which a missing row must not do for
  // every organization.
  defaultEnabled: false,
  provides: ["Notify Customers & Operators"],
  // Its action routes, subscribe, unsubscribe and the test send (POST, under
  // this prefix; NTF 3, #470), are the actions of its view
  // (src/lib/notifying/surface.ts). The second is the notifying-deliver
  // job's worker route (NTF 2, #469; RFC #454 § 5.2), on WORKER_ROUTES
  // (src/lib/runtime/worker-routes.ts), which pg_cron calls.
  routes: ["/api/organizations/[id]/notifying", "/api/workers/notifying-deliver"],
  pages: [
    // The caller's own subscriptions in the organization, by topic, with the
    // test send, as the notifying.subscriptions view.
    { path: "/organizations/[id]/notifications", params: { id: "organization" }, servedBy: "view" },
  ],
  // Migration 20261208150000 (#468, NTF 1) for the first three; migration
  // 20261209120000 (#470, NTF 3) for the count of a person's test sends.
  tables: ["notifying_subscriptions", "notifying_notices", "notifying_deliveries", "notifying_test_sends"],
};

export const MONITORING_PLUGIN: BundledPlugin = {
  name: MONITORING_PLUGIN_NAME,
  // Its gate code is monitoring_disabled (RFC #454 § 1).
  alias: "monitoring",
  version: MONITORING_PLUGIN_VERSION,
  displayName: "Monitoring",
  description:
    "Checks this organization's sites every two minutes, with no one signed in, and records an incident when a site loses the grid or a gateway or the metering backend stops reporting, and when it recovers. Its rules are set per microgrid. With Notifying on, staff who subscribe are also told by email. Off until an organization manager turns it on; stored incidents stay readable while it is off.",
  // Community management and metering (RFC #454 § 3.1): it checks a
  // community's microgrids, and reads their present values through
  // Metering's provider registry. Not Notifying: an organization may turn
  // Notifying off while Monitoring is on, and incidents then show only in
  // MGM (§ 3.3). If Monitoring ever reads Notifying's records or needs its
  // delivery to work, revisit that, and the boundary test
  // (src/lib/monitoring/__tests__/boundary.test.ts).
  dependencies: [COMMUNITY_MANAGEMENT_PLUGIN_NAME, METERING_PLUGIN_NAME],
  core: false,
  // Off without a state row (RFC #454 § 3.3): it makes MGM read an
  // organization's backend on a schedule, which a missing row must not do
  // for every organization. Off also keeps it from blocking metering or
  // community management from being turned off: validatePluginToggle counts
  // a dependent with no row at its default.
  defaultEnabled: false,
  provides: ["Detect Grid Outages", "Monitor Equipment Health"],
  // The monitoring.set-rule action's route (PUT
  // /api/microgrids/[id]/monitoring/rules, under this prefix; MON 6, #473)
  // is the action of its rules view (src/lib/monitoring/surface.ts). The
  // monitoring-evaluate job's route (MON 5, #472; RFC #454 § 5.1) is the one
  // pg_cron calls with the scheduler's secret (RFC #454 § 3.1).
  routes: ["/api/microgrids/[id]/monitoring", "/api/workers/monitoring-evaluate"],
  // Each served by a view (MON 6, #473; RFC #454 § 7.1). The incident's
  // `incidentId` is the plugin's own kind, resolved through the
  // `organizationOf` it contributes, as the operations plugin's is.
  pages: [
    // The microgrid's incidents, open first, as the monitoring.incidents view.
    { path: "/microgrids/[id]/incidents", params: { id: "microgrid" }, servedBy: "view" },
    // One incident with its facts and its notices by count, as the monitoring.incident view.
    {
      path: "/microgrids/[id]/incidents/[incidentId]",
      params: { id: "microgrid", incidentId: MONITORING_INCIDENT_ENTITY_KIND },
      servedBy: "view",
    },
    // The microgrid's rules, as the monitoring.rules view.
    { path: "/microgrids/[id]/setup/monitoring", params: { id: "microgrid" }, servedBy: "view" },
  ],
  // Migration 20261209110000 (#471, MON 4), and monitoring_microgrid_attempts
  // from 20261209140000 (#472, MON 5).
  tables: ["monitoring_rules", "monitoring_detector_state", "monitoring_incidents", "monitoring_microgrid_attempts"],
};

export const ERPNEXT_PLUGIN: BundledPlugin = {
  name: ERPNEXT_PLUGIN_NAME,
  // Its gate code is erpnext_disabled (RFC #494 § 1).
  alias: "erpnext",
  version: ERPNEXT_PLUGIN_VERSION,
  displayName: "ERPNext",
  description:
    "For an organization that keeps its books in ERPNext: records the organization's customers and the invoices it issues there. The organization chooses what ERPNext does for it; MGM sends, and ERPNext never calls MGM. Off until an organization manager turns it on.",
  // Billing, whose issued invoices it records (and with it metering and
  // community management, whose customer accounts it reads). Not Payments:
  // recording receipts is a later feature, and when it comes it must not
  // stop an organization turning Payments off while invoices are recorded;
  // decide the dependency then.
  dependencies: [BILLING_PLUGIN_NAME],
  core: false,
  // Off without a state row (RFC #494 § 12 decision 1): turning it on lets
  // MGM send an organization's customers and sales to another system, which
  // a missing row must not do for every organization.
  defaultEnabled: false,
  // A provider of capabilities other plugins own, named for the system that
  // implements them, as Pesapal is (RFC #494 § 1). It lists the two it takes
  // part in today; Collect Payments joins them with the receipts feature.
  provides: ["Manage Customer Accounts", "Issue Invoices"],
  // Saving and testing the connection, saving the mapping and the
  // selection, retrying a posting and opening its document (RFC #494 § 4.3,
  // § 6.3, § 14 amendment 10), all under this prefix, which getRouteOwner
  // reads as one; and the job's worker route (RFC #494 § 4.4, migration
  // 20261215100000).
  routes: ["/api/organizations/[id]/erpnext", "/api/workers/erpnext-sync"],
  pages: [
    // The setup page, as the erpnext.setup view.
    { path: "/organizations/[id]/erpnext", params: { id: "organization" }, servedBy: "view" },
    // Its mapping tab, as the erpnext.mapping view.
    { path: "/organizations/[id]/erpnext/mapping", params: { id: "organization" }, servedBy: "view" },
    // Its postings section, as the erpnext.postings view.
    { path: "/organizations/[id]/erpnext/postings", params: { id: "organization" }, servedBy: "view" },
  ],
  // erpnext_sync_state from 20261215100000 (the job's record of each
  // organization's last run).
  tables: [
    "erpnext_connections",
    "erpnext_connection_secrets",
    "erpnext_postings",
    "erpnext_mappings",
    "erpnext_mapping_cost_centers",
    "erpnext_mapping_tier_items",
    "erpnext_mapping_history",
    "erpnext_sync_state",
  ],
};

export const SITE_CHECKS_PLUGIN: BundledPlugin = {
  name: SITE_CHECKS_PLUGIN_NAME,
  // Its gate code is site_checks_disabled (RFC #525, ADR-013 decision 1).
  alias: "checks",
  version: SITE_CHECKS_PLUGIN_VERSION,
  displayName: "Site checks",
  description:
    "Checklists worked through at a site: an engineer records each line's status, reading, comment and photos on a phone, line by line, and the office sees the results as they arrive. The same checklist prints on paper. Off until an organization manager turns it on.",
  // Community management only: a run belongs to a microgrid. Lines confirmed
  // by monitoring may later link to Monitoring's evidence; that link is
  // deferred (docs/site-checks.md § 10), so it needs nothing else yet. If
  // that link is built, decide the dependency then.
  dependencies: [COMMUNITY_MANAGEMENT_PLUGIN_NAME],
  core: false,
  // Off without a state row (ADR-013 decision 1): a run is an organization's
  // field record and its photos take storage, which a missing row must not
  // start for every organization.
  defaultEnabled: false,
  // The nearest name on the map: a checklist checks that a site and its
  // equipment are ready and correctly installed, before and after
  // commissioning. If the map gains a name for site inspection, use that.
  provides: ["Commission Devices"],
  // Importing a checklist, starting a run, recording a line, adding a photo,
  // submitting a run and a run's export, all under this prefix.
  routes: ["/api/checks"],
  // Pages served by page.tsx under microgrids/[id]/, inside its layout and
  // tab nav: the run page is a phone form that saves each line as it
  // changes and shrinks photos in the browser, which the GUI contract's
  // kit form does not draw. The run's own kind is checks.run.
  pages: [
    // The microgrid's runs, with their counts, Start a run and Import a checklist.
    { path: "/microgrids/[id]/checks", params: { id: "microgrid" } },
    // One run, line by line.
    { path: "/microgrids/[id]/checks/[runId]", params: { id: "microgrid", runId: SITE_CHECKS_RUN_ENTITY_KIND } },
    // The run as a printable page, blank or filled.
    { path: "/microgrids/[id]/checks/[runId]/print", params: { id: "microgrid", runId: SITE_CHECKS_RUN_ENTITY_KIND } },
  ],
  // check_photos from 20261221110000.
  tables: [
    "check_lists",
    "check_list_versions",
    "check_lines",
    "check_runs",
    "check_results",
    "check_result_changes",
    "check_photos",
  ],
};

export const MGM_BUNDLED_PLUGINS: readonly BundledPlugin[] = [
  ORGANIZATION_DIRECTORY_PLUGIN,
  COMMUNITY_MANAGEMENT_PLUGIN,
  METERING_PLUGIN,
  BILLING_PLUGIN,
  PAYMENTS_PLUGIN,
  PESAPAL_PLUGIN,
  TENANT_APP_PLUGIN,
  OPERATIONS_PLUGIN,
  ASSISTANT_PLUGIN,
  NOTIFYING_PLUGIN,
  MONITORING_PLUGIN,
  ERPNEXT_PLUGIN,
  SITE_CHECKS_PLUGIN,
] as const;

/** Whether `plugin` is on for an organization with no `mgm_plugins` row for it. */
export function isEnabledByDefault(plugin: BundledPlugin): boolean {
  return plugin.defaultEnabled ?? true;
}

/**
 * The plugins that are off without a state row, by name. The database's
 * `mgm_plugin_enabled_for_org` keeps the same list; see `defaultEnabled`.
 */
export const DEFAULT_OFF_PLUGIN_NAMES: readonly MgmPluginName[] = MGM_BUNDLED_PLUGINS.filter(
  (plugin) => !isEnabledByDefault(plugin)
).map((plugin) => plugin.name);

export function getBundledPlugin(
  pluginName: string
): BundledPlugin | undefined {
  return MGM_BUNDLED_PLUGINS.find((plugin) => plugin.name === pluginName);
}

export function getPluginByAlias(alias: string): BundledPlugin | undefined {
  return MGM_BUNDLED_PLUGINS.find((plugin) => plugin.alias === alias);
}

export function getPluginDependents(
  pluginName: MgmPluginName
): BundledPlugin[] {
  return MGM_BUNDLED_PLUGINS.filter((plugin) =>
    plugin.dependencies.includes(pluginName)
  );
}

export type PluginStateInput = {
  enabled?: boolean | null;
  version?: string | null;
};

export type ResolvedPluginStatus = {
  plugin: BundledPlugin;
  enabled: boolean;
  version: string;
  /** Readiness is dependency readiness in this release. */
  ready: boolean;
  disabledDependencies: MgmPluginName[];
};

export function resolvePluginStatuses(
  states: Partial<Record<MgmPluginName, PluginStateInput>> = {}
): ResolvedPluginStatus[] {
  const enabledByName = new Map<MgmPluginName, boolean>(
    MGM_BUNDLED_PLUGINS.map((plugin) => [
      plugin.name,
      states[plugin.name]?.enabled ?? isEnabledByDefault(plugin),
    ])
  );

  return MGM_BUNDLED_PLUGINS.map((plugin) => {
    const disabledDependencies = plugin.dependencies.filter(
      (dependency) => !enabledByName.get(dependency)
    );
    return {
      plugin,
      enabled: enabledByName.get(plugin.name) ?? isEnabledByDefault(plugin),
      version: states[plugin.name]?.version?.trim()
        ? (states[plugin.name]?.version as string).trim()
        : plugin.version,
      ready: disabledDependencies.length === 0,
      disabledDependencies,
    };
  });
}

export type PluginToggleValidation =
  | { ok: true }
  | { ok: false; code: string; message: string };

export function validatePluginToggle(input: {
  pluginName: string;
  enabled: boolean;
  states?: Partial<Record<MgmPluginName, PluginStateInput>>;
}): PluginToggleValidation {
  const plugin = getBundledPlugin(input.pluginName);
  if (!plugin) {
    return {
      ok: false,
      code: "unknown_plugin",
      message: `Unknown plugin: ${input.pluginName}. Only bundled MGM plugins can be changed.`,
    };
  }

  if (plugin.core && !input.enabled) {
    return {
      ok: false,
      code: "plugin_core_locked",
      message: `${plugin.displayName} cannot be disabled because it owns organizations, membership, and settings.`,
    };
  }

  const statuses = resolvePluginStatuses(input.states);
  const statusByName = new Map(statuses.map((status) => [status.plugin.name, status]));

  if (input.enabled) {
    // Re-resolve with the requested enable applied: enabling a plugin cannot
    // succeed while one of its dependencies remains disabled.
    const nextStates = {
      ...input.states,
      [plugin.name]: { enabled: true },
    };
    const nextDisabled = resolvePluginStatuses(nextStates).find(
      (status) => status.plugin.name === plugin.name
    )?.disabledDependencies;
    if (nextDisabled && nextDisabled.length > 0) {
      const names = nextDisabled
        .map((name) => getBundledPlugin(name)?.displayName ?? name)
        .join(", ");
      return {
        ok: false,
        code: "plugin_dependency_disabled",
        message: `${plugin.displayName} cannot be enabled while ${names} is disabled.`,
      };
    }
    return { ok: true };
  }

  const blockingDependents = getPluginDependents(plugin.name).filter(
    (dependent) => statusByName.get(dependent.name)?.enabled ?? isEnabledByDefault(dependent)
  );
  if (blockingDependents.length > 0) {
    const names = blockingDependents
      .map((dependent) => dependent.displayName)
      .join(", ");
    return {
      ok: false,
      code: "plugin_dependency_required",
      message: `${plugin.displayName} cannot be disabled while ${names} is enabled. Disable ${names} first.`,
    };
  }

  return { ok: true };
}

function routeSegments(route: string): string[] {
  return route
    .replace(/\/+$/, "")
    .split("/")
    .filter(Boolean)
    .map((segment) => (/^\[.+\]$/.test(segment) ? "[]" : segment));
}

/**
 * The bundled plugin that owns an API or page route: the plugin whose
 * `routes` entry or page path is the longest segment-prefix of the path.
 * No page path starts with /api (catalog-pages.test.ts checks this), so
 * pages decide only pages. Bracketed segments (`[id]`) match any one
 * segment. Undefined when no plugin claims the route. `plugins` defaults
 * to the bundled catalog; a test passes its own list to check ownership
 * against a catalog with other routes.
 */
export function getRouteOwner(
  route: string,
  plugins: readonly BundledPlugin[] = MGM_BUNDLED_PLUGINS
): BundledPlugin | undefined {
  const path = routeSegments(route);
  let best: { plugin: BundledPlugin; length: number } | undefined;
  for (const plugin of plugins) {
    for (const pattern of [
      ...plugin.routes,
      ...plugin.pages.map((page) => page.path),
    ]) {
      const segments = routeSegments(pattern);
      if (segments.length > path.length) continue;
      // The root page ("/") owns only itself, not every route.
      if (segments.length === 0 && path.length > 0) continue;
      const matches = segments.every(
        (segment, index) => segment === "[]" || segment === path[index]
      );
      if (matches && (!best || segments.length > best.length)) {
        best = { plugin, length: segments.length };
      }
    }
  }
  return best?.plugin;
}

export type CatalogPageMatch = {
  plugin: BundledPlugin;
  page: CatalogPage;
  /** Each bracketed segment's value by name, as it appears in the URL: not decoded or checked. */
  values: Record<string, string>;
};

/**
 * The catalog page a URL path is, with its segment values. Where two pages
 * fit, a fixed segment beats a bracketed one at the first position they
 * differ, as in Next.js, so ".../setup/edges/shared" is not an edge id.
 * Undefined for API routes and for paths no plugin lists as a page.
 */
export function matchCatalogPage(
  pathname: string,
  plugins: readonly BundledPlugin[] = MGM_BUNDLED_PLUGINS
): CatalogPageMatch | undefined {
  const path = pathname.split(/[?#]/)[0].split("/").filter(Boolean);
  let best: { match: CatalogPageMatch; rank: string } | undefined;
  for (const plugin of plugins) {
    for (const page of plugin.pages) {
      const segments = page.path.split("/").filter(Boolean);
      if (segments.length !== path.length) continue;
      const values: Record<string, string> = {};
      let rank = "";
      const matches = segments.every((segment, index) => {
        const name = /^\[(.+)\]$/.exec(segment)?.[1];
        rank += name ? "0" : "1";
        if (name) values[name] = path[index];
        return name !== undefined || segment === path[index];
      });
      if (matches && (!best || rank > best.rank)) {
        best = { match: { plugin, page, values }, rank };
      }
    }
  }
  return best?.match;
}
