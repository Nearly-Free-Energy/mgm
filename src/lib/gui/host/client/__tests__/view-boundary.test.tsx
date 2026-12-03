import { act, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { InitialView, Manifest, ViewState } from "../../../contract";
import { HostKitProvider } from "../host-kit-provider";
import { useKitState, useView } from "../kit-provider";
import { KitRuntimeProvider } from "../kit-runtime";
import { PageTrail, ViewBoundary, ViewUnavailable } from "../view-boundary";
import { initial, manifest, MG, model, ORG, recordingRuntime } from "./kit-test-utils";

vi.mock("next/navigation", () => ({
  usePathname: () => null,
  useSearchParams: () => null,
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
}));

afterEach(() => {
  vi.clearAllMocks();
  document.cookie = "mgm-org=; Max-Age=0; Path=/";
});

const OPERATIONS = `/microgrids/${MG}/operations`;

function withNav(): Manifest {
  const m = manifest();
  m.org.places = [{ kind: "microgrid", id: MG, label: "Site", href: `/microgrids/${MG}` }];
  m.org.nav = [
    { id: "org.today", title: "Dashboard", group: "operate", icon: "today", order: 10, href: "/", needs: [] },
    {
      id: "metering.operations",
      title: "Operations",
      group: "operate",
      icon: "live",
      order: 40,
      href: "/microgrids/[microgrid]/operations",
      needs: ["microgrid"],
    },
  ] as Manifest["org"]["nav"];
  return m;
}

const day = model({ view: "metering.site-day", title: "Tuesday 10 November" });

describe("ViewBoundary on a contributed view's page", () => {
  const seen: ViewState[] = [];
  function Probe() {
    seen.push(useView());
    return null;
  }
  const tree = (runtime: ReturnType<typeof recordingRuntime>, pathname: string, start: InitialView = initial, withBoundary = true) => (
    <KitRuntimeProvider runtime={{ ...runtime, pathname }}>
      <HostKitProvider manifest={withNav()} initial={start}>
        {withBoundary && <ViewBoundary model={day} />}
        <Probe />
      </HostKitProvider>
    </KitRuntimeProvider>
  );

  it("publishes the view's title with the scope and trail its path names in the manifest", () => {
    const runtime = recordingRuntime();
    render(tree(runtime, OPERATIONS));
    const view = seen.at(-1)!;
    expect(view).toMatchObject({ view: "metering.site-day", title: "Tuesday 10 November", model: day });
    expect(view.scope.microgrid?.id).toBe(MG);
    expect(view.scope.organization?.id).toBe(ORG);
    expect(view.trail.map((crumb) => crumb.label)).toEqual(["Org", "Site", "Operations"]);
    expect(runtime.refresh).not.toHaveBeenCalled();
  });

  it("shows the layout's initial view on its own pathname before any boundary, and follows the pathname after", () => {
    const runtime = recordingRuntime();
    const first: InitialView = { ...initial, view: "metering.site-day", title: "From the layout" };
    const { rerender } = render(tree(runtime, OPERATIONS, first, false));
    expect(seen.at(-1)).toMatchObject({ view: "metering.site-day", title: "From the layout", model: null });

    rerender(tree(runtime, "/", first, false));
    expect(seen.at(-1)).toMatchObject({ view: null, title: "Dashboard" });
  });

  it("takes a new initial view from the layout on the pathname current when it arrives", () => {
    const runtime = recordingRuntime();
    const a: InitialView = { ...initial, view: "metering.site-day", title: "A" };
    const b: InitialView = { ...initial, view: "metering.site-day", title: "B" };
    const { rerender } = render(tree(runtime, OPERATIONS, a, false));
    rerender(tree(runtime, OPERATIONS, b, false));
    expect(seen.at(-1)).toMatchObject({ view: "metering.site-day", title: "B" });

    // The layout's render belongs to OPERATIONS; a soft navigation away resolves the new pathname.
    rerender(tree(runtime, "/", b, false));
    expect(seen.at(-1)).toMatchObject({ view: null, title: "Dashboard" });
  });

  it("rebuilds the manifest once when the boundary's view is unplaced, even where the legacy view is placed", () => {
    const runtime = recordingRuntime();
    const unplaced = { ...initial, view: "metering.site-day", title: "Tuesday 10 November", unplaced: true } as InitialView;
    const placed = (
      <KitRuntimeProvider runtime={{ ...runtime, pathname: OPERATIONS }}>
        <HostKitProvider manifest={withNav()} initial={initial}>
          <ViewBoundary model={day} initial={unplaced} />
          <Probe />
        </HostKitProvider>
      </KitRuntimeProvider>
    );
    const { rerender } = render(placed);
    rerender(placed);
    expect(runtime.refresh).toHaveBeenCalledTimes(1);
  });

  it("rebuilds the manifest once for a view whose place the manifest does not list", () => {
    const runtime = recordingRuntime();
    const elsewhere = "/microgrids/00000000-0000-4000-8000-0000000000b2/operations";
    const { rerender } = render(tree(runtime, elsewhere));
    rerender(tree(runtime, elsewhere));
    expect(seen.at(-1)?.title).toBe("Tuesday 10 November");
    expect(runtime.refresh).toHaveBeenCalledTimes(1);
  });
});

describe("ViewBoundary publishing a model", () => {
  // On a first load, part of the page can still be waiting to hydrate when
  // its boundary publishes the model (the site-day renderer's lazy chunk). A
  // change to the kit's context value reaches such a part and React drops
  // its server HTML, which showed as a blank frame in the browser. So the
  // model must reach useView() without the context value changing.
  it("updates useView() without changing the kit's context, so the page below the provider does not render again", () => {
    const runtime = recordingRuntime();
    const views: ViewState[] = [];
    function Probe() {
      views.push(useView());
      return null;
    }
    const states: unknown[] = [];
    function Page() {
      states.push(useKitState());
      return null;
    }
    render(
      <KitRuntimeProvider runtime={{ ...runtime, pathname: OPERATIONS }}>
        <HostKitProvider manifest={withNav()} initial={{ ...initial, view: "metering.site-day", title: "Operations" }}>
          <Probe />
          <ViewBoundary model={day} />
          <Page />
        </HostKitProvider>
      </KitRuntimeProvider>,
    );
    expect(views[0]).toMatchObject({ view: "metering.site-day", title: "Operations", model: null });
    expect(views.at(-1)).toMatchObject({ title: "Tuesday 10 November", model: day });
    expect(states).toHaveLength(1);
  });
});

describe("ViewUnavailable on a page whose view could not be loaded", () => {
  it("publishes the layout's view with no view and no model, keeping its title and trail, and withdraws on unmount", () => {
    const runtime = recordingRuntime();
    const views: ViewState[] = [];
    function Probe() {
      views.push(useView());
      return null;
    }
    const first: InitialView = { ...initial, view: "metering.site-day", title: "Operations" };
    const page = (refused: boolean) => (
      <KitRuntimeProvider runtime={{ ...runtime, pathname: OPERATIONS }}>
        <HostKitProvider manifest={withNav()} initial={first}>
          {refused && <ViewUnavailable />}
          <Probe />
        </HostKitProvider>
      </KitRuntimeProvider>
    );
    const { rerender } = render(page(true));
    expect(views.at(-1)).toMatchObject({ view: null, title: "Operations", model: null, trail: first.trail });
    rerender(page(false));
    expect(views.at(-1)).toMatchObject({ view: "metering.site-day", title: "Operations", model: null });
  });
});

describe("PageTrail on a page served outside the contract (#238)", () => {
  it("adds the page's crumbs after the path's trail, with no view and no model, and withdraws them on unmount", () => {
    const runtime = recordingRuntime();
    const views: ViewState[] = [];
    function Probe() {
      views.push(useView());
      return null;
    }
    const email = `/organizations/${ORG}/email`;
    const page = (named: boolean) => (
      <KitRuntimeProvider runtime={{ ...runtime, pathname: email }}>
        <HostKitProvider manifest={withNav()} initial={initial}>
          {named && (
            <PageTrail
              crumbs={[
                // The organization is in the trail already; it is not repeated.
                { label: "Org", href: `/organizations/${ORG}` },
                { label: "Email", href: email },
              ]}
            />
          )}
          <Probe />
        </HostKitProvider>
      </KitRuntimeProvider>
    );
    const { rerender } = render(page(true));
    expect(views.at(-1)).toMatchObject({ view: null, model: null });
    expect(views.at(-1)!.trail).toEqual([
      { label: "Org", href: `/organizations/${ORG}` },
      { label: "Email", href: email },
    ]);
    rerender(page(false));
    expect(views.at(-1)!.trail).toEqual([{ label: "Org", href: `/organizations/${ORG}` }]);
  });

  it("leaves a newer boundary in place when it unmounts after one was published (#418 review)", () => {
    const runtime = recordingRuntime();
    const states: ReturnType<typeof useKitState>[] = [];
    function Grab() {
      states.push(useKitState());
      return null;
    }
    const email = `/organizations/${ORG}/email`;
    const page = (named: boolean) => (
      <KitRuntimeProvider runtime={{ ...runtime, pathname: email }}>
        <HostKitProvider manifest={withNav()} initial={initial}>
          {named && <PageTrail crumbs={[{ label: "Email", href: email }]} />}
          <Grab />
        </HostKitProvider>
      </KitRuntimeProvider>
    );
    const { rerender } = render(page(true));
    const newer = { pathname: email, initial: { ...initial, view: null }, model: null };
    act(() => states.at(-1)!.setBoundary(newer));
    rerender(page(false));
    expect(states.at(-1)!.boundaries.get()).toBe(newer);
  });
});
