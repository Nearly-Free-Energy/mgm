/**
 * SettingsConnectedAppsPage server component tests (#273).
 *
 * The page reads the person's own apps through fn_client_grants_list with
 * the person's own client and passes them to ConnectedAppsList. A read that
 * fails reaches the list as null, so it never says nothing is connected.
 * A person whose rows are all tenant rows is kept to tenant pages first,
 * tested for every page in src/app/(gui)/__tests__/tenant-only-pages.test.tsx.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type React from "react";

const mockRpc = vi.fn();
const mockGetUser = vi.fn();
const order: string[] = [];

vi.mock("@/lib/gui/host/server/tenant-pages", () => ({
  keepTenantOnlyToTenantPages: async () => {
    order.push("keep");
  },
}));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => {
    order.push("client");
    return { rpc: mockRpc, auth: { getUser: mockGetUser } };
  },
}));

import SettingsConnectedAppsPage from "../page";
import { ConnectedAppsList } from "@/components/connected-apps/ConnectedAppsList";

const ROW = {
  client_id: "7c0f3a5e-1b2d-4e8f-9a6b-3c4d5e6f7a8b",
  kind: "operator",
  label: "MGM CLI",
  granted_at: "2026-11-30T10:00:00Z",
  sessions: 1,
};

/** The ConnectedAppsList element the page renders, and its props. */
function listOf(element: React.ReactElement | null) {
  const child = (element as React.ReactElement<{ children: React.ReactElement<{ apps: unknown }> }>).props.children;
  expect(child.type).toBe(ConnectedAppsList);
  return child.props.apps;
}

beforeEach(() => {
  vi.clearAllMocks();
  order.length = 0;
  mockGetUser.mockResolvedValue({ data: { user: { id: "user-1" } } });
  mockRpc.mockResolvedValue({ data: [ROW], error: null });
});

describe("SettingsConnectedAppsPage", () => {
  it("keeps tenant-only people out first, then lists the person's own apps", async () => {
    const apps = listOf(await SettingsConnectedAppsPage());
    expect(order).toEqual(["keep", "client"]);
    expect(mockRpc).toHaveBeenCalledWith("fn_client_grants_list");
    expect(apps).toEqual([
      { clientId: ROW.client_id, kind: "operator", label: "MGM CLI", grantedAt: ROW.granted_at, sessions: 1 },
    ]);
  });

  it("passes null, never an empty list, when the read fails, and logs it", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    mockRpc.mockResolvedValue({ data: null, error: { message: "boom" } });
    expect(listOf(await SettingsConnectedAppsPage())).toBeNull();
    expect(error).toHaveBeenCalledWith(expect.stringContaining("settings.connected_apps.read"));
    error.mockRestore();
  });

  it("renders nothing without a session", async () => {
    mockGetUser.mockResolvedValue({ data: { user: null } });
    expect(await SettingsConnectedAppsPage()).toBeNull();
    expect(mockRpc).not.toHaveBeenCalled();
  });
});
