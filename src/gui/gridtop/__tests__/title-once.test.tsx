import { screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ModelView, renderModel, renderShell, type ManifestFixture, type Rendered } from "@/lib/gui/conformance";
import type { ActionRef, InitialView, LinkRef, Manifest, ModelOf, ViewModel, ViewState } from "@/lib/gui/contract";
import { kit } from "@/lib/gui/kit";
import { GridtopGui } from "..";
import { inWindowBar } from "../page-view";
import { barActions } from "../shell/window-bar";
import { dayModel, monthModel } from "../renderers/tenant-usage/__tests__/usage-fixture";
import { EAST, EAST_TRAIL, KASANA, ORG, placesFixture } from "./places-fixture";

// #238 sections 1 and 2: Gridtop's window bar draws the page view's title,
// subtitle, actions and links, and the kit's view below it must not draw
// them again. One h1 per page, visually hidden, from the kit's header.

const NEW_PERIOD: ActionRef = { action: "billing.create-period", params: { microgrid: "m1" }, label: "New billing period", enabled: true };
const OPERATIONS: LinkRef = { id: "billing.operations", label: "Operations", href: "/microgrids/m1/operations" };

const PERIODS: ViewModel = {
  type: "view",
  view: "billing.periods",
  kind: "collection",
  title: "Billing periods",
  subtitle: "East · UGX",
  org: "o1",
  trail: [],
  body: {
    columns: [{ key: "name", label: "Period", type: "text", priority: 1 }],
    rows: [{ id: "p1", cells: { name: { t: "text", text: "October 2026" } }, actions: [] }],
    empty: { title: "No billing periods yet", text: "Create the first one.", action: NEW_PERIOD },
  },
  actions: [NEW_PERIOD],
  links: [OPERATIONS],
  attached: [{ view: "billing.current-periods", title: "Current", href: "/billing", hint: "tab" }],
};

const EMPTY_PERIODS: ViewModel = { ...PERIODS, body: { ...(PERIODS as Extract<ViewModel, { kind: "collection" }>).body, rows: [] } } as ViewModel;

const atPeriods = (view: InitialView["view"] = "billing.periods"): ManifestFixture =>
  placesFixture({
    pathname: "/microgrids/m1/billing",
    initial: { view, title: "Billing periods", trail: EAST_TRAIL, tabs: [], scope: { organization: ORG, community: KASANA, microgrid: EAST } },
  });

function withModel(model: ViewModel | null) {
  const real = kit.useView;
  vi.spyOn(kit, "useView").mockImplementation((): ViewState => ({ ...real(), model }));
}

let rendered: Rendered | Omit<Rendered, "goTo"> | null = null;
afterEach(() => {
  rendered?.unmount();
  rendered = null;
  vi.restoreAllMocks();
});

const bar = () => document.querySelector<HTMLElement>("[data-window-bar]")!;
const page = () => document.querySelector<HTMLElement>("main [data-gui-view]")!;
const hidden = (el: Element | null): boolean =>
  !!el && (el.classList.contains("sr-only") || el.classList.contains("gt:sr-only") || hidden(el.parentElement));
/** Text nodes outside the window bar that show `text`, leaving out visually hidden ones. */
function shownInPage(text: string): Element[] {
  return [...page().querySelectorAll("*")].filter((el) => !hidden(el) && [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent === text));
}

