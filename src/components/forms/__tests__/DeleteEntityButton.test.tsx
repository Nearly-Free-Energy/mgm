// @vitest-environment jsdom
//
// DeleteEntityButton preview-error reporting.
//
// Cases:
//   (a) Without onPreviewError, a failed preview renders the inline banner.
//   (b) With onPreviewError, the message goes to the callback and no inline
//       banner renders; a new attempt first reports null.
//   (c) A preview refused because the entity holds kept billing (409) shows
//       the reason and opens no dialog.
//   (d) The DELETE carries the name the dialog asked for, typed, which the
//       community and microgrid routes require.
//   (e) An edge's DELETE carries it too, and is not sent until the name is
//       typed: DELETE /api/edges/[id] refuses a request without it (428).

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor, within } from "@testing-library/react";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
}));

import { DeleteEntityButton } from "../DeleteEntityButton";

const EDGE_ID = "11111111-1111-4111-8111-111111111111";

function stubPreviewFailure() {
  const fetchMock = vi.fn().mockResolvedValue(
    new Response(JSON.stringify({ error: "Edge not found." }), {
      status: 404,
      headers: { "content-type": "application/json" },
    })
  );
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("DeleteEntityButton preview errors", () => {
  it("(a) renders the inline banner when no onPreviewError is given", async () => {
    const fetchMock = stubPreviewFailure();
    render(<DeleteEntityButton entity="edge" id={EDGE_ID} name="Pi" />);

    fireEvent.click(screen.getByRole("button", { name: "Delete edge" }));

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("Edge not found.");
    expect(fetchMock).toHaveBeenCalledWith(
      `/api/edges/${EDGE_ID}/delete-preview`,
      expect.objectContaining({ method: "GET" })
    );
  });

  it("(b) reports the error to onPreviewError instead of rendering it", async () => {
    stubPreviewFailure();
    const onPreviewError = vi.fn();
    render(
      <DeleteEntityButton
        entity="edge"
        id={EDGE_ID}
        name="Pi"
        onPreviewError={onPreviewError}
      />
    );

    fireEvent.click(screen.getByRole("button", { name: "Delete edge" }));

    await waitFor(() =>
      expect(onPreviewError).toHaveBeenLastCalledWith("Edge not found.")
    );
    expect(onPreviewError).toHaveBeenNthCalledWith(1, null);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("(c) shows why a microgrid with kept billing cannot be deleted, and opens no dialog", async () => {
    const reason =
      "This microgrid has 2 closed billing periods. Closed billing and billing with recorded payments are kept, so this microgrid cannot be deleted.";
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ error: reason }), {
          status: 409,
          headers: { "content-type": "application/json" },
        })
      )
    );
    render(<DeleteEntityButton entity="microgrid" id={EDGE_ID} name="Kiwafu" />);

    fireEvent.click(screen.getByRole("button", { name: "Delete microgrid" }));

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain(reason);
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });
});

describe("DeleteEntityButton delete", () => {
  it("(d) sends the name the dialog asked for as the typed confirmation", async () => {
    const ID = "22222222-2222-4222-8222-222222222222";
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      if (init?.method === "GET") {
        return new Response(
          JSON.stringify({
            entity: { id: ID, name: "Kiwafu" },
            descendant_counts: { kind: "microgrid" },
            as_of: "2026-11-25T00:00:00Z",
            parent: { kind: "community", id: "33333333-3333-4333-8333-333333333333" },
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        );
      }
      return new Response(null, { status: 204 });
    });
    vi.stubGlobal("fetch", fetchMock);
    render(<DeleteEntityButton entity="microgrid" id={ID} name="Kiwafu" />);

    fireEvent.click(screen.getByRole("button", { name: "Delete microgrid" }));
    const input = await screen.findByLabelText("Type microgrid name to confirm");
    fireEvent.change(input, { target: { value: "Kiwafu" } });
    fireEvent.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "Delete microgrid" }));

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    const [url, init] = fetchMock.mock.calls[1] as [string, RequestInit];
    expect(url).toBe(`/api/microgrids/${ID}`);
    expect(init.method).toBe("DELETE");
    expect(JSON.parse(init.body as string)).toEqual({ confirmation: { acknowledged: [], typed: "Kiwafu" } });
  });

  it("(e) sends an edge's delete only once its name is typed, and with it as the confirmation", async () => {
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      if (init?.method === "GET") {
        return new Response(
          JSON.stringify({
            entity: { id: EDGE_ID, name: "Gateway 1" },
            descendant_counts: { kind: "edge" },
            as_of: "2026-11-29T00:00:00Z",
            parent: { kind: "microgrid", id: "33333333-3333-4333-8333-333333333333" },
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        );
      }
      return new Response(null, { status: 204 });
    });
    vi.stubGlobal("fetch", fetchMock);
    render(<DeleteEntityButton entity="edge" id={EDGE_ID} name="Gateway 1" />);

    fireEvent.click(screen.getByRole("button", { name: "Delete edge" }));
    const input = await screen.findByLabelText("Type edge name to confirm");
    const confirm = within(screen.getByRole("alertdialog")).getByRole("button", { name: "Delete edge" }) as HTMLButtonElement;

    // A wrong name keeps Confirm disabled, so no DELETE goes out.
    fireEvent.change(input, { target: { value: "Gateway 2" } });
    expect(confirm.disabled).toBe(true);
    fireEvent.click(confirm);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    fireEvent.change(input, { target: { value: "Gateway 1" } });
    expect(confirm.disabled).toBe(false);
    fireEvent.click(confirm);

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    const [url, init] = fetchMock.mock.calls[1] as [string, RequestInit];
    expect(url).toBe(`/api/edges/${EDGE_ID}`);
    expect(init.method).toBe("DELETE");
    expect(init.headers).toEqual({ "Content-Type": "application/json" });
    expect(JSON.parse(init.body as string)).toEqual({ confirmation: { acknowledged: [], typed: "Gateway 1" } });
  });
});
