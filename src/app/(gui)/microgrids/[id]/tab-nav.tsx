"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  announceNavigationStart,
  isSameTabClick,
} from "@/components/ui/navigation-progress";
import { microgridSetupHref } from "@/lib/microgrid-links";

// Microgrid tab nav (D2 / #53).
//
// Tab order (Operations | Billing | Setup) mirrors the operator workflow:
//   1. Operations — one day of the site: battery, power cuts, dark time.
//      First because a microgrid opens here (microgridHref in
//      src/lib/microgrid-links.ts); if microgridHref points elsewhere,
//      revisit the order.
//   2. Billing    — the monthly close job (primary working surface).
//   3. Setup      — configure-once (edges, tenants, rate schedule).
//
// Tabs are next/link <Link>s so a click is a client-side navigation and the
// (gui) layout stays mounted. Setup's pages are pages under
// microgrids/[id]/layout.tsx, so between them this microgrid header stays
// mounted too, and [id]/loading.tsx shows while the new page renders.
// Operations and Billing are not: they land on the metering.site-day and
// billing.periods views, which the catch-all (gui)/[[...path]]/page.tsx serves
// outside this layout, as it serves every billing page (a period's review
// and history included), so a click on either leaves this header behind.
// On those two pages the shell's window bar draws the same three tabs, with
// the page's own marked (sectionTabs in src/lib/gui/host/shared/legacy-view.ts,
// #238); change the two lists together. The microgrid header itself (name,
// address, time zone, Edit) stays on Setup only, on purpose: on Operations
// and Billing the context path's microgrid crumb names the microgrid and the
// window bar's tabs lead back to Setup, where it is edited, so those pages do
// not repeat a header the shell already stands in for (#238 § 4 decided this
// way). If the shell stops naming the microgrid there, revisit. The Billing tab here is never
// highlighted, since no billing page renders this nav; it stays as Setup's
// way to Billing. If a billing page or Operations is served under
// microgrids/[id]/ again, revisit.
//
// Each tab links to the page a click lands on, not to a URL that redirects:
// Setup links to its first sub-tab rather than the /setup index. Operations
// keeps its own literal rather than microgridHref, so the tab named
// Operations stays on that page if where a microgrid opens changes.
//
// Site checks (RFC #525) is a fourth tab, after Setup, drawn only when the
// layout says the plugin is on for the microgrid's organization
// (`siteChecks`): its pages are page.tsx pages under this layout, so this
// nav is the way between them and Setup. The shell's window bar on
// Operations and Billing does not draw it (sectionTabs keeps the three);
// there the dock's "Site checks" entry (checks.runs, a legacy nav entry of
// the plugin's contribution) leads to it. If sectionTabs gains it, change
// the two lists together.
//
// Active-tab match: every tab uses `startsWith` on its segment, so nested
// routes stay highlighted. The microgrid index highlights nothing;
// middleware redirects it to Operations.

const tabs = [
  { label: "Operations", segment: "operations", href: (id: string) => `/microgrids/${id}/operations` },
  { label: "Billing",    segment: "billing",    href: (id: string) => `/microgrids/${id}/billing` },
  { label: "Setup",      segment: "setup",      href: microgridSetupHref },
] as const;

const siteChecksTab = { label: "Site checks", segment: "checks", href: (id: string) => `/microgrids/${id}/checks` } as const;

export function TabNav({ microgridId, siteChecks = false }: { microgridId: string; siteChecks?: boolean }) {
  const pathname = usePathname();
  const base = `/microgrids/${microgridId}`;
  const shown = siteChecks ? [...tabs, siteChecksTab] : tabs;

  return (
    <nav
      className="flex space-x-1 overflow-x-auto border-b border-border print:hidden"
      role="tablist"
      aria-label="Microgrid sections"
    >
      {shown.map((tab) => {
        const href = tab.href(microgridId);
        const isActive = pathname.startsWith(`${base}/${tab.segment}`);

        return (
          <Link
            key={tab.label}
            href={href}
            role="tab"
            aria-selected={isActive}
            onClick={(event) => {
              if (href !== pathname && isSameTabClick(event)) {
                announceNavigationStart(href);
              }
            }}
            className={`inline-flex shrink-0 items-center whitespace-nowrap border-b-2 px-4 py-2 text-sm font-medium transition-colors ${
              isActive
                ? "border-primary text-primary"
                : "border-transparent text-muted-foreground hover:border-border hover:text-foreground"
            }`}
          >
            {tab.label}
          </Link>
        );
      })}
    </nav>
  );
}
