import "server-only";

/**
 * What the tenant app contributes to GUIs (src/lib/gui/surface.ts), RFC
 * mgm#197 § 3–5: tenant views about the caller's own unit, with nav entries
 * for the tenant audience. `tenant.home` is the unit, its meters and its
 * month's use so far; `tenant.usage-month` and `tenant.usage-day` are its
 * use per day of a month and per hour of a day. Gridtop draws the usage
 * views with its own renderers (src/gui/gridtop/renderers/tenant-usage),
 * which read the exts; other GUIs, and Gridtop on an ext it cannot read,
 * draw them with the kit. `tenant.connected-apps` lists the apps that are
 * not a browser the person has approved (#273), each row linking to
 * /oauth/apps, the host page where they revoke one.
 *
 * Their pages, /my, /my/usage, /my/usage/day and /my/apps, are catalog pages and
 * released routes (src/lib/mgm/released-routes.ts): the manifest offers the
 * entries, which it does for released pages only, and middleware serves the
 * pages. If a page stops being released, its entry leaves the manifest and
 * middleware answers it with 404.
 *
 * A tenant view carries the tenant's own name and unit label, so it is read
 * by an assistant only with one meaning (RFC #259 § 5, ADR-007 decisions 6
 * and 10): marked `agent: "read"` and listed on src/lib/gui/assistant-reads.ts,
 * it is served to an agent client signed in as that tenant, for their own
 * unit, while the tenant app and the assistant are both on for the unit's
 * organization, and never to a staff member's assistant
 * (dispatchTenantView in src/lib/gui/host/server/view.ts). All three,
 * `tenant.home`, `tenant.usage-month` and `tenant.usage-day`, carry the
 * mark, each with its entry; a tenant view added later is unmarked until
 * its own entry is reviewed.
 */
import type { Contribution } from "@/lib/gui/surface";
import { TENANT_APP_PLUGIN_NAME } from "@/lib/plugins/bundled";
import { loadTenantConnectedApps } from "./surface/connected-apps";
import { TENANT_CONNECTED_APPS_EXAMPLES } from "./surface/connected-apps-examples";
import { TENANT_CONNECTED_APPS_KEYS, TENANT_CONNECTED_APPS_PATH } from "./surface/connected-apps-model";
import { TENANT_HOME_EXAMPLES } from "./surface/examples";
import { loadTenantHome } from "./surface/home";
import { TENANT_HOME_KEYS } from "./surface/home-model";
import { loadTenantUsageDay, loadTenantUsageMonth } from "./surface/usage";
import { TenantUsageDayExt, TenantUsageMonthExt } from "./surface/usage-ext";
import { TENANT_USAGE_DAY_EXAMPLES, TENANT_USAGE_MONTH_EXAMPLES } from "./surface/usage-examples";
import {
  TENANT_USAGE_DAY_EXT_SCHEMA,
  TENANT_USAGE_DAY_KEYS,
  TENANT_USAGE_DAY_PATH,
  TENANT_USAGE_MONTH_EXT_SCHEMA,
  TENANT_USAGE_MONTH_KEYS,
  TENANT_USAGE_MONTH_PATH,
} from "./surface/usage-model";

export const TENANT_APP_SURFACE: Contribution = {
  plugin: TENANT_APP_PLUGIN_NAME,
  nav: [
    {
      id: "tenant.home",
      title: "My home",
      icon: "tenants",
      group: "operate",
      order: 80,
      view: "tenant.home",
      audience: "tenant",
    },
    // The day view has no entry of its own: it is reached from the month,
    // and the shell counts /my/usage/day under this entry because /my/usage
    // is its longest prefix among the entries (currentApp in
    // @/lib/gui/host/shared/legacy-view and Gridtop's shell). If the shell
    // stops matching entries by prefix, the day view needs its own entry.
    {
      id: "tenant.usage",
      title: "My usage",
      icon: "readings",
      group: "operate",
      order: 81,
      view: "tenant.usage-month",
      audience: "tenant",
    },
    {
      id: "tenant.apps",
      title: "Connected apps",
      icon: "accounts",
      group: "operate",
      order: 82,
      view: "tenant.connected-apps",
      audience: "tenant",
    },
  ],
  views: [
    {
      id: "tenant.home",
      kind: "record",
      scope: "tenant",
      path: "/my",
      params: {},
      // Reads the database through the tenant's own client, and the month's
      // use so far from the microgrid's metering source (OpenEMS), cached
      // and limited with the month view's read.
      cost: "vendor",
      declares: { keys: TENANT_HOME_KEYS },
      examples: TENANT_HOME_EXAMPLES,
      load: loadTenantHome,
      // Read by an agent client signed in as this tenant, for their own unit
      // only, while the tenant app and the assistant are both on for the
      // unit's organization (ADR-007 decision 10; its entry on
      // src/lib/gui/assistant-reads.ts).
      agent: "read",
    },
    {
      id: "tenant.usage-month",
      kind: "collection",
      scope: "tenant",
      path: TENANT_USAGE_MONTH_PATH,
      params: {},
      query: ["month"],
      // Reads the microgrid's metering source (OpenEMS) through the provider
      // registry; never polled (no `live`), refreshed by the person, and
      // cached and limited per unit by the capability.
      cost: "vendor",
      declares: { keys: TENANT_USAGE_MONTH_KEYS },
      ext: { schema: TENANT_USAGE_MONTH_EXT_SCHEMA, zod: TenantUsageMonthExt },
      examples: TENANT_USAGE_MONTH_EXAMPLES,
      load: loadTenantUsageMonth,
      // Read by an agent client signed in as this tenant, for their own unit
      // only, while the tenant app and the assistant are both on for the
      // unit's organization (ADR-007 decision 10; its entry on
      // src/lib/gui/assistant-reads.ts).
      agent: "read",
    },
    {
      id: "tenant.usage-day",
      kind: "collection",
      scope: "tenant",
      path: TENANT_USAGE_DAY_PATH,
      params: {},
      query: ["date"],
      cost: "vendor",
      declares: { keys: TENANT_USAGE_DAY_KEYS },
      ext: { schema: TENANT_USAGE_DAY_EXT_SCHEMA, zod: TenantUsageDayExt },
      examples: TENANT_USAGE_DAY_EXAMPLES,
      load: loadTenantUsageDay,
      // Read by an agent client signed in as this tenant, for their own unit
      // only, while the tenant app and the assistant are both on for the
      // unit's organization (ADR-007 decision 10; its entry on
      // src/lib/gui/assistant-reads.ts).
      agent: "read",
    },
    {
      id: "tenant.connected-apps",
      kind: "collection",
      scope: "tenant",
      path: TENANT_CONNECTED_APPS_PATH,
      params: {},
      // One read of the person's own list through the database
      // (fn_client_grants_list), after composeTenantApp's.
      cost: "db",
      declares: { keys: TENANT_CONNECTED_APPS_KEYS },
      examples: TENANT_CONNECTED_APPS_EXAMPLES,
      load: loadTenantConnectedApps,
    },
  ],
};
