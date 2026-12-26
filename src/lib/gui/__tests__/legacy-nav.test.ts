/**
 * The navigation capabilities contribute for pages served outside the GUI
 * contract (`legacy: true`, src/lib/<capability>/surface.ts), which the
 * interface shell shows in place of the old sidebar and the home page's quick
 * links. These checks keep it complete and stable: every link the old chrome
 * offered has an entry with its label, every released page is reached from
 * an entry, a page link that exists or a link a view's examples carry (for
 * a page linked from a page the host serves), each entry's `needs` matches its
 * page's segments, and ids and groups do not change, since /go/<id> links
 * will name them. An entry that moved to a view keeps its id and its row,
 * checked here in VIEW_ROWS; the host checks the view itself.
 */
import { readFileSync } from "node:fs";
import * as path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import type { Icon, Id, NavGroup } from "@/lib/gui/contract";
import { DATA_KEYS } from "@/lib/gui/host/server/parse";
import type { NavDef } from "@/lib/gui/surface";
import { isReleasedRoute } from "@/lib/mgm/released-routes";
import { MGM_BUNDLED_PLUGINS, matchCatalogPage, type MgmPluginName } from "@/lib/plugins/bundled";
import { getMgmRuntime, resetMgmRuntimeForTests } from "@/lib/runtime/root";

type Legacy = Extract<NavDef, { legacy: true }>;
type Entry = { plugin: MgmPluginName; def: Legacy };
type ViewEntry = { plugin: MgmPluginName; def: Extract<NavDef, { view: string }> };

/**
 * Every legacy entry by id, as spec-shell §6.2 lays out the dock: [title, group,
 * icon, order]. The ids are what /go/<id> links will name; change one only
 * with a redirect from the old id. A group also decides which views an
 * assistant may not read (contribution-schema.ts refuses `agent: "read"` on a
 * view whose entry is in configure or system), so a page that later moves to
 * a view takes its group along.
 */
const ROWS: Record<string, [title: string, group: NavGroup, icon: Icon, order: number]> = {
  "community.microgrids": ["Microgrids", "operate", "sites", 20],
  "community.communities": ["Communities", "operate", "communities", 30],
  "community.tenants": ["Tenants", "operate", "tenants", 50],
  "metering.devices": ["Edges & devices", "operate", "devices", 60],
  // A microgrid's site check runs (#525), shown when Site checks is on.
  "checks.runs": ["Site checks", "operate", "readings", 70],
  "billing.tariff": ["Rate schedule", "configure", "tariff", 10],
  "metering.data-source": ["OpenEMS Backend", "configure", "data-source", 20],
  "billing.invoice-branding": ["Invoice branding", "configure", "branding", 30],
  "payments.org-accounts": ["Payment accounts", "configure", "accounts", 40],
  "org.plugins": ["Plugins", "system", "plugins", 10],
  "org.users": ["Users", "system", "users", 20],
  "org.profile": ["Profile", "system", "profile", 30],
  "org.connected-apps": ["Connected apps", "system", "share", 35],
  "org.organizations": ["Organizations", "system", "organizations", 40],
};

/**
 * Entries that name a view instead of a legacy page, by id: [title, group,
 * icon, order, view]. The same rules as ROWS hold; Gridtop's pinned dock
 * entries and app/manifest.ts name these ids too.
 */
const VIEW_ROWS: Record<string, [title: string, group: NavGroup, icon: Icon, order: number, view: string]> = {
  "org.today": ["Today", "operate", "today", 10, "org.today"],
  "metering.operations": ["Operations", "operate", "live", 40, "metering.site-day"],
  "billing.periods": ["Billing", "money", "billing", 10, "billing.periods"],
  "tenant.home": ["My home", "operate", "tenants", 80, "tenant.home"],
  "tenant.usage": ["My usage", "operate", "readings", 81, "tenant.usage-month"],
  "tenant.apps": ["Connected apps", "operate", "accounts", 82, "tenant.connected-apps"],
  // A person's own notice subscriptions in the organization (#470), beside Profile and Connected apps.
  "notifying.notifications": ["Notifications", "system", "alert", 32, "notifying.subscriptions"],
  "erpnext.books": ["ERPNext", "configure", "accounts", 50, "erpnext.setup"],
  // The installation's workers, for super admins (#462).
  "org.workers": ["Workers", "system", "live", 50, "org.workers"],
};

