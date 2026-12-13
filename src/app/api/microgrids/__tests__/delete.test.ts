/**
 * DELETE /api/microgrids/[id] + GET delete-preview route tests (#89), and
 * the typed name every delete must carry: 428 with no confirmation (no body,
 * `{}`, or a confirmation with nothing typed) or the wrong name.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

let canAccessReturn = true;
let pluginEnabled = true;
let getUserReturn: { user: { id: string } | null } = {
  user: { id: "user-1" },
};

const mockFromImpl = vi.fn();
const mockRpcImpl = vi.fn();
const mockSupabaseClient = {
  from: (...args: unknown[]) => mockFromImpl(...args),
  rpc: (...args: unknown[]) => mockRpcImpl(...args),
  auth: { getUser: async () => ({ data: getUserReturn }) },
};

vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => mockSupabaseClient,
}));

vi.mock("@/lib/auth/access", () => ({
  currentUserCanAccessMicrogrid: async () => canAccessReturn,
  currentUserCanAccessCommunity: async () => canAccessReturn,
  currentUserIsSuperAdmin: async () => canAccessReturn,
  getCurrentUserRoles: async () =>
    canAccessReturn
      ? [{ role: "org_manager", scope_type: "org", scope_id: "org-1" }]
      : [],
}));

vi.mock("next/cache", () => ({
  revalidatePath: vi.fn(),
}));

vi.mock("@/lib/plugins/state", () => ({
  isCommunityManagementEnabled: async () => pluginEnabled,
  // Read by the MGM runtime gate (src/lib/runtime/gate.ts).
  isPluginEnabledForOrg: async () => pluginEnabled,
}));

function chainable(result: { data: unknown; error: unknown; count?: number }) {
  const stub: {
    eq: (...args: unknown[]) => typeof stub;
    in: (...args: unknown[]) => typeof stub;
    or: (...args: unknown[]) => typeof stub;
    maybeSingle: () => Promise<unknown>;
    then: (onFulfilled: (v: unknown) => unknown) => Promise<unknown>;
  } = {
    eq: () => stub,
    in: () => stub,
    or: () => stub,
    maybeSingle: () => Promise.resolve(result),
    then: (onFulfilled) => Promise.resolve(result).then(onFulfilled),
  };
  return stub;
}

// `rows` gives the descendant counters' non-count reads per table; every
// other read returns no rows.
function configureEntityLookup(
  result: {
    data: { id: string; name: string; community_id: string } | null;
    error: { code?: string; message: string } | null;
  },
  rows: Record<string, unknown[]> = {}
) {
  mockFromImpl.mockImplementation((table: string) => {
    if (table === "microgrids") {
      return {
        select: () => ({
          eq: () => ({ maybeSingle: async () => result }),
        }),
      };
    }
    if (table === "communities") {
      // Parent lookup: the organization the runtime gate checks.
      return {
        select: () => ({
          eq: () => ({
            maybeSingle: async () => ({
              data: { org_id: "550e8400-e29b-41d4-a716-4466554400f0" },
              error: null,
            }),
          }),
        }),
      };
    }
    return {
      select: (_cols: string, opts?: { count?: string; head?: boolean }) =>
        opts?.head
          ? chainable({ data: null, error: null, count: 0 })
          : chainable({ data: rows[table] ?? [], error: null }),
    };
  });
}

const VALID_UUID = "550e8400-e29b-41d4-a716-446655440000";

/** A DELETE with the microgrid's name typed, as its page and the GUI host send it. */
function makeDelete(id: string, typed = "Demo Microgrid"): NextRequest {
  return new NextRequest(`http://localhost/api/microgrids/${id}`, {
    method: "DELETE",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ confirmation: { acknowledged: [], typed } }),
  });
}

