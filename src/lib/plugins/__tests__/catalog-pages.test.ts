/**
 * The catalog's pages against src/app (docs/cordis-runtime.md § "Catalog
 * pages"): every signed-in page.tsx is listed by exactly one plugin with the
 * entity kind of each bracketed segment, every listed page is served, and
 * the catalog agrees with src/lib/mgm/released-routes.ts and getRouteOwner.
 */
import { describe, expect, it } from "vitest";
import { readdirSync } from "node:fs";
import * as path from "node:path";
import { isReleasedRoute } from "@/lib/mgm/released-routes";
import {
  CORE_ENTITY_KINDS,
  MGM_BUNDLED_PLUGINS,
  MONITORING_INCIDENT_ENTITY_KIND,
  SITE_CHECKS_RUN_ENTITY_KIND,
  OPERATION_ENTITY_KIND,
  getRouteOwner,
  matchCatalogPage,
  type BundledPlugin,
  type CatalogEntityKind,
  type MgmPluginName,
} from "../bundled";

const APP_ROOT = path.resolve(__dirname, "..", "..", "..", "app");
const PAGE_FILE = /^page\.(?:tsx|ts|jsx|js)$/;

/**
 * Pages the host serves outside any plugin. There is no check that each is
 * still a page: a host page that becomes a route handler, or goes away,
 * should not have to edit this code-owned file.
 */
const HOST_PAGES: Record<string, string> = {
  "/login": "Sign-in, before any organization is known.",
  "/forgot-password": "Redirects old bookmarks to /login; MGM has no passwords (RFC #186).",
  "/reset-password": "Redirects old reset links to /login, dropping their token (RFC #186).",
  "/accept-invite": "Redirects old invitation links to /login (RFC #186).",
  "/auth/confirm": "Where the sign-in email's link lands, signed out (RFC #186).",
  "/oauth/consent":
    "Where Supabase Auth sends a person who runs mgm login, before any organization is known (RFC #259 § 1); serves staff and tenant-only people alike.",
  "/oauth/apps":
    "The person's own connected apps and Revoke, for staff and tenant-only people alike, whatever their units' plugins (#273).",
  "/oauth/code":
    "The sign-in code for the terminal, the clients' one return address; reads no session (RFC #259 § 1).",
  "/no-access": "Shown to a signed-in user with no role.",
  "/setup": "First-run setup, before any organization exists.",
  "/review": "Redirects old bookmarks to the dashboard; owns no content.",
  "/go/[nav]": "Opens any plugin's navigation entry by its id; owns no content.",
};

/**
 * Catalog pages that src/lib/mgm/released-routes.ts does not release yet.
 * Each entry must stay a catalog page and stay unreleased, so releasing it
 * fails this test until the entry is removed.
 */
const UNRELEASED_PAGES: Record<string, string> = {};

/**
 * The entity kind of each bracketed segment, by its name, or by the segment
 * before it and its name. A page with a bracket name missing here fails until
 * the name is added. A kind that is not a core one is its plugin's own, which
 * only that plugin's pages may name (the test below, and OWN_KINDS).
 */
const SEGMENT_KINDS: Record<string, CatalogEntityKind> = {
  "organizations/[id]": "organization",
  "communities/[id]": "community",
  "microgrids/[id]": "microgrid",
  "[edgeId]": "edge",
  "[tenantId]": "tenant",
  "[periodId]": "billingPeriod",
  "[operationId]": OPERATION_ENTITY_KIND,
  "[incidentId]": MONITORING_INCIDENT_ENTITY_KIND,
  "[runId]": SITE_CHECKS_RUN_ENTITY_KIND,
};

/**
 * The plugin kinds a catalog page may name, each with the one plugin that
 * owns it. A plugin's kind is declared in its surface `entities` and
 * resolved through its own `organizationOf` (ADR-007 decision 9); a second
 * plugin wanting a kind of its own adds its entry here, in its own
 * code-owned change, and the page rule below holds each to its owner. If a
 * kind comes to be shared by two plugins, this table and the rule need a
 * decision first: only the owner's pages and contribution are allowed today.
 */