/**
 * The sidebar the shell replaced, as it was: its links, with Organizations
 * shown to super admins only.
 */
const OLD_SIDEBAR: { label: string; href: string; superAdminOnly?: true }[] = [
  { label: "Dashboard", href: "/" },
  { label: "Organizations", href: "/organizations", superAdminOnly: true },
  { label: "Communities", href: "/communities" },
  { label: "Microgrids", href: "/microgrids" },
  { label: "Settings", href: "/settings/profile" },
];

/**
 * Sidebar labels the dock replaces with its own entries: Settings opened
 * Profile, beside Users and Plugins; Dashboard is Today, the view on "/"
 * that replaced the organization cards (#201).
 */
const SIDEBAR_RENAMED: Record<string, string> = { Settings: "org.profile", Dashboard: "org.today" };

/** The hrefs of the home page's quick-link row the shell replaced. */
const OLD_QUICK_LINKS = ["/organizations", "/communities", "/microgrids", "/settings/plugins"];

const GUI = "src/app/(gui)";
const pageFile = (pattern: string) => `${GUI}${pattern === "/" ? "" : pattern}/page.tsx`;

/**
 * Released pages without a nav entry of their own, with the page that reaches
 * each one. `from` is a page that links to it; `redirectsTo` is where it sends
 * old bookmarks, since nothing links to it any more. `link` is the source
 * text that makes the claim true: it is in the last file of `via`, and each
 * file from the page's own page.tsx (the `from` page's, or for a redirect the
 * redirecting page's) imports the next. `fromView` is a contributed view
 * whose examples carry a link to the page (a row's, a LinkRef's or an
 * EntityRef's href), for a page linked from a page the host serves, which
 * has no page.tsx to read.
 */
type Reach = (({ from: string } | { redirectsTo: string }) & { via?: string[]; link: string }) | { fromView: Id };
const REACHED_IN_PAGE: Record<string, Reach> = {
  "/organizations/[id]": { from: "/organizations", link: "href={`/organizations/${org.id}`}" },
  "/organizations/[id]/email": { from: "/organizations/[id]", link: "href={`/organizations/${id}/email`}" },
  "/communities/[id]": { from: "/communities", link: "href={`/communities/${community.id}`}" },
  "/microgrids/[id]/setup": {
    redirectsTo: "/microgrids/[id]/setup/edges",
    via: ["src/lib/microgrid-links.ts"],
    link: "return `/microgrids/${microgridId}/setup/edges`;",
  },
  "/microgrids/[id]/setup/tenants/[tenantId]": {
    from: "/microgrids/[id]/setup/tenants",
    via: [`${GUI}/microgrids/[id]/setup/tenants/tenants-section.tsx`, "src/components/TenantTable.tsx"],
    link: "href={`/microgrids/${microgridId}/setup/tenants/${tenant.id}`}",
  },
  "/microgrids/[id]/setup/edges/[edgeId]": {
    from: "/microgrids/[id]/setup/edges",
    link: "href={`/microgrids/${id}/setup/edges/${edge.id}`}",
  },
  "/microgrids/[id]/setup/edges/shared": {
    from: "/microgrids/[id]/setup/edges",
    link: "href={`/microgrids/${id}/setup/edges/shared`}",
  },
  // A run opens from its microgrid's list of runs, and prints from the run.
  "/microgrids/[id]/checks/[runId]": {
    from: "/microgrids/[id]/checks",
    via: ["src/lib/site-checks/names.ts"],
    link: "`/microgrids/${microgridId}/checks/${runId}`",
  },
  "/microgrids/[id]/checks/[runId]/print": {
    from: "/microgrids/[id]/checks/[runId]",
    via: ["src/lib/site-checks/names.ts"],
    link: "`/microgrids/${microgridId}/checks/${runId}/print${",
  },
  // Offered to super admins on the payment setup section of a period's send
  // queue, since the period's review moved to a view.
  "/communities/[id]/payment": { fromView: "payments.payment-setup" },
};

