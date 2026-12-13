// @vitest-environment jsdom
/**
 * The Edges page's delete, end to end in the browser: the row's kebab menu,
 * the real DeleteEntityButton and its typed-name dialog, with fetch stubbed.
 * edge-row-actions.test.tsx stubs the button; this one does not, so it sees
 * what the page sends to DELETE /api/edges/[id] (#318): the confirmation the
 * route requires of every request, with the edge's name typed.
 *
 * If the page's delete moves to the GUI host's typed step, this test goes
 * with it and the host's own tests cover what is sent.
 */

import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor, within } from "@testing-library/react";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
}));

vi.mock("@/components/forms/EdgeForm", () => ({
  EdgeFormModal: () => null,
}));

import { EdgeRowActions } from "../edge-row-actions";

const EDGE_ID = "11111111-1111-4111-8111-111111111111";
const MICROGRID_ID = "33333333-3333-4333-8333-333333333333";
const edge = { id: EDGE_ID, name: "Metering Pi", openems_edge_id: "edge0", role: "metering" };

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("Edges page delete", () => {
  it("sends the typed name as the confirmation, never a bare DELETE", async () => {
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      if (init?.method === "GET") {
        return new Response(
          JSON.stringify({
            entity: { id: EDGE_ID, name: "Metering Pi" },
            descendant_counts: { kind: "edge" },
            as_of: "2026-11-29T00:00:00Z",
            parent: { kind: "microgrid", id: MICROGRID_ID },
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        );
      }
      return new Response(null, { status: 204 });
    });
    vi.stubGlobal("fetch", fetchMock);
    render(<EdgeRowActions edge={edge} microgridId={MICROGRID_ID} canManage={true} />);

    const trigger = screen.getByRole("button", { name: /edge actions/i });
    fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false });
    fireEvent.mouseDown(trigger);
    fireEvent.click(trigger);
    fireEvent.click(within(screen.getByRole("menu")).getByText(/delete edge/i));

    const dialog = await screen.findByRole("alertdialog");
    const input = within(dialog).getByLabelText("Type edge name to confirm");
    fireEvent.change(input, { target: { value: "Metering Pi" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Delete edge" }));

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    const deletes = fetchMock.mock.calls.filter(([, init]) => (init as RequestInit | undefined)?.method === "DELETE");
    expect(deletes).toHaveLength(1);
    const [url, init] = deletes[0] as [string, RequestInit];
    expect(url).toBe(`/api/edges/${EDGE_ID}`);
    expect(init.body).toBeTruthy();
    expect(JSON.parse(init.body as string)).toEqual({ confirmation: { acknowledged: [], typed: "Metering Pi" } });
  });
});