const OWN_KINDS: Record<string, MgmPluginName> = {
  [OPERATION_ENTITY_KIND]: "operations",
  [MONITORING_INCIDENT_ENTITY_KIND]: "monitoring",
  [SITE_CHECKS_RUN_ENTITY_KIND]: "site-checks",
};

/**
 * The pages of `plugins` that name a plugin kind their plugin does not own:
 * its alias must be the kind's prefix, and OWN_KINDS must give the kind to
 * that plugin.
 */
function foreignKindPages(plugins: readonly BundledPlugin[], owners: Readonly<Record<string, MgmPluginName>>): string[] {
  const problems: string[] = [];
  for (const plugin of plugins) {
    for (const page of plugin.pages) {
      for (const [name, kind] of Object.entries(page.params)) {
        if ((CORE_ENTITY_KINDS as readonly string[]).includes(kind)) continue;
        if (!kind.startsWith(`${plugin.alias}.`)) problems.push(`${page.path} [${name}]: ${kind} is not in ${plugin.name}'s namespace`);
        else if (owners[kind] !== plugin.name) problems.push(`${page.path} [${name}]: ${kind} is not ${plugin.name}'s in OWN_KINDS`);
      }
    }
  }
  return problems;
}

/** The plugin that owns each page. Moving a page changes this table too. */
const PAGE_OWNERS: Record<string, MgmPluginName> = {
  "/": "organization-directory",
  "/organizations": "organization-directory",
  "/organizations/[id]": "organization-directory",
  "/settings/profile": "organization-directory",
  "/settings/users": "organization-directory",
  "/workers": "organization-directory",
  "/settings/plugins": "organization-directory",
  "/settings/connected-apps": "organization-directory",
  "/communities": "community-management",
  "/communities/[id]": "community-management",
  "/microgrids": "community-management",
  "/microgrids/[id]/setup": "community-management",
  "/microgrids/[id]/setup/tenants": "community-management",
  "/microgrids/[id]/setup/tenants/[tenantId]": "community-management",
  "/microgrids/[id]/operations": "metering",
  "/microgrids/[id]/operations/savings": "billing",
  "/microgrids/[id]/setup/edges": "metering",
  "/microgrids/[id]/setup/edges/[edgeId]": "metering",
  "/microgrids/[id]/setup/edges/shared": "metering",
  "/microgrids/[id]/setup/openems-backend": "metering",
  "/microgrids/[id]/billing": "billing",
  "/microgrids/[id]/billing/[periodId]": "billing",
  "/microgrids/[id]/billing/[periodId]/history": "billing",
  "/microgrids/[id]/billing/[periodId]/close": "billing",
  "/microgrids/[id]/billing/[periodId]/send": "billing",
  "/microgrids/[id]/billing/[periodId]/not-billed": "billing",
  "/microgrids/[id]/setup/rates": "billing",
  "/communities/[id]/invoice": "billing",
  "/communities/[id]/invoice/settings": "billing",
  "/billing": "billing",
  "/organizations/[id]/email": "organization-directory",
  "/organizations/[id]/payments": "payments",
  "/communities/[id]/payment": "payments",
  "/microgrids/[id]/billing/[periodId]/payments": "payments",
  "/microgrids/[id]/billing/[periodId]/payment-setup": "payments",
  "/my": "tenant-app",
  "/my/usage": "tenant-app",
  "/my/usage/day": "tenant-app",
  "/my/apps": "tenant-app",
  "/microgrids/[id]/investigations": "operations",
  "/microgrids/[id]/investigations/[operationId]": "operations",
  "/microgrids/[id]/investigations/[operationId]/run": "operations",
  "/organizations/[id]/notifications": "notifying",
  "/microgrids/[id]/incidents": "monitoring",
  "/microgrids/[id]/incidents/[incidentId]": "monitoring",
  "/microgrids/[id]/setup/monitoring": "monitoring",
  "/organizations/[id]/erpnext": "erpnext",
  "/organizations/[id]/erpnext/mapping": "erpnext",
  "/organizations/[id]/erpnext/postings": "erpnext",
  "/microgrids/[id]/checks": "site-checks",
  "/microgrids/[id]/checks/[runId]": "site-checks",
  "/microgrids/[id]/checks/[runId]/print": "site-checks",
};