const ROOT = path.resolve(__dirname, "../../../..");
const source = (file: string) => readFileSync(path.join(ROOT, file), "utf8");

/** The repository files `file` imports through `@/` or relative specifiers, without extensions. */
function imports(file: string): Set<string> {
  const out = new Set<string>();
  for (const [, spec] of source(file).matchAll(/from\s+"([^"]+)"/g)) {
    if (spec.startsWith("@/")) out.add(path.posix.join("src", spec.slice(2)));
    else if (spec.startsWith(".")) out.add(path.posix.join(path.posix.dirname(file), spec));
  }
  return out;
}
const withoutExt = (file: string) => file.replace(/\.tsx?$/, "");

/** `{ label: "…", segment: "…" }` tabs in a sub-nav's source, as hrefs under `base`. */
function tabs(file: string, base: string): { href: string; label: string }[] {
  return [...source(file).matchAll(/\{\s*label:\s*"([^"]+)",\s*segment:\s*"([^"]+)"/g)].map(([, label, segment]) => ({
    href: `${base}/${segment}`,
    label,
  }));
}

/** The text of the link whose opening tag holds `href`, in `file`. */
function linkText(file: string, href: string): string | undefined {
  const at = source(file).indexOf(href);
  if (at < 0) return undefined;
  return /^[^>]*>\s*([^<{]+?)\s*</.exec(source(file).slice(at))?.[1];
}

/** The entries for legacy pages; entries that name a view are skipped. */
async function legacyNav(): Promise<Entry[]> {
  const { nav } = (await getMgmRuntime()).mgmSurface.snapshot();
  return nav.flatMap(({ plugin, def }) => ("legacy" in def ? [{ plugin, def }] : []));
}

/** The entries that name a view, each with the path of the view it names. */
async function viewNav(): Promise<(ViewEntry & { path: string })[]> {
  const { nav, views } = (await getMgmRuntime()).mgmSurface.snapshot();
  return nav.flatMap(({ plugin, def }) => {
    if (!("view" in def)) return [];
    const view = views.find((v) => v.def.id === def.view);
    if (!view) throw new Error(`${def.id} names ${def.view}, which no plugin contributes`);
    return [{ plugin, def, path: view.def.path }];
  });
}

/** A contributed view's definition, by id. */
async function contributed(id: Id) {
  const view = (await getMgmRuntime()).mgmSurface.snapshot().views.find((v) => v.def.id === id);
  if (!view) throw new Error(`no plugin contributes ${id}`);
  return view.def;
}

/**
 * Every href in a model outside its data subtrees, as the host reads links
 * (DATA_KEYS in src/lib/gui/host/server/parse.ts) and as parity.test.ts
 * finds a link row's href.
 */
function hrefsOf(value: unknown, out: string[] = []): string[] {
  if (Array.isArray(value)) value.forEach((item) => hrefsOf(item, out));
  else if (value !== null && typeof value === "object") {
    const o = value as Record<string, unknown>;
    if (typeof o.href === "string") out.push(o.href);
    for (const [key, child] of Object.entries(o)) if (!DATA_KEYS.has(key)) hrefsOf(child, out);
  }
  return out;
}

/** A page path as a pattern: each [segment] any one segment, any query or fragment allowed. */
function pagePattern(page: string): RegExp {
  const body = page
    .split("/")
    .map((s) => (/^\[.+\]$/.test(s) ? "[^/?#]+" : s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")))
    .join("/");
  return new RegExp(`^${body}(?:[?#].*)?$`);
}

const fill = (pattern: string) => pattern.replace(/\[[^\]]+\]/g, "x");

/** A catalog page the host's catch-all serves by a view (`servedBy: "view"`). */
const servedByView = (page: string) => MGM_BUNDLED_PLUGINS.some((p) => p.pages.some((pg) => pg.path === page && pg.servedBy === "view"));

afterAll(() => resetMgmRuntimeForTests());

describe("legacy navigation", () => {
  it("keeps every link the old sidebar offered, with its label", async () => {
    // A view entry's link goes to the path of the view it names.
    const nav = [
      ...(await legacyNav()).map((e) => ({ href: e.def.href as string, def: e.def })),
      ...(await viewNav()).map((e) => ({ href: e.path, def: e.def })),
    ];
    for (const link of OLD_SIDEBAR) {
      const entry = nav.find((e) => e.href === link.href);
      expect(entry, `no nav entry for the sidebar's ${link.label}`).toBeDefined();
      const renamed = SIDEBAR_RENAMED[link.label];
      if (renamed) expect(entry!.def.id).toBe(renamed);
      else expect(entry!.def.title).toBe(link.label);
    }
  });

  it("shows super admins only what the old sidebar showed only to them", async () => {
    const onlyAdmins = OLD_SIDEBAR.filter((link) => link.superAdminOnly).map((link) => link.href);
    const nav = await legacyNav();
    expect(nav.filter((e) => e.def.audience === "super-admin").map((e) => e.def.href)).toEqual(onlyAdmins);
  });

  it("keeps every link the home page's old quick-link row offered", async () => {
    const hrefs = new Set<string>((await legacyNav()).map((e) => e.def.href));
    expect(OLD_QUICK_LINKS.filter((href) => !hrefs.has(href))).toEqual([]);
  });

  it("reaches every released catalog page from a nav entry or a page link", async () => {
    // A view entry's link goes to the path of the view it names.
    const hrefs = new Set<string>([...(await legacyNav()).map((e) => e.def.href), ...(await viewNav()).map((e) => e.path)]);
    // A page a view serves is reached through the views it is attached to or
    // linked from, which the host lists, not through a page file.
    const released = MGM_BUNDLED_PLUGINS.flatMap((p) => p.pages.filter((page) => page.servedBy === undefined).map((page) => page.path)).filter(
      (p) => isReleasedRoute(fill(p)),
    );
    expect(released.filter((p) => !hrefs.has(p) && !Object.hasOwn(REACHED_IN_PAGE, p))).toEqual([]);
    // Each listed page is a released page without an entry, and leads back
    // to one or to a page a view serves.
    expect(Object.keys(REACHED_IN_PAGE).filter((p) => !released.includes(p) || hrefs.has(p))).toEqual([]);
    // A walk that reaches a page a view serves ends there, as above: the
    // host lists that page through the views it is attached to or linked from.
    for (const start of Object.keys(REACHED_IN_PAGE)) {
      let at = start;
      for (let hops = 0; !hrefs.has(at) && !servedByView(at); hops++) {
        expect(hops, `${start} does not lead back to a nav entry`).toBeLessThan(5);
        const via = REACHED_IN_PAGE[at];
        expect(via, `${at} is neither a nav entry nor reached in a page`).toBeDefined();
        at = "fromView" in via ? (await contributed(via.fromView)).path : "from" in via ? via.from : via.redirectsTo;
      }
    }
  });

  it("finds each in-page link REACHED_IN_PAGE names, on the page it names", async () => {
    for (const [target, reach] of Object.entries(REACHED_IN_PAGE)) {
      if ("fromView" in reach) {
        const view = await contributed(reach.fromView);
        const links = view.examples.flatMap((example) => hrefsOf(example));
        expect(links.some((href) => pagePattern(target).test(href)), `${target}: no link to it in ${reach.fromView}'s examples`).toBe(true);
        continue;
      }
      const chain = [pageFile("from" in reach ? reach.from : target), ...(reach.via ?? [])];
      for (let i = 1; i < chain.length; i++) {
        const [file, next] = [chain[i - 1], chain[i]];
        expect(imports(file).has(withoutExt(next)), `${target}: ${file} does not import ${next}`).toBe(true);
      }
      const last = chain[chain.length - 1];
      expect(source(last).includes(reach.link), `${target}: no ${reach.link} in ${last}`).toBe(true);
    }
  });

  it("keeps each entry's title, group, icon and order", async () => {
    const nav = await legacyNav();
    const rows = nav.map(({ def }) => [def.id, [def.title, def.group, def.icon, def.order]]);
    expect(Object.fromEntries(rows)).toEqual(ROWS);
  });

  it("keeps each view entry's title, group, icon, order and view", async () => {
    const nav = await viewNav();
    const rows = nav.map(({ def }) => [def.id, [def.title, def.group, def.icon, def.order, def.view]]);
    expect(Object.fromEntries(rows)).toEqual(VIEW_ROWS);
  });

  it("keeps the labels the sub-navs and in-page links show today", async () => {
    // A view entry's link goes to the path of the view it names.
    const titles = new Map<string, string>([
      ...(await legacyNav()).map((e) => [e.def.href, e.def.title] as const),
      ...(await viewNav()).map((e) => [e.path, e.def.title] as const),
    ]);
    const subNavs = [
      tabs(`${GUI}/microgrids/[id]/tab-nav.tsx`, "/microgrids/[id]"),
      tabs(`${GUI}/microgrids/[id]/setup/setup-subnav.tsx`, "/microgrids/[id]/setup"),
      tabs(`${GUI}/settings/settings-subnav.tsx`, "/settings"),
    ];
    for (const found of subNavs) expect(found.length, "a sub-nav's tabs could not be read").toBeGreaterThan(0);
    const shown = [
      ...subNavs.flat(),
      {
        href: "/communities/[id]/invoice",
        label: linkText(pageFile("/communities/[id]"), "href={`/communities/${community.id}/invoice`}"),
      },
      {
        href: "/organizations/[id]/payments",
        label: linkText(pageFile("/organizations/[id]"), "href={`/organizations/${id}/payments`}"),
      },
    ];
    for (const { href, label } of shown) {
      // The Setup tab opens its first sub-tab, which has its own entry.
      if (href === "/microgrids/[id]/setup") continue;
      expect(titles.get(href), href).toBe(label);
    }
  });

  it("gives each entry the needs its page's segments name, in path order", async () => {
    for (const { plugin, def } of await legacyNav()) {
      const match = matchCatalogPage(def.href);
      expect(match?.page.path, `${def.id}: ${def.href} is not a catalog page`).toBe(def.href);
      expect(match!.plugin.name).toBe(plugin);
      expect(def.needs, def.id).toEqual(Object.values(match!.page.params));
      expect(isReleasedRoute(fill(def.href)), `${def.href} is not released`).toBe(true);
    }
  });

  it("keeps ids unique, URL-safe and stable", async () => {
    const ids = [...(await legacyNav()), ...(await viewNav())].map((e) => e.def.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const id of ids) expect(id).toMatch(/^[a-z][a-z0-9-]*\.[a-z][a-z0-9-]*$/);
    expect([...ids].sort()).toEqual([...Object.keys(ROWS), ...Object.keys(VIEW_ROWS)].sort());
  });

  it("names the Operations day's entry metering.operations and leaves metering.live reserved", async () => {
    const nav = await viewNav();
    expect(nav.find((e) => e.def.view === "metering.site-day")?.def.id).toBe("metering.operations");
    const ids = [...(await legacyNav()), ...nav].map((e) => e.def.id);
    expect(ids).not.toContain("metering.live");
  });
});
