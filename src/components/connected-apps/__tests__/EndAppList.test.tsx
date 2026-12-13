// @vitest-environment jsdom
/**
 * EndAppList — another person's connected apps with End app, for an
 * administrator (#273). fetch and the router are mocked; every other
 * component renders for real.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ConnectedApp } from "@/lib/auth/connected-apps";
import { EndAppList } from "../EndAppList";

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
const UNLISTED: ConnectedApp = {
  clientId: "22222222-2222-4222-8222-222222222222",
  kind: null,
  label: null,
  grantedAt: "2026-10-01T08:00:00Z",
  sessions: 0,
};
const PATH = "/api/users/33333333-3333-4333-8333-333333333333/apps/end";
const PERSON = "peer@example.test";

const fetchMock = vi.fn();
const answer = (status: number, body?: unknown) =>
  new Response(body === undefined ? null : JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

async function end(name: string, response: Response) {
  fetchMock.mockResolvedValueOnce(response);
  fireEvent.click(screen.getByRole("button", { name: `End ${name} for ${PERSON}` }));
  const dialog = await screen.findByRole("alertdialog");
  fireEvent.click(within(dialog).getByRole("button", { name: "End app" }));
  return dialog;
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("EndAppList", () => {
  it("names each app by its kind and label, with its sessions", () => {
    render(<EndAppList apps={[CLI, UNLISTED]} person={PERSON} endPath={PATH} />);
    const items = within(screen.getByRole("list")).getAllByRole("listitem");
    expect(items[0].textContent).toContain("Command line");
    expect(items[0].textContent).toContain("MGM CLI");
    expect(items[0].textContent).toContain("2 sessions signed in");
    expect(items[1].textContent).toContain("An app MGM no longer accepts");
    expect(items[1].textContent).toContain("Not signed in now");
  });

  it("renders nothing for no apps", () => {
    const { container } = render(<EndAppList apps={[]} person={PERSON} endPath={PATH} />);
    expect(container.textContent).toBe("");
  });

  it("asks first, then posts the app with the ceremony's empty confirmation and refreshes", async () => {
    render(<EndAppList apps={[CLI]} person={PERSON} endPath={PATH} />);
    const dialog = await end("Command line", answer(200, { sessions_ended: 2, consent_revoked: true }));
    expect(dialog.textContent).toContain("at once, and it can no longer refresh its sign-in");
    expect(dialog.textContent).toContain("still works at the database API until it expires");
    expect(dialog.textContent).toContain(PERSON);
    await waitFor(() => expect(mockRefresh).toHaveBeenCalledTimes(1));
    expect(fetchMock).toHaveBeenCalledWith(PATH, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ client_id: CLI.clientId, confirmation: { acknowledged: [] } }),
    });
    await waitFor(() => expect(screen.getByText(`Command line ended for ${PERSON}.`)).toBeTruthy());
  });

  it("shows the route's refusal in the dialog and does not refresh", async () => {
    render(<EndAppList apps={[CLI]} person={PERSON} endPath={PATH} />);
    const dialog = await end("Command line", answer(403, { error: "You do not have permission to end this person's apps.", code: "forbidden" }));
    await waitFor(() => expect(dialog.textContent).toContain("You do not have permission to end this person's apps."));
    expect(mockRefresh).not.toHaveBeenCalled();
  });
});