/** URL paths of every page file under src/app, outside api and tests. */
function appPages(dir = APP_ROOT, segments: string[] = []): string[] {
  const found: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isFile() && PAGE_FILE.test(entry.name)) {
      found.push(`/${segments.join("/")}`);
    }
    if (!entry.isDirectory()) continue;
    if (segments.length === 0 && entry.name === "api") continue;
    if (entry.name === "__tests__") continue;
    // Next.js does not route private folders.
    if (entry.name.startsWith("_")) continue;
    // A route group, "(name)", and a parallel-route slot, "@name", are left
    // out of the URL.
    const next = /^(?:\(.+\)|@.+)$/.test(entry.name) ? segments : [...segments, entry.name];
    found.push(...appPages(path.join(dir, entry.name), next));
  }
  return found;
}

function bracketNames(pagePath: string): string[] {
  return pagePath
    .split("/")
    .map((segment) => /^\[(.+)\]$/.exec(segment)?.[1])
    .filter((name): name is string => name !== undefined);
}

/** A concrete URL for a page: each bracketed segment becomes "s1". */
function sample(pagePath: string): string {
  return pagePath.replace(/\[[^\]]+\]/g, "s1");
}

const catalog = MGM_BUNDLED_PLUGINS.flatMap((plugin) =>
  plugin.pages.map((page) => ({ plugin, page }))
);
const pagesOnDisk = appPages();

