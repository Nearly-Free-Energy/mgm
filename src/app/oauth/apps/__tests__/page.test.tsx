/**
 * /oauth/apps (#273): getUser() comes first, a session Supabase Auth has
 * ended is sent to sign in and back here before anything is read, the list
 * is the person's own, read with their own client (no service role), and a
 * failed read reaches the list as null, never as "nothing is connected".
 * It reads no role, unit or plugin, so it serves staff and tenant-only
 * people alike.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { ReactElement } from "react";

const mocks = vi.hoisted(() => ({
  redirect: vi.fn((path: string) => {
    throw new Error(`redirect:${path}`);
  }),
  getUser: vi.fn(),
  rpc: vi.fn(),
  list: vi.fn(),
}));

vi.mock("next/navigation", () => ({ redirect: mocks.redirect, useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({ auth: { getUser: mocks.getUser }, rpc: mocks.rpc }),
}));
vi.mock("@/lib/supabase/service", () => ({
  createServiceClient: () => {
    throw new Error("the service role is never used here");
  },
}));
vi.mock("@/components/connected-apps/ConnectedAppsList", () => ({
  ConnectedAppsList: (props: { apps: unknown; headingLevel?: number }) => {
    mocks.list(props);
    return <p>list</p>;
  },
}));

import ConnectedAppsPage from "../page";

const ROW = {
  client_id: "7c0f3a5e-1b2d-4e8f-9a6b-3c4d5e6f7a8b",
  kind: "operator",
  label: "MGM CLI",
  granted_at: "2026-11-30T10:00:00Z",
  sessions: 1,
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getUser.mockResolvedValue({ data: { user: { id: "user-1", email: "renter@example.org" } } });
  mocks.rpc.mockResolvedValue({ data: [ROW], error: null });
});

describe("/oauth/apps", () => {
  it("sends a session Supabase Auth has ended to sign in, and back here, before reading anything", async () => {
    mocks.getUser.mockResolvedValue({ data: { user: null } });
    await expect(ConnectedAppsPage()).rejects.toThrow(`redirect:/login?next=${encodeURIComponent("/oauth/apps")}`);
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it("lists the person's own apps, read with their own client, under a page heading", async () => {
    const html = renderToStaticMarkup((await ConnectedAppsPage()) as ReactElement);
    expect(mocks.rpc).toHaveBeenCalledWith("fn_client_grants_list");
    expect(mocks.list).toHaveBeenCalledWith({
      apps: [{ clientId: ROW.client_id, kind: "operator", label: "MGM CLI", grantedAt: ROW.granted_at, sessions: 1 }],
      headingLevel: 1,
    });
    expect(html).toContain("Signed in as renter@example.org");
    expect(html).toContain('href="/"');
  });

  it("passes null, never an empty list, when the read fails, and logs no address", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    mocks.rpc.mockResolvedValue({ data: null, error: { message: "boom" } });
    renderToStaticMarkup((await ConnectedAppsPage()) as ReactElement);
    expect(mocks.list).toHaveBeenCalledWith({ apps: null, headingLevel: 1 });
    expect(error).toHaveBeenCalledWith(expect.stringContaining("oauth.connected_apps.read"));
    expect(JSON.stringify(error.mock.calls)).not.toContain("renter@example.org");
    error.mockRestore();
  });
});