describe("DELETE /api/microgrids/[id]", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    canAccessReturn = true;
    pluginEnabled = true;
    getUserReturn = { user: { id: "user-1" } };
  });

  it("400 malformed UUID", async () => {
    const { DELETE } = await import("../[id]/route");
    const res = await DELETE(makeDelete("bad"), {
      params: Promise.resolve({ id: "bad" }),
    });
    expect(res.status).toBe(400);
    expect((await res.clone().json()).code).toBe("microgrid_invalid_id");
  });

  it("403 when caller cannot access microgrid", async () => {
    canAccessReturn = false;
    const { DELETE } = await import("../[id]/route");
    const res = await DELETE(makeDelete(VALID_UUID), {
      params: Promise.resolve({ id: VALID_UUID }),
    });
    expect(res.status).toBe(403);
    expect((await res.clone().json()).code).toBe("community_forbidden");
  });

  it("404 when microgrid not found", async () => {
    configureEntityLookup({ data: null, error: null });
    const { DELETE } = await import("../[id]/route");
    const res = await DELETE(makeDelete(VALID_UUID), {
      params: Promise.resolve({ id: VALID_UUID }),
    });
    expect(res.status).toBe(404);
    expect((await res.clone().json()).code).toBe("microgrid_not_found");
  });

  it("204 happy path + fn_entity_delete_microgrid dispatch", async () => {
    configureEntityLookup({
      data: {
        id: VALID_UUID,
        name: "Demo Microgrid",
        community_id: "comm-1",
      },
      error: null,
    });
    mockRpcImpl.mockResolvedValueOnce({ data: 1, error: null });
    const infoSpy = vi.spyOn(console, "info").mockImplementation(() => {});

    const { DELETE } = await import("../[id]/route");
    const res = await DELETE(makeDelete(VALID_UUID), {
      params: Promise.resolve({ id: VALID_UUID }),
    });
    expect(res.status).toBe(204);
    expect(mockRpcImpl).toHaveBeenCalledWith("fn_entity_delete_microgrid", {
      p_id: VALID_UUID,
    });
    infoSpy.mockRestore();
  });

  it("409 that says why when the database keeps the microgrid's billing", async () => {
    const microgrid = { id: VALID_UUID, name: "Demo Microgrid", community_id: "comm-1" };
    const cases = [
      {
        details: "closed",
        message: "billing_period_kept: a microgrid with closed billing periods cannot be deleted",
        expected:
          "This microgrid has closed billing periods, which are kept as the billing record, so it cannot be deleted.",
      },
      {
        details: "payment_activity",
        message: "billing_period_kept: a microgrid with recorded payments cannot be deleted",
        expected:
          "This microgrid has billing with recorded payments, which is kept with its payment records, so it cannot be deleted.",
      },
    ];
    const { DELETE } = await import("../[id]/route");
    for (const refusal of cases) {
      configureEntityLookup({ data: microgrid, error: null });
      mockRpcImpl.mockResolvedValueOnce({
        data: null,
        error: { code: "23514", message: refusal.message, details: refusal.details },
      });
      const res = await DELETE(makeDelete(VALID_UUID), {
        params: Promise.resolve({ id: VALID_UUID }),
      });
      expect(res.status).toBe(409);
      const body = await res.json();
      expect(body.error).toBe(refusal.expected);
      expect(body.code).toBe("microgrid_has_billing_history");
    }
  });

  it("answers the other refusals with a code, and deletes nothing it was not asked to (#317)", async () => {
    const { DELETE } = await import("../[id]/route");
    const call = async () => {
      const res = await DELETE(makeDelete(VALID_UUID), { params: Promise.resolve({ id: VALID_UUID }) });
      return [res.status, await res.json()];
    };

    configureEntityLookup({ data: { id: VALID_UUID, name: "  ", community_id: "comm-1" }, error: null });
    expect(await call()).toEqual([
      409,
      { error: "Unnamed entity cannot be typed-to-confirm.", code: "microgrid_unnamed" },
    ]);
    expect(mockRpcImpl).not.toHaveBeenCalled();

    configureEntityLookup({ data: { id: VALID_UUID, name: "Demo Microgrid", community_id: "comm-1" }, error: null });
    mockRpcImpl.mockResolvedValueOnce({ data: null, error: { code: "42501", message: "permission denied" } });
    expect(await call()).toEqual([
      403,
      { error: "You do not have permission to delete this microgrid.", code: "community_forbidden" },
    ]);

    mockRpcImpl.mockResolvedValueOnce({ data: null, error: { code: "XX000", message: "the disk is full" } });
    expect(await call()).toEqual([500, { error: "the disk is full", code: "microgrid_delete_failed" }]);

    mockRpcImpl.mockResolvedValueOnce({ data: null, error: { code: "40000", message: "last super admin" } });
    expect(await call()).toEqual([409, { error: "last super admin", code: "microgrid_delete_conflict" }]);

    mockRpcImpl.mockResolvedValueOnce({ data: 0, error: null });
    expect(await call()).toEqual([404, { error: "Microgrid not found.", code: "microgrid_not_found" }]);
  });

  it("409 when community management is disabled — records are preserved", async () => {
    configureEntityLookup({
      data: {
        id: VALID_UUID,
        name: "Demo Microgrid",
        community_id: "comm-1",
      },
      error: null,
    });
    pluginEnabled = false;
    const { DELETE } = await import("../[id]/route");
    const res = await DELETE(makeDelete(VALID_UUID), {
      params: Promise.resolve({ id: VALID_UUID }),
    });
    expect(res.status).toBe(409);
    expect(mockRpcImpl).not.toHaveBeenCalled();
  });
});