describe("catalog pages", () => {
  it("finds the app's pages", () => {
    expect(pagesOnDisk.length).toBeGreaterThan(0);
  });

  it("lists every page path once", () => {
    const paths = catalog.map(({ page }) => page.path);
    expect(new Set(paths).size).toBe(paths.length);
  });

  it("lists exactly the plugin pages that have a page file", () => {
    const pluginPages = pagesOnDisk.filter(
      (pagePath) =>
        !Object.hasOwn(HOST_PAGES, pagePath) &&
        // A catch-all segment ([...x] or [[...x]]) belongs to the host.
        !/\[\[?\.\.\./.test(pagePath)
    );
    const listed = catalog
      .filter(({ page }) => page.servedBy === undefined)
      .map(({ page }) => page.path);
    expect([...new Set(pluginPages)].sort()).toEqual([...listed].sort());
    expect(new Set(pluginPages).size).toBe(pluginPages.length);
  });

  it("has no page file for a page a view serves", () => {
    for (const { page } of catalog.filter(({ page }) => page.servedBy === "view")) {
      expect(pagesOnDisk, page.path).not.toContain(page.path);
    }
  });

  it("lists no API path, so pages never decide API ownership", () => {
    for (const { page } of catalog) {
      expect(page.path === "/api" || page.path.startsWith("/api/"), page.path).toBe(false);
    }
  });

  it("lists no host page", () => {
    for (const { page } of catalog) {
      expect(Object.hasOwn(HOST_PAGES, page.path), page.path).toBe(false);
    }
  });

  it("gives every bracketed segment one entity kind, in path order", () => {
    for (const { page } of catalog) {
      expect(Object.keys(page.params), page.path).toEqual(bracketNames(page.path));
      for (const kind of Object.values(page.params)) {
        // A core kind, or the plugin's own (the test on plugin kinds below).
        expect(
          (CORE_ENTITY_KINDS as readonly string[]).includes(kind) || /^[a-z][a-z0-9-]*\.[a-z][a-z0-9-]*$/.test(kind),
          `${page.path}: ${kind}`
        ).toBe(true);
      }
    }
  });

  it("lets a plugin kind be named only by the page of the plugin that owns it", () => {
    expect(foreignKindPages(MGM_BUNDLED_PLUGINS, OWN_KINDS)).toEqual([]);
    // Every kind OWN_KINDS lists is named by a page of its owner, so the
    // table cannot hold a kind nothing uses.
    for (const [kind, owner] of Object.entries(OWN_KINDS)) {
      const named = MGM_BUNDLED_PLUGINS.filter((p) => p.pages.some((page) => Object.values(page.params).includes(kind as CatalogEntityKind)));
      expect(named.map((p) => p.name), kind).toEqual([owner]);
    }
  });

  it("refuses a page of another plugin that names the operations kind, or a kind in another namespace", () => {
    const billing = MGM_BUNDLED_PLUGINS.find((p) => p.name === "billing") as BundledPlugin;
    const borrowed: BundledPlugin = {
      ...billing,
      pages: [
        { path: "/microgrids/[id]/billing/[operationId]", params: { id: "microgrid", operationId: OPERATION_ENTITY_KIND } },
        { path: "/microgrids/[id]/billing/[x]", params: { id: "microgrid", x: "sms-reminders.send" } },
      ],
    };
    expect(foreignKindPages([borrowed], OWN_KINDS)).toEqual([
      `/microgrids/[id]/billing/[operationId] [operationId]: ${OPERATION_ENTITY_KIND} is not in billing's namespace`,
      "/microgrids/[id]/billing/[x] [x]: sms-reminders.send is not in billing's namespace",
    ]);
    // Even inside a plugin's own namespace, a kind OWN_KINDS does not give it is refused.
    const operations = MGM_BUNDLED_PLUGINS.find((p) => p.name === "operations") as BundledPlugin;
    const unlisted: BundledPlugin = {
      ...operations,
      pages: [{ path: "/microgrids/[id]/investigations/[x]", params: { id: "microgrid", x: "operations.other" } }],
    };
    expect(foreignKindPages([unlisted], OWN_KINDS)).toEqual([
      "/microgrids/[id]/investigations/[x] [x]: operations.other is not operations's in OWN_KINDS",
    ]);
  });

  it("gives each bracketed segment the kind its name stands for", () => {
    for (const { page } of catalog) {
      const segments = page.path.split("/").filter(Boolean);
      segments.forEach((segment, index) => {
        const name = /^\[(.+)\]$/.exec(segment)?.[1];
        if (name === undefined) return;
        const kind =
          SEGMENT_KINDS[`${segments[index - 1]}/${segment}`] ?? SEGMENT_KINDS[segment];
        expect(kind, `${page.path}: add ${segment} to SEGMENT_KINDS`).toBeDefined();
        expect(page.params[name], `${page.path} ${segment}`).toBe(kind);
      });
    }
  });

  it("gives each page to its owner", () => {
    expect(
      Object.fromEntries(catalog.map(({ plugin, page }) => [page.path, plugin.name]))
    ).toEqual(PAGE_OWNERS);
  });

  it("matches each page's own URL to that page", () => {
    for (const { plugin, page } of catalog) {
      const match = matchCatalogPage(sample(page.path));
      expect(match?.page, page.path).toBe(page);
      expect(match?.plugin, page.path).toBe(plugin);
    }
  });

  it("agrees with the released routes", () => {
    for (const { page } of catalog) {
      expect(isReleasedRoute(sample(page.path)), page.path).toBe(
        !Object.hasOwn(UNRELEASED_PAGES, page.path)
      );
    }
    const paths = new Set(catalog.map(({ page }) => page.path));
    for (const unreleased of Object.keys(UNRELEASED_PAGES)) {
      expect(paths.has(unreleased), unreleased).toBe(true);
    }
  });

  it("gives each page to the plugin that lists it", () => {
    for (const { plugin, page } of catalog) {
      expect(getRouteOwner(page.path)?.name, page.path).toBe(plugin.name);
    }
  });
});
