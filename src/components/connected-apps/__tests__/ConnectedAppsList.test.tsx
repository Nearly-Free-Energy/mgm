// @vitest-environment jsdom
/**
 * ConnectedAppsList — the person's own connected apps with Revoke (#273).
 *
 * fetch and the router are mocked; every other component renders for real.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ConnectedApp } from "@/lib/auth/connected-apps";
import { ConnectedAppsList, sessionsText } from "../ConnectedAppsList";

const mockRefresh = vi.fn();
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), refresh: mockRefresh }),
}));

const CLI: ConnectedApp = {
  clientId: "7c0f3a5e-1b2d-4e8f-9a6b-3c4d5e6f7a8b",
  kind: "operator",
  label: "MGM CLI",
  grantedAt: "2026-11-30T10:00:00Z",
  sessions: 2,
};
const BRIDGE: ConnectedApp = {
  clientId: "11111111-1111-4111-8111-111111111111",
  kind: "agent",
  label: "MGM assistant bridge",
  grantedAt: "2026-11-01T08:00:00Z",
  sessions: 0,
};
const UNLISTED: ConnectedApp = {
  clientId: "22222222-2222-4222-8222-222222222222",
  kind: null,
  label: null,
  grantedAt: "2026-10-01T08:00:00Z",
  sessions: 1,
};

const fetchMock = vi.fn();

function answer(status: number, body?: unknown) {
  return new Response(body === undefined ? null : JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

async function revoke(name: string, response: Response) {
  fetchMock.mockResolvedValueOnce(response);
  fireEvent.click(screen.getByRole("button", { name: `Revoke ${name}` }));
  const dialog = await screen.findByRole("alertdialog");
  fireEvent.click(within(dialog).getByRole("button", { name: "Revoke" }));
  return dialog;
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("ConnectedAppsList: what it shows", () => {
  it("names each app by its kind first, then its label, what it may do, when it was connected and its sessions", () => {
    render(<ConnectedAppsList apps={[CLI, BRIDGE]} />);
    const items = within(screen.getByRole("list")).getAllByRole("listitem");
    expect(items).toHaveLength(2);
    expect(within(items[0]).getByText("Command line").className).toContain("font-semibold");
    expect(items[0].textContent).toContain("MGM CLI");
    expect(items[0].textContent).toContain("It can see and change everything you can in MGM");
    expect(items[0].textContent).toContain("Connected Nov 30, 2026");
    expect(items[0].textContent).toContain("2 sessions signed in");
    expect(within(items[1]).getByText("Assistant")).toBeTruthy();
    expect(items[1].textContent).toContain("Not signed in now");
  });

  it("names a client MGM no longer lists, which can still be revoked", () => {
    render(<ConnectedAppsList apps={[UNLISTED]} />);
    expect(screen.getByText("An app MGM no longer accepts")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Revoke An app MGM no longer accepts" })).toBeTruthy();
  });

  it("heads the list at level 2 under a page's own heading, and at level 1 where it is the page", () => {
    const { unmount } = render(<ConnectedAppsList apps={[CLI]} />);
    expect(screen.getByRole("heading", { name: "Connected apps" }).tagName).toBe("H2");
    unmount();
    render(<ConnectedAppsList apps={[CLI]} headingLevel={1} />);
    expect(screen.getByRole("heading", { name: "Connected apps" }).tagName).toBe("H1");
  });

  it("counts sessions, not devices", () => {
    expect(sessionsText(0)).toBe("Not signed in now");
    expect(sessionsText(1)).toBe("1 session signed in");
    expect(sessionsText(3)).toBe("3 sessions signed in");
  });

  it("shows the empty state, and no list, when nothing is connected", () => {
    render(<ConnectedAppsList apps={[]} />);
    expect(screen.getByText("No apps are connected")).toBeTruthy();
    expect(screen.queryByRole("list")).toBeNull();
  });

  it("says the list could not be read, never that nothing is connected", () => {
    render(<ConnectedAppsList apps={null} />);
    expect(screen.getByText("Could not load your connected apps")).toBeTruthy();
    expect(screen.queryByText("No apps are connected")).toBeNull();
  });
});

describe("ConnectedAppsList: Revoke", () => {
  it("asks first, then sends DELETE for that app and refreshes the list", async () => {
    render(<ConnectedAppsList apps={[CLI, BRIDGE]} />);
    fireEvent.click(screen.getByRole("button", { name: "Revoke Command line" }));
    const dialog = await screen.findByRole("alertdialog");
    expect(dialog.textContent).toContain("Revoke Command line?");
    expect(dialog.textContent).toContain("MGM refuses MGM CLI at once");
    expect(dialog.textContent).toContain("still works at the database API until it expires");
    expect(fetchMock).not.toHaveBeenCalled();

    fetchMock.mockResolvedValueOnce(answer(204));
    fireEvent.click(within(dialog).getByRole("button", { name: "Revoke" }));
    await waitFor(() => expect(mockRefresh).toHaveBeenCalledTimes(1));
    expect(fetchMock).toHaveBeenCalledWith(`/api/auth/connected-apps/${CLI.clientId}`, { method: "DELETE" });
    expect(screen.getByText("Command line revoked.")).toBeTruthy();
  });

  it("treats an app already revoked elsewhere as revoked", async () => {
    render(<ConnectedAppsList apps={[CLI]} />);
    await revoke("Command line", answer(404, { code: "not_connected", error: "This app is not connected to your account." }));
    await waitFor(() => expect(mockRefresh).toHaveBeenCalledTimes(1));
  });

  it("shows the route's error in the dialog, with Retry, and refreshes nothing", async () => {
    render(<ConnectedAppsList apps={[CLI]} />);
    const dialog = await revoke("Command line", answer(502, { code: "revoke_failed", error: "MGM could not revoke this app. Try again." }));
    await within(dialog).findByText("MGM could not revoke this app. Try again.");
    expect(mockRefresh).not.toHaveBeenCalled();
  });

  it("says MGM could not be reached when the request never arrives", async () => {
    render(<ConnectedAppsList apps={[CLI]} />);
    fetchMock.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    fireEvent.click(screen.getByRole("button", { name: "Revoke Command line" }));
    const dialog = await screen.findByRole("alertdialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Revoke" }));
    await within(dialog).findByText(/Could not reach MGM/);
    expect(mockRefresh).not.toHaveBeenCalled();
  });
});