describe("GET /api/microgrids/[id]/delete-preview", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    canAccessReturn = true;
  });

  it("200 happy path — parent = { kind:'community', id:<community_id> }", async () => {
    configureEntityLookup({
      data: {
        id: VALID_UUID,
        name: "Demo Microgrid",
        community_id: "comm-1",
      },
      error: null,
    });

    const { GET } = await import("../[id]/delete-preview/route");
    const res = await GET(
      new NextRequest(
        `http://localhost/api/microgrids/${VALID_UUID}/delete-preview`
      ),
      { params: Promise.resolve({ id: VALID_UUID }) }
    );
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.descendant_counts.kind).toBe("microgrid");
    expect(json.parent).toEqual({ kind: "community", id: "comm-1" });
  });

  it("409 with the reason, and no counts, when the microgrid has a closed billing period", async () => {
    configureEntityLookup(
      { data: { id: VALID_UUID, name: "Demo Microgrid", community_id: "comm-1" }, error: null },
      {
        billing_periods: [
          { id: "period-1", status: "closed" },
          { id: "period-2", status: "closed" },
          { id: "period-3", status: "draft" },
        ],
      }
    );

    const { GET } = await import("../[id]/delete-preview/route");
    const res = await GET(
      new NextRequest(`http://localhost/api/microgrids/${VALID_UUID}/delete-preview`),
      { params: Promise.resolve({ id: VALID_UUID }) }
    );
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({
      error:
        "This microgrid has 2 closed billing periods. Closed billing and billing with recorded payments are kept, so this microgrid cannot be deleted.",
    });
  });

  it("409 when a draft period has recorded payments", async () => {
    configureEntityLookup(
      { data: { id: VALID_UUID, name: "Demo Microgrid", community_id: "comm-1" }, error: null },
      {
        billing_periods: [{ id: "period-3", status: "draft" }],
        // The paid bill of the draft period, and a payment event on it.
        billing_line_items: [{ billing_period_id: "period-3" }],
        payment_events: [{ billing_line_items: { billing_period_id: "period-3" } }],
      }
    );

    const { GET } = await import("../[id]/delete-preview/route");
    const res = await GET(
      new NextRequest(`http://localhost/api/microgrids/${VALID_UUID}/delete-preview`),
      { params: Promise.resolve({ id: VALID_UUID }) }
    );
    expect(res.status).toBe(409);
    expect((await res.json()).error).toBe(
      "This microgrid has 1 billing period with recorded payments. Closed billing and billing with recorded payments are kept, so this microgrid cannot be deleted."
    );
  });

  it("200 with the counts when its only billing is an unpaid draft", async () => {
    configureEntityLookup(
      { data: { id: VALID_UUID, name: "Demo Microgrid", community_id: "comm-1" }, error: null },
      { billing_periods: [{ id: "period-3", status: "draft" }] }
    );

    const { GET } = await import("../[id]/delete-preview/route");
    const res = await GET(
      new NextRequest(`http://localhost/api/microgrids/${VALID_UUID}/delete-preview`),
      { params: Promise.resolve({ id: VALID_UUID }) }
    );
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.descendant_counts.billing_periods_draft).toBe(1);
    expect(json.descendant_counts.billing_periods_with_payments).toBe(0);
  });
});

