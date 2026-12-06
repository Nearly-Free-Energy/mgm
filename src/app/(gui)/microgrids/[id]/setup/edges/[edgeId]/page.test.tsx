// Setup > Edges > [edgeId] — server component test.
//
// Covers when the page decrypts the microgrid's stored OpenEMS credentials
// to colour the empty state: only after currentUserCanAccessMicrogrid (which
// asks Auth through getUser) allows it, only for an edge linked to OpenEMS,
// and only while the edge lists no devices, with a time limit, since every
// render, router.refresh() after Edit device among them, waits for it (#237).

import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

const mockFrom = vi.fn();
// The page's first call keeps a tenant-only person to tenant pages; that is
// tested for every page in src/app/(gui)/__tests__/tenant-only-pages.test.tsx.
vi.mock("@/lib/gui/host/server/tenant-pages", () => ({ keepTenantOnlyToTenantPages: async () => {} }));

vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({ from: mockFrom }),
}));

const getEdgesStatusMock = vi.fn();
vi.mock("@/lib/openems", async () => {
  const actual = await vi.importActual<typeof import("@/lib/openems")>(
    "@/lib/openems",
  );
  return {
    ...actual,
    createOpenEmsClient: () => ({ getEdgesStatus: getEdgesStatusMock }),
  };
});

vi.mock("@/lib/openems/config", () => ({
  getMicrogridEmsConfig: vi
    .fn()
    .mockResolvedValue({ type: "direct_url", url: "http://localhost:8075" }),
}));

vi.mock("@/lib/auth/access", () => ({
  currentUserCanAccessMicrogrid: vi.fn().mockResolvedValue(true),
}));

vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("NEXT_NOT_FOUND");
  },
}));

// The shell's context path publisher needs the kit; its props are recorded.
const { pageTrail } = vi.hoisted(() => ({ pageTrail: vi.fn() }));
vi.mock("@/lib/gui/host/client/view-boundary", () => ({
  PageTrail: (props: unknown) => {
    pageTrail(props);
    return null;
  },
}));

// Client components (useRouter, Radix) that cannot render in this test.
vi.mock("@/components/DiscoverDevices", () => ({ DiscoverDevices: () => null }));
vi.mock("./edge-detail-configure-button", () => ({
  EdgeDetailConfigureButton: () => null,
}));
vi.mock("./device-row-actions", () => ({ DeviceRowActions: () => null }));
vi.mock("@/components/forms/DeleteEntityButton", () => ({
  DeleteEntityButton: () => null,
}));

import EdgeDetailPage from "./page";
import * as accessModule from "@/lib/auth/access";
import * as configModule from "@/lib/openems/config";

// Every query chain resolves to { data, error: null }, whatever it calls.
function buildQuery(data: unknown) {
  const result = () => Promise.resolve({ data, error: null });
  function chain(): Record<string, unknown> {
    return new Proxy({} as Record<string, unknown>, {
      get(_target, prop) {
        if (prop === "single" || prop === "returns") return result;
        if (prop === "then") {
          return (resolve: (value: { data: unknown; error: null }) => unknown) =>
            result().then(resolve);
        }
        return () => chain();
      },
    });
  }
  return chain();
}

function mockTables(
  edge: { openems_edge_id: string | null },
  devices: Record<string, unknown>[] = [],
) {
  mockFrom.mockImplementation((table: string) => {
    if (table === "edges") {
      return buildQuery({ id: "edge-1", name: "Metering Pi", role: null, ...edge });
    }
    if (table === "devices") return buildQuery(devices);
    return buildQuery([]);
  });
}

function renderPage() {
  return EdgeDetailPage({
    params: Promise.resolve({ id: "mg-1", edgeId: "edge-1" }),
  });
}

describe("EdgeDetailPage", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("checks a linked edge's status with the stored credentials", async () => {
    mockTables({ openems_edge_id: "edge0" });
    getEdgesStatusMock.mockResolvedValue([{ edgeId: "edge0", online: true }]);

    const html = renderToStaticMarkup((await renderPage()) as React.ReactElement);

    expect(configModule.getMicrogridEmsConfig).toHaveBeenCalledWith(
      expect.anything(),
      "mg-1",
    );
    expect(html).toContain("Run discovery to see meters");
  });

  it("gives the status check a time limit (#237)", async () => {
    mockTables({ openems_edge_id: "edge0" });
    getEdgesStatusMock.mockResolvedValue([{ edgeId: "edge0", online: true }]);

    await renderPage();

    expect(getEdgesStatusMock).toHaveBeenCalledWith(["edge0"], {
      timeoutMs: expect.any(Number),
    });
    const { timeoutMs } = getEdgesStatusMock.mock.calls[0][1] as { timeoutMs: number };
    expect(timeoutMs).toBeGreaterThan(0);
    expect(timeoutMs).toBeLessThanOrEqual(5_000);
  });

  it("shows the empty state as offline when the status check gives up", async () => {
    mockTables({ openems_edge_id: "edge0" });
    getEdgesStatusMock.mockRejectedValue(new Error("did not answer in time"));

    const html = renderToStaticMarkup((await renderPage()) as React.ReactElement);

    expect(html).toContain("Edge is offline");
  });

  it("asks OpenEMS nothing while the edge lists devices (#237)", async () => {
    // Only the empty state reads the edge's status, and a refresh after
    // Edit device renders the table only once this page has rendered.
    mockTables({ openems_edge_id: "edge0" }, [
      { id: "dev-1", name: "Unit 4 meter", device_type: "consumption_meter", openems_component_id: "meter1" },
    ]);

    const html = renderToStaticMarkup((await renderPage()) as React.ReactElement);

    expect(configModule.getMicrogridEmsConfig).not.toHaveBeenCalled();
    expect(getEdgesStatusMock).not.toHaveBeenCalled();
    expect(html).toContain("Unit 4 meter");
  });

  it("does not decrypt the stored credentials when the access check fails", async () => {
    // currentUserCanAccessMicrogrid asks Auth (getUser), which refuses a
    // session signed out elsewhere even while its token still verifies.
    vi.mocked(accessModule.currentUserCanAccessMicrogrid).mockResolvedValueOnce(
      false,
    );
    mockTables({ openems_edge_id: "edge0" });

    const html = renderToStaticMarkup((await renderPage()) as React.ReactElement);

    expect(configModule.getMicrogridEmsConfig).not.toHaveBeenCalled();
    expect(getEdgesStatusMock).not.toHaveBeenCalled();
    expect(html).toContain("Edge is offline");
  });

  it("names the edge once, in its heading, with no in-page path (#238)", async () => {
    mockTables({ openems_edge_id: "edge0" });
    getEdgesStatusMock.mockResolvedValue([{ edgeId: "edge0", online: true }]);

    const html = renderToStaticMarkup((await renderPage()) as React.ReactElement);

    expect(html).not.toContain('aria-label="Hierarchy breadcrumb"');
    expect(html.split("Metering Pi")).toHaveLength(2);
    expect(html).toMatch(/<h3[^>]*>Metering Pi<\/h3>/);
    expect(html).toContain("← Back to edges");
    // The shell's context path names it after Edges & devices instead.
    expect(pageTrail).toHaveBeenCalledWith({ crumbs: [{ label: "Metering Pi", href: "/microgrids/mg-1/setup/edges/edge-1" }] });
  });

  it("does not look up credentials for an edge not linked to OpenEMS", async () => {
    mockTables({ openems_edge_id: null });

    await renderPage();

    expect(configModule.getMicrogridEmsConfig).not.toHaveBeenCalled();
  });
});
