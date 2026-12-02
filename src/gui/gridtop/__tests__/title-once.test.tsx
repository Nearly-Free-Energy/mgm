import { screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderModel, renderShell, type ManifestFixture, type Rendered } from "@/lib/gui/conformance";
import type { ActionRef, InitialView, LinkRef, ViewModel, ViewState } from "@/lib/gui/contract";
import { kit } from "@/lib/gui/kit";
import { GridtopGui } from "..";
import { inWindowBar } from "../page-view";
import { barActions } from "../shell/window-bar";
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
const hidden = (el: Element | null): boolean => !!el && (el.classList.contains("sr-only") || hidden(el.parentElement));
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