describe("DELETE /api/microgrids/[id] with the GUI host's typed confirmation", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    canAccessReturn = true;
    pluginEnabled = true;
    getUserReturn = { user: { id: "user-1" } };
    configureEntityLookup({ data: { id: VALID_UUID, name: "Demo Microgrid", community_id: "comm-1" }, error: null });
  });

  const withBody = (body: string) =>
    new NextRequest(`http://localhost/api/microgrids/${VALID_UUID}`, {
      method: "DELETE",
      headers: { "content-type": "application/json" },
      body,
    });
  const confirmed = (typed: string) => withBody(JSON.stringify({ confirmation: { acknowledged: [], typed } }));

  it("deletes when the name typed is the microgrid's, ignoring case and spacing", async () => {
    mockRpcImpl.mockResolvedValueOnce({ data: 1, error: null });
    const infoSpy = vi.spyOn(console, "info").mockImplementation(() => {});
    const { DELETE } = await import("../[id]/route");
    const res = await DELETE(confirmed("demo  microgrid"), { params: Promise.resolve({ id: VALID_UUID }) });
    expect(res.status).toBe(204);
    expect(mockRpcImpl).toHaveBeenCalledWith("fn_entity_delete_microgrid", { p_id: VALID_UUID });
    infoSpy.mockRestore();
  });

  it("answers 428 and deletes nothing when the name typed is another, or none was typed", async () => {
    const { DELETE } = await import("../[id]/route");
    for (const request of [confirmed("Demo"), withBody(JSON.stringify({ confirmation: { acknowledged: [] } }))]) {
      const res = await DELETE(request, { params: Promise.resolve({ id: VALID_UUID }) });
      expect(res.status).toBe(428);
      expect(await res.json()).toEqual({
        error: "Type the microgrid's name, Demo Microgrid, to delete it.",
        code: "microgrid_delete_name_mismatch",
        field: "confirmation",
      });
    }
    expect(mockRpcImpl).not.toHaveBeenCalled();
  });

  it("answers 428 and deletes nothing without a confirmation, whether the body is empty or {}", async () => {
    const { DELETE } = await import("../[id]/route");
    const bare = new NextRequest(`http://localhost/api/microgrids/${VALID_UUID}`, { method: "DELETE" });
    for (const request of [bare, withBody(""), withBody("{}")]) {
      const res = await DELETE(request, { params: Promise.resolve({ id: VALID_UUID }) });
      expect(res.status).toBe(428);
      expect(await res.json()).toEqual({
        error: "Type the microgrid's name, Demo Microgrid, to delete it.",
        code: "microgrid_delete_confirmation_required",
      });
    }
    expect(mockRpcImpl).not.toHaveBeenCalled();
  });

  it("answers 400 invalid_body for a body that is not a confirmation, and deletes nothing", async () => {
    const { DELETE } = await import("../[id]/route");
    const res = await DELETE(withBody(JSON.stringify({ confirmation: { typed: "Demo Microgrid" } })), {
      params: Promise.resolve({ id: VALID_UUID }),
    });
    expect(res.status).toBe(400);
    expect((await res.json()).code).toBe("invalid_body");
    expect(mockRpcImpl).not.toHaveBeenCalled();
  });
});