describe("Gridtop: the page's title shows once (#238)", () => {
  it("leaves the title, subtitle, actions, links and tabs to the window bar, with one h1", async () => {
    withModel(PERIODS);
    rendered = await renderShell(GridtopGui, atPeriods(), <GridtopGui.View model={PERIODS} />);
    expect(screen.getAllByRole("heading", { level: 1 }).map((h) => [h.textContent, h.className])).toEqual([["Billing periods", "sr-only"]]);
    expect(shownInPage("Billing periods")).toEqual([]);
    expect(shownInPage("East · UGX")).toEqual([]);
    // Each control once, in the bar (wide row; the compact bar keeps them behind ⋯).
    expect(screen.getAllByRole("button", { name: "New billing period" })).toHaveLength(1);
    expect(within(bar()).getByRole("button", { name: "New billing period" })).toBeTruthy();
    expect(within(page()).queryByRole("link", { name: "Operations" })).toBeNull();
    expect(within(page()).queryByRole("navigation", { name: "Related views" })).toBeNull();
    expect(bar().textContent).toContain("Billing periods");
    expect(bar().textContent).toContain("East · UGX");
  });

  it("already leaves the header to the bar on the first paint, before the model is published", async () => {
    rendered = await renderShell(GridtopGui, atPeriods(), <GridtopGui.View model={PERIODS} />);
    expect(bar().getAttribute("aria-busy")).toBe("true");
    expect(screen.getAllByRole("heading", { level: 1 }).map((h) => h.className)).toEqual(["sr-only"]);
    expect(shownInPage("Billing periods")).toEqual([]);
    // The subtitle's lines are held at both widths, so the page does not move
    // when the model brings the subtitle. Its controls come with the model,
    // after hydration (page-view.tsx says why).
    const held = [...bar().querySelectorAll("p[aria-hidden=true]")].map((p) => [p.textContent, p.classList.contains("gt:medium:hidden")]);
    expect(held).toEqual([
      ["\u00a0", false],
      ["\u00a0", true],
    ]);
  });

  it("then offers the subtitle, actions and links from the bar once the page publishes its model", async () => {
    rendered = await renderShell(GridtopGui, atPeriods(), <GridtopGui.View model={PERIODS} />);
    expect(within(bar()).queryByRole("link", { name: "Operations" })).toBeNull();
    rendered.unmount();
    withModel(PERIODS);
    rendered = await renderShell(GridtopGui, atPeriods(), <GridtopGui.View model={PERIODS} />);
    expect(bar().getAttribute("aria-busy")).toBeNull();
    expect(bar().querySelectorAll("p[aria-hidden=true]")).toHaveLength(0);
    expect(within(bar()).getByRole("link", { name: "Operations" }).getAttribute("href")).toBe("/microgrids/m1/operations");
    expect(within(bar()).getByRole("button", { name: "Actions" })).toBeTruthy();
    expect([...bar().querySelectorAll("p")].filter((p) => p.textContent === "East · UGX")).toHaveLength(2);
  });

  it("holds no subtitle line below 600 px on the first paint of a view a bespoke renderer may draw", async () => {
    rendered = await renderShell(GridtopGui, atPeriods("metering.site-day"), <p>The day</p>);
    const held = [...bar().querySelectorAll("p[aria-hidden=true]")].map((p) => p.classList.contains("gt:medium:hidden"));
    expect(held).toEqual([false]);
  });

  it("shows the subtitle under the compact bar below 600 px", async () => {
    withModel(PERIODS);
    rendered = await renderShell(GridtopGui, atPeriods(), <GridtopGui.View model={PERIODS} />);
    const line = [...bar().querySelectorAll("p")].find((p) => p.textContent === "East · UGX" && p.classList.contains("gt:medium:hidden"));
    expect(line).toBeTruthy();
  });

  it("at zero rows leaves the create action to the empty state (design rule 6)", async () => {
    withModel(EMPTY_PERIODS);
    rendered = await renderShell(GridtopGui, atPeriods(), <GridtopGui.View model={EMPTY_PERIODS} />);
    expect(screen.getAllByRole("button", { name: "New billing period" })).toHaveLength(1);
    expect(within(bar()).queryByRole("button", { name: "New billing period" })).toBeNull();
    expect(barActions(EMPTY_PERIODS)).toEqual([]);
    expect(barActions(PERIODS)).toEqual([NEW_PERIOD]);
  });

  it("keeps the whole header where no window bar draws it", async () => {
    rendered = await renderModel(GridtopGui, PERIODS);
    expect(screen.getByRole("heading", { level: 1, name: "Billing periods" }).className).not.toContain("sr-only");
    expect(screen.getByRole("button", { name: "New billing period" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "Operations" })).toBeTruthy();
  });

  it("asks whether the bar draws the header from the page's view or its model, and not for a bespoke renderer's view", () => {
    const none = { view: null, model: null };
    expect(inWindowBar(none, PERIODS)).toBe(false);
    expect(inWindowBar({ view: "billing.periods", model: null }, PERIODS)).toBe(true);
    expect(inWindowBar({ view: null, model: PERIODS }, PERIODS)).toBe(true);
    expect(inWindowBar({ view: "org.today", model: null }, PERIODS)).toBe(false);
    const review = { view: "billing.period-review", ext: { schema: "billing.period-review@1", data: {} } } as Pick<ViewModel, "view" | "ext">;
    expect(inWindowBar({ view: "billing.period-review", model: null }, review)).toBe(false);
  });
});

// The send queue's renderer hands a model it cannot read to the kit's view,
// which leaves the header to the bar on the queue's own page, as GridtopView does.
const QUEUE: ModelOf<"collection"> = {
  type: "view",
  view: "billing.send-queue",
  kind: "collection",
  title: "October 2026 payment links",
  subtitle: "East · UGX",
  org: "o1",
  trail: [],
  body: { columns: [{ key: "name", label: "Tenant", type: "text", priority: 1 }], rows: [], empty: { title: "No bills to send", text: "Nothing yet." } },
  actions: [],
  links: [{ id: "billing.period", label: "Back to period", href: "/microgrids/m1/billing/p1" }],
  attached: [],
  ext: { schema: "billing.send-queue@1", data: { unreadable: true } },
};

describe("Gridtop: the title shows once on views drawn by a renderer's fallback and on tenant pages (#238)", () => {
  it("draws the send queue's fallback with one h1 and the header in the bar on its own page", async () => {
    withModel(QUEUE);
    const at = placesFixture({
      pathname: "/microgrids/m1/billing/p1/send",
      initial: { view: "billing.send-queue", title: QUEUE.title, trail: EAST_TRAIL, tabs: [], scope: { organization: ORG, community: KASANA, microgrid: EAST } },
    });
    rendered = await renderShell(GridtopGui, at, <ModelView gui={GridtopGui} model={QUEUE} />);
    await waitFor(() => expect(page()).toBeTruthy());
    await waitFor(() => expect(within(page()).getByText("No bills to send")).toBeTruthy());
    expect(screen.getAllByRole("heading", { level: 1 }).map((h) => [h.textContent, h.className])).toEqual([[QUEUE.title, "sr-only"]]);
    expect(shownInPage(QUEUE.title)).toEqual([]);
    expect(shownInPage("East · UGX")).toEqual([]);
    expect(screen.getAllByRole("link", { name: "Back to period" })).toHaveLength(1);
    expect(within(bar()).getByRole("link", { name: "Back to period" })).toBeTruthy();
  });

  it("keeps one h1 when a section the kit draws is attached to the send queue", async () => {
    const SETUP_HREF = "/microgrids/m1/billing/p1/payment-setup" as const;
    const withSection: ModelOf<"collection"> = {
      ...QUEUE,
      attached: [{ view: "payments.payment-setup", title: "Payment setup", href: SETUP_HREF, hint: "section" }],
    };
    const SETUP: ModelOf<"record"> = {
      type: "view",
      view: "payments.payment-setup",
      kind: "record",
      title: "Payment setup",
      org: "o1",
      trail: [],
      body: { sections: [{ title: "Provider", fields: [{ key: "p", label: "Provider", value: { t: "text", text: "Pesapal" } }] }] },
      actions: [],
      links: [],
      attached: [],
    };
    withModel(withSection);
    vi.spyOn(kit, "loadView").mockImplementation(async () => SETUP);
    const at = placesFixture({
      pathname: "/microgrids/m1/billing/p1/send",
      initial: { view: "billing.send-queue", title: QUEUE.title, trail: EAST_TRAIL, tabs: [], scope: { organization: ORG, community: KASANA, microgrid: EAST } },
    });
    rendered = await renderShell(GridtopGui, at, <ModelView gui={GridtopGui} model={withSection} />);
    await screen.findByRole("heading", { level: 2, name: "Payment setup" });
    expect(screen.getAllByRole("heading", { level: 1 }).map((h) => h.textContent)).toEqual([QUEUE.title]);
    expect(screen.getByRole("heading", { level: 3, name: "Provider" })).toBeTruthy();
  });

  it("shows a tenant's home title once, in the bar, with one h1", async () => {
    const HOME: ModelOf<"record"> = {
      type: "view",
      view: "tenant.home",
      kind: "record",
      title: "My home",
      subtitle: "Grace Namata",
      org: null,
      trail: [],
      body: { sections: [{ title: "This month", fields: [{ key: "used", label: "Used so far", value: { t: "text", text: "12 kWh" } }] }] },
      actions: [],
      links: [],
      attached: [],
    };
    withModel(HOME);
    const unit = { kind: "organization" as const, id: "u1", label: "Grace Namata", href: "/my" as const };
    const nav: Manifest["org"]["nav"] = [{ id: "tenant.home", title: "My home", icon: "tenants", group: "operate", order: 80, href: "/my", needs: [] }];
    const at = placesFixture({
      pathname: "/my",
      nav,
      places: [{ kind: "tenant", id: "u1", label: "Grace Namata", href: "/my" }],
      orgs: [],
      initial: { view: "tenant.home", title: "My home", trail: [{ label: "Grace Namata", href: "/my" }], tabs: [], scope: { organization: unit } },
    });
    rendered = await renderShell(GridtopGui, at, <ModelView gui={GridtopGui} model={HOME} />);
    await waitFor(() => expect(within(page()).getByText("12 kWh")).toBeTruthy());
    expect(screen.getAllByRole("heading", { level: 1 }).map((h) => [h.textContent, h.className])).toEqual([["My home", "sr-only"]]);
    expect(shownInPage("My home")).toEqual([]);
    expect(bar().textContent).toContain("My home");
  });

  for (const [name, build, pathname] of [
    ["usage month", () => monthModel(), "/my/usage"],
    ["usage day", () => dayModel(), "/my/usage/day"],
  ] as const) {
    it(`shows a tenant's ${name} period once, in the bar, with one h1`, async () => {
      const model = build();
      withModel(model);
      const unit = { kind: "organization" as const, id: "u1", label: "Unit 7", href: "/my" as const };
      const at = placesFixture({
        pathname,
        nav: [],
        places: [{ kind: "tenant", id: "u1", label: "Unit 7", href: "/my" }],
        orgs: [],
        initial: { view: model.view, title: model.title, trail: [{ label: "Unit 7", href: "/my" }], tabs: [], scope: { organization: unit } },
      });
      rendered = await renderShell(GridtopGui, at, <ModelView gui={GridtopGui} model={model} />);
      await waitFor(() => expect(page()).toBeTruthy());
      await waitFor(() => expect(page().getAttribute("data-gridtop-renderer")).toMatch(/^tenant-usage-/));
      expect(screen.getAllByRole("heading", { level: 1 }).map((h) => h.textContent)).toEqual([model.title]);
      expect(shownInPage(model.title)).toEqual([]);
      expect(bar().textContent).toContain(model.title);
      // The total once, after the figures.
      expect(shownInPage("Total")).toHaveLength(1);
    });
  }
});
