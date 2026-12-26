/**
 * PUT /api/microgrids/[id]/openems-backend — unit tests (#101 / AC-TEST-2).
 *
 * All Supabase + auth helpers mocked. Covers:
 *   - 400 malformed body
 *   - 404 when currentUserCanAccessMicrogrid is false OR the microgrid doesn't exist
 *   - Mid-period lock branch (a): draft exists → 409 no write
 *   - Mid-period lock branch (b): closed exists without confirmed_name → 409
 *     with requires_typed_confirmation; retry with matching name → proceeds;
 *     mismatched confirmed_name on retry → rejected
 *   - Mid-period lock branch (c): no periods → save + discover executes
 *   - Discover outcomes: success / auth_failed / unreachable / zero_edges
 */

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { NextRequest } from "next/server";

// ── Factory/client mock ───────────────────────────────────────────────────

const getEdgesStatusMock = vi.fn();
const listOpenEmsEdgesMock = vi.fn();
// The MGM runtime gate is covered by src/app/api/__tests__/runtime-gate-wiring.test.ts.
vi.mock("@/lib/runtime/gate", () => ({ gateRoute: vi.fn(async () => null) }));

vi.mock("@/lib/openems/edge-discovery", () => ({
  listOpenEmsEdges: listOpenEmsEdgesMock,
}));
vi.mock("@/lib/openems", async () => {
  const actual = await vi.importActual<typeof import("@/lib/openems")>(
    "@/lib/openems"
  );
  return {
    ...actual,
    createOpenEmsClient: () => ({ getEdgesStatus: getEdgesStatusMock }),
  };
});

// ── Supabase mock ────────────────────────────────────────────────────────
//
// The route issues, in order:
//   1. .from('microgrids').select(...).eq('id', ...).maybeSingle() → mgRow
//   2. .from('billing_periods').select(...).eq(..).in(..) → periods array
//   3. .rpc('fn_ems_encrypt_secret', ...) → encryptedSecret (cloud_aws only)
//   4. .from('microgrids').update(payload).eq('id', ...) → { error: null }
//   5. .from('edges').select(...).eq('microgrid_id', ...) → existing edges
//   6. .from('microgrids').update(health fields).eq('id', ...) → { error: null }
//   7. supabase.auth.getUser() → { data: { user: { id } } }

const MG_ID = "550e8400-e29b-41d4-a716-446655440000";
const MG_NAME = "Kisakye";

let mgRow: { id: string; name: string } | null = { id: MG_ID, name: MG_NAME };
let periods: { id: string; status: "draft" | "closed" }[] = [];
let canAccessMicrogridReturn = true;

const mockFrom = vi.fn();
const mockRpc = vi.fn();
const mockGetUser = vi.fn().mockResolvedValue({ data: { user: { id: "user-1" } } });

function buildSupabase(updateErr: unknown = null) {
  return {
    from: mockFrom,
    rpc: mockRpc,
    auth: { getUser: mockGetUser },
    _updateErr: updateErr,
  } as unknown as ReturnType<typeof import("@/lib/supabase/server").createClient>;
}

vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    from: mockFrom,
    rpc: mockRpc,
    auth: { getUser: mockGetUser },
  }),
}));

vi.mock("@/lib/auth/access", () => ({
  currentUserCanAccessMicrogrid: async () => canAccessMicrogridReturn,
}));

// The EMS secret decrypt runs on the service-role client (migration 00049).
// `getEmsSecretForMicrogrid` performs its own RLS row read on the user client
// first, so the preserve-secret path now issues an EXTRA from('microgrids')
// before this RPC — see the handler ordering in that test.
const mockServiceRpc = vi.fn();
// The config save (step 6) also runs on the service client
// (saveEmsConfigForMicrogrid), so it shares the sequenced from() handlers:
// the update handler a test registers serves whichever client issues it.
vi.mock("@/lib/supabase/service", () => ({
  createServiceClient: () => ({ rpc: mockServiceRpc, from: mockFrom }),
}));

// Sequenced from() handlers — each test sets up the order of calls.
let fromCallIndex = 0;
const fromHandlers: Array<(table: string) => unknown> = [];

function registerFrom(handler: (table: string) => unknown) {
  fromHandlers.push(handler);
}

// ── Helpers ──────────────────────────────────────────────────────────────

function makePutRequest(body: unknown): NextRequest {
  return new NextRequest(`http://localhost/api/microgrids/${MG_ID}/openems-backend`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

function mgSelectHandler(
  row: {
    id: string;
    name: string;
    ems_type?: "cloud_aws" | "direct_url" | null;
    ems_backend_url?: string | null;
    ems_aws_secret_access_key_encrypted?: string | null;
    ems_basic_auth_password_encrypted?: string | null;
    ems_bearer_token_encrypted?: string | null;
    ems_keycloak_token_url?: string | null;
    ems_keycloak_client_id?: string | null;
    ems_keycloak_client_secret_encrypted?: string | null;
  } | null
) {
  return () => ({
    select: () => ({
      eq: () => ({
        maybeSingle: () => Promise.resolve({ data: row, error: null }),
      }),
    }),
  });
}

function billingPeriodsHandler(
  rows: { id: string; status: "draft" | "closed" }[]
) {
  return () => ({
    select: () => ({
      eq: () => ({
        in: () => Promise.resolve({ data: rows, error: null }),
      }),
    }),
  });
}

function mgUpdateHandler(error: unknown = null) {
  return () => ({
    update: () => ({
      eq: () => Promise.resolve({ error }),
    }),
  });
}

/**
 * Like mgUpdateHandler, but records the payload. #327 added columns whose
 * whole contract is what ends up in the UPDATE — "preserve" means the key is
 * ABSENT, not null — and the discarding handler above cannot see the
 * difference between omitted and nulled.
 */
function capturingUpdateHandler(
  sink: { payload?: Record<string, unknown> },
  error: unknown = null
) {
  return () => ({
    update: (payload: Record<string, unknown>) => {
      sink.payload = payload;
      return { eq: () => Promise.resolve({ error }) };
    },
  });
}

function edgesSelectHandler(rows: { openems_edge_id: string }[]) {
  return () => ({
    select: () => ({
      eq: () =>
        Promise.resolve({ data: rows, error: null }),
    }),
  });
}

// ── Tests ────────────────────────────────────────────────────────────────

// The fixtures' backend is http://localhost:8075, which the backend URL check
// (src/lib/openems/backend-url.ts) accepts only with the development opt-in.
beforeEach(() => {
  vi.stubEnv("MGM_OPENEMS_ALLOW_LOCALHOST", "1");
});
afterEach(() => {
  vi.unstubAllEnvs();
});

describe("PUT /api/microgrids/[id]/openems-backend", () => {
  afterEach(() => vi.unstubAllEnvs());
  beforeEach(() => {
    vi.stubEnv("OPENEMS_KEYCLOAK_TOKEN_URLS", "https://keycloak.example/realms/energy/protocol/openid-connect/token");
    vi.clearAllMocks();
    listOpenEmsEdgesMock.mockResolvedValue([]);
    buildSupabase();
    fromCallIndex = 0;
    fromHandlers.length = 0;
    canAccessMicrogridReturn = true;
    mgRow = { id: MG_ID, name: MG_NAME };
    periods = [];

    mockFrom.mockImplementation((table: string) => {
      const handler = fromHandlers[fromCallIndex++];
      if (!handler) throw new Error(`unexpected from(${table}) call #${fromCallIndex}`);
      return handler(table);
    });

    // The user client only ever issues fn_ems_encrypt_secret now.
    mockRpc.mockImplementation(() =>
      Promise.resolve({ data: "\\x01020304", error: null })
    );

    mockServiceRpc.mockImplementation(() =>
      Promise.resolve({ data: "DECRYPTED_FAKE_SECRET", error: null })
    );
  });

  it("returns 400 on malformed body", async () => {
    const { PUT } = await import("../route");
    const res = await PUT(makePutRequest({ type: "bogus" }), {
      params: Promise.resolve({ id: MG_ID }),
    });
    expect(res.status).toBe(400);
  });

  // ── backendUrl validation ───────────────────────────────────────────────
  //
  // Runs at the body-shape tier, before any DB read or write, so a rejected
  // URL is never persisted and never contacted. Per-rule coverage of the
  // validator itself lives in src/lib/openems/__tests__/backend-url.test.ts.
  describe("backendUrl validation", () => {
    async function put(backendUrl: string) {
      const { PUT } = await import("../route");
      return PUT(
        makePutRequest({
          type: "direct_url",
          backendUrl,
          known_edge_ids: [],
        }),
        { params: Promise.resolve({ id: MG_ID }) }
      );
    }

    it.each([
      ["http (non-localhost)", "http://openems.example.com"],
      ["loopback literal", "https://127.0.0.1:8443"],
      ["private 10/8", "https://10.0.0.5"],
      ["private 172.16/12", "https://172.20.1.1"],
      ["private 192.168/16", "https://192.168.1.10"],
      ["link-local 169.254/16", "https://169.254.169.254"],
      ["IPv6 loopback", "https://[::1]"],
      ["IPv6 unique-local", "https://[fd00::1]"],
      ["embedded credentials", "https://user:pass@openems.example.com"],
      ["non-absolute", "openems.example.com"],
      ["non-http scheme", "file:///etc/passwd"],
    ])("rejects %s with 400 and touches no DB call", async (_label, url) => {
      const res = await put(url);
      expect(res.status).toBe(400);
      const json = await res.json();
      expect(json.error).toContain("backendUrl");
      expect(mockFrom).not.toHaveBeenCalled();
    });

    it("accepts an https URL and proceeds past validation", async () => {
      registerFrom(mgSelectHandler({ id: MG_ID, name: MG_NAME }));
      registerFrom(billingPeriodsHandler([]));
      registerFrom(mgUpdateHandler());
      registerFrom(mgUpdateHandler()); // health fields

      const res = await put("https://openems.example.com/");
      // known_edge_ids is empty → zero_edges, but the save happened.
      expect(res.status).toBe(200);
      const json = await res.json();
      expect(json.status).toBe("zero_edges");
    });

    it("accepts http://localhost with MGM_OPENEMS_ALLOW_LOCALHOST=1 (development)", async () => {
      registerFrom(mgSelectHandler({ id: MG_ID, name: MG_NAME }));
      registerFrom(billingPeriodsHandler([]));
      registerFrom(mgUpdateHandler());
      registerFrom(mgUpdateHandler());

      const res = await put("http://localhost:8075");
      expect(res.status).toBe(200);
    });

    it.each([
      ["http://localhost:8075"],
      ["https://localhost:8443"],
      ["https://openems.localhost"],
    ])("refuses %s with 400 and touches no DB call without the opt-in", async (url) => {
      vi.stubEnv("MGM_OPENEMS_ALLOW_LOCALHOST", undefined);
      const res = await put(url);
      expect(res.status).toBe(400);
      const json = await res.json();
      expect(json.error).toContain("MGM_OPENEMS_ALLOW_LOCALHOST=1");
      expect(mockFrom).not.toHaveBeenCalled();
    });
  });

  it("returns 400 when cloud_aws config is missing secretAccessKey AND no existing ciphertext", async () => {
    // Route now reads the microgrid row first to check for an existing
    // ciphertext (#102 secret-preserve). When none exists, blank secret
    // still yields 400.
    registerFrom(mgSelectHandler({ id: MG_ID, name: MG_NAME }));
    registerFrom(billingPeriodsHandler([])); // not hit; left here for safety

    const { PUT } = await import("../route");
    const res = await PUT(
      makePutRequest({
        type: "cloud_aws",
        backendUrl: "https://lambda.example.com/",
        region: "us-east-1",
        accessKeyId: "AKIA",
        known_edge_ids: [],
      }),
      { params: Promise.resolve({ id: MG_ID }) }
    );
    expect(res.status).toBe(400);
  });

  it("returns 400 when known_edge_ids is not an array", async () => {
    const { PUT } = await import("../route");
    const res = await PUT(
      makePutRequest({
        type: "direct_url",
        backendUrl: "http://localhost:8075",
        known_edge_ids: "edge0,edge1", // string, not array
      }),
      { params: Promise.resolve({ id: MG_ID }) }
    );
    expect(res.status).toBe(400);
    const json = await res.json();
    expect(json.error).toContain("known_edge_ids must be an array");
  });

  it("returns 400 when known_edge_ids is missing entirely", async () => {
    const { PUT } = await import("../route");
    const res = await PUT(
      makePutRequest({
        type: "direct_url",
        backendUrl: "http://localhost:8075",
        // known_edge_ids intentionally omitted
      }),
      { params: Promise.resolve({ id: MG_ID }) }
    );
    expect(res.status).toBe(400);
    const json = await res.json();
    expect(json.error).toContain("known_edge_ids must be an array");
  });

  it("returns 404 when microgrid does not exist", async () => {
    registerFrom(mgSelectHandler(null));

    const { PUT } = await import("../route");
    const res = await PUT(
      makePutRequest({
        type: "direct_url",
        backendUrl: "http://localhost:8075",
        known_edge_ids: [],
      }),
      { params: Promise.resolve({ id: MG_ID }) }
    );
    expect(res.status).toBe(404);
  });

  it("returns 403 when currentUserCanAccessMicrogrid is false", async () => {
    // Since #321 this is the configuration gate as well: access to the
    // microgrid IS configuration access, so there is one check here rather
    // than two. The BEFORE UPDATE trigger on the ems_* columns is the
    // enforcement (migration 00053); this asserts the route refuses before
    // running the outbound connection test.
    registerFrom(mgSelectHandler({ id: MG_ID, name: MG_NAME }));
    canAccessMicrogridReturn = false;

    const { PUT } = await import("../route");
    const res = await PUT(
      makePutRequest({
        type: "direct_url",
        backendUrl: "http://localhost:8075",
        known_edge_ids: [],
      }),
      { params: Promise.resolve({ id: MG_ID }) }
    );
    expect(res.status).toBe(403);
    const json = await res.json();
    expect(json.error).toBe(
      "You do not have permission to configure this microgrid."
    );
  });

  it("Branch (a): draft exists → 409 with no write", async () => {
    registerFrom(mgSelectHandler({ id: MG_ID, name: MG_NAME }));
    registerFrom(
      billingPeriodsHandler([{ id: "bp-1", status: "draft" }])
    );

    const { PUT } = await import("../route");
    const res = await PUT(
      makePutRequest({
        type: "direct_url",
        backendUrl: "http://localhost:8075",
        known_edge_ids: [],
      }),
      { params: Promise.resolve({ id: MG_ID }) }
    );
    expect(res.status).toBe(409);
    const json = await res.json();
    expect(json.error).toContain("Close or delete the draft period first");
    expect(json.draft_count).toBe(1);
    expect(json.closed_count).toBe(0);
    // No update, no upsert — assert by checking mockFrom call count.
    expect(mockFrom).toHaveBeenCalledTimes(2);
  });

  it("Branch (b): closed only, no confirmed_name → 409 + requires_typed_confirmation", async () => {
    registerFrom(mgSelectHandler({ id: MG_ID, name: MG_NAME }));
    registerFrom(billingPeriodsHandler([{ id: "bp-1", status: "closed" }]));

    const { PUT } = await import("../route");
    const res = await PUT(
      makePutRequest({
        type: "direct_url",
        backendUrl: "http://localhost:8075",
        known_edge_ids: [],
      }),
      { params: Promise.resolve({ id: MG_ID }) }
    );
    expect(res.status).toBe(409);
    const json = await res.json();
    expect(json.requires_typed_confirmation).toEqual({ entity_name: MG_NAME });
    expect(json.closed_count).toBe(1);
  });

  it("Branch (b) retry with matching confirmed_name → proceeds to save + discover", async () => {
    registerFrom(mgSelectHandler({ id: MG_ID, name: MG_NAME }));
    registerFrom(billingPeriodsHandler([{ id: "bp-1", status: "closed" }]));
    registerFrom(mgUpdateHandler(null)); // persist config
    registerFrom(edgesSelectHandler([])); // no existing edges
    registerFrom(mgUpdateHandler(null)); // health update

    getEdgesStatusMock.mockResolvedValue([
      { edgeId: "edge0", online: true },
    ]);

    const { PUT } = await import("../route");
    const res = await PUT(
      makePutRequest({
        type: "direct_url",
        backendUrl: "http://localhost:8075",
        known_edge_ids: ["edge0"],
        confirmed_name: MG_NAME,
      }),
      { params: Promise.resolve({ id: MG_ID }) }
    );
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.status).toBe("success");
    expect(json.edges).toHaveLength(1);
  });

  it("Branch (b) retry with mismatched confirmed_name → 400 with mismatch error", async () => {
    registerFrom(mgSelectHandler({ id: MG_ID, name: MG_NAME }));
    registerFrom(billingPeriodsHandler([{ id: "bp-1", status: "closed" }]));

    const { PUT } = await import("../route");
    const res = await PUT(
      makePutRequest({
        type: "direct_url",
        backendUrl: "http://localhost:8075",
        known_edge_ids: [],
        confirmed_name: "WrongName",
      }),
      { params: Promise.resolve({ id: MG_ID }) }
    );
    expect(res.status).toBe(400);
    const json = await res.json();
    expect(json.error).toContain("does not match");
  });

  // metering.save-connection's ceremony sends the typed name as
  // confirmation.typed (the GUI host's Confirmation), not confirmed_name.
  it("Branch (b) from the GUI host: confirmation.typed confirms as confirmed_name does", async () => {
    registerFrom(mgSelectHandler({ id: MG_ID, name: MG_NAME }));
    registerFrom(billingPeriodsHandler([{ id: "bp-1", status: "closed" }]));
    registerFrom(mgUpdateHandler(null)); // persist config
    registerFrom(edgesSelectHandler([])); // no existing edges
    registerFrom(mgUpdateHandler(null)); // health update
    getEdgesStatusMock.mockResolvedValue([{ edgeId: "edge0", online: true }]);

    const { PUT } = await import("../route");
    const body = { type: "direct_url", backendUrl: "http://localhost:8075", known_edge_ids: ["edge0"] };
    const ok = await PUT(makePutRequest({ ...body, confirmation: { acknowledged: [], typed: MG_NAME } }), {
      params: Promise.resolve({ id: MG_ID }),
    });
    expect(ok.status).toBe(200);
    expect((await ok.json()).status).toBe("success");

    registerFrom(mgSelectHandler({ id: MG_ID, name: MG_NAME }));
    registerFrom(billingPeriodsHandler([{ id: "bp-1", status: "closed" }]));
    const wrong = await PUT(makePutRequest({ ...body, confirmation: { acknowledged: [], typed: "WrongName" } }), {
      params: Promise.resolve({ id: MG_ID }),
    });
    expect(wrong.status).toBe(400);
    expect((await wrong.json()).error).toContain("does not match");

    // A confirmation with no name typed asks for it, as no confirmation does.
    registerFrom(mgSelectHandler({ id: MG_ID, name: MG_NAME }));
    registerFrom(billingPeriodsHandler([{ id: "bp-1", status: "closed" }]));
    const untyped = await PUT(makePutRequest({ ...body, confirmation: { acknowledged: [] } }), {
      params: Promise.resolve({ id: MG_ID }),
    });
    expect(untyped.status).toBe(409);
    // Its code is the one save-connection prepares again on, so the host shows the typed step.
    expect(await untyped.json()).toMatchObject({
      code: "metering_connection_name_required",
      requires_typed_confirmation: { entity_name: MG_NAME },
    });
  });

  // A form drawn from the catalog may send confirmed_name, even blank,
  // beside the host's confirmation: the confirmation alone is read.
  it("Branch (b): a confirmation is read alone, whatever confirmed_name says beside it", async () => {
    registerFrom(mgSelectHandler({ id: MG_ID, name: MG_NAME }));
    registerFrom(billingPeriodsHandler([{ id: "bp-1", status: "closed" }]));
    registerFrom(mgUpdateHandler(null)); // persist config
    registerFrom(edgesSelectHandler([])); // no existing edges
    registerFrom(mgUpdateHandler(null)); // health update
    getEdgesStatusMock.mockResolvedValue([{ edgeId: "edge0", online: true }]);

    const { PUT } = await import("../route");
    const body = { type: "direct_url", backendUrl: "http://localhost:8075", known_edge_ids: ["edge0"] };
    const ok = await PUT(
      makePutRequest({ ...body, confirmed_name: "", confirmation: { acknowledged: [], typed: MG_NAME } }),
      { params: Promise.resolve({ id: MG_ID }) }
    );
    expect(ok.status).toBe(200);

    // And a confirmed_name that matches does not stand in for a confirmation that does not.
    registerFrom(mgSelectHandler({ id: MG_ID, name: MG_NAME }));
    registerFrom(billingPeriodsHandler([{ id: "bp-1", status: "closed" }]));
    const wrong = await PUT(
      makePutRequest({ ...body, confirmed_name: MG_NAME, confirmation: { acknowledged: [], typed: "WrongName" } }),
      { params: Promise.resolve({ id: MG_ID }) }
    );
    expect(wrong.status).toBe(400);
    expect((await wrong.json()).error).toContain("does not match");
  });

  it("refuses a field SaveConnectionBody does not take, before any read", async () => {
    const { PUT } = await import("../route");
    const res = await PUT(
      makePutRequest({ type: "direct_url", backendUrl: "http://localhost:8075", known_edge_ids: [], password: "x" }),
      { params: Promise.resolve({ id: MG_ID }) }
    );
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "Unknown field: password", code: "invalid_body" });
    expect(mockFrom).not.toHaveBeenCalled();
  });

  it("Branch (c): no periods → save + discover succeeds (direct_url)", async () => {
    registerFrom(mgSelectHandler({ id: MG_ID, name: MG_NAME }));
    registerFrom(billingPeriodsHandler([]));
    registerFrom(mgUpdateHandler(null));
    registerFrom(edgesSelectHandler([])); // no existing → alreadyLinked=false
    registerFrom(mgUpdateHandler(null));

    getEdgesStatusMock.mockResolvedValue([
      { edgeId: "edge0", online: true },
      { edgeId: "edge1", online: false },
    ]);

    const { PUT } = await import("../route");
    const res = await PUT(
      makePutRequest({
        type: "direct_url",
        backendUrl: "http://localhost:8075",
        known_edge_ids: ["edge0", "edge1"],
      }),
      { params: Promise.resolve({ id: MG_ID }) }
    );
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.status).toBe("success");
    expect(json.edges).toHaveLength(2);
    expect(json.edges[0]).toMatchObject({
      openems_edge_id: "edge0",
      alreadyLinked: false,
    });
  });

  it("auth_failed path (step 5 edge validation): returns 503 + reason='auth_failed', persist NOT called", async () => {
    registerFrom(mgSelectHandler({ id: MG_ID, name: MG_NAME }));
    registerFrom(billingPeriodsHandler([]));

    const { OpenEmsError } = await import("@/lib/openems");
    getEdgesStatusMock.mockRejectedValue(
      new OpenEmsError("auth failed", "OPENEMS_AUTH_FAILED", 401)
    );

    const { PUT } = await import("../route");
    const res = await PUT(
      makePutRequest({
        type: "cloud_aws",
        backendUrl: "https://lambda.example.com/",
        region: "us-east-1",
        accessKeyId: "AKIAEXAMPLEKEYID12345",
        secretAccessKey: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
        known_edge_ids: ["edge0"],
      }),
      { params: Promise.resolve({ id: MG_ID }) }
    );
    expect(res.status).toBe(503);
    const json = await res.json();
    expect(json.reason).toBe("auth_failed");
    expect(json.error).toContain("rotated access key");
    // No UPDATE should have been called — only mgSelect + billingPeriods (2 from() calls)
    expect(mockFrom).toHaveBeenCalledTimes(2);
  });

  it("unreachable path (step 5 edge validation): returns 503 + reason='unreachable', persist NOT called", async () => {
    registerFrom(mgSelectHandler({ id: MG_ID, name: MG_NAME }));
    registerFrom(billingPeriodsHandler([]));

    const { OpenEmsError } = await import("@/lib/openems");
    getEdgesStatusMock.mockRejectedValue(
      new OpenEmsError("network down", "OPENEMS_UNREACHABLE", 503)
    );

    const { PUT } = await import("../route");
    const res = await PUT(
      makePutRequest({
        type: "direct_url",
        backendUrl: "http://localhost:8075",
        known_edge_ids: ["edge0"],
      }),
      { params: Promise.resolve({ id: MG_ID }) }
    );
    expect(res.status).toBe(503);
    const json = await res.json();
    expect(json.reason).toBe("unreachable");
    expect(json.error).toContain("Could not reach");
    // No UPDATE should have been called — only mgSelect + billingPeriods (2 from() calls)
    expect(mockFrom).toHaveBeenCalledTimes(2);
  });

  it("step 5 OPENEMS_AUTH_FAILED → 503 with { error, reason: 'auth_failed' }; persist NOT called", async () => {
    registerFrom(mgSelectHandler({ id: MG_ID, name: MG_NAME }));
    registerFrom(billingPeriodsHandler([]));

    const { OpenEmsError } = await import("@/lib/openems");
    getEdgesStatusMock.mockRejectedValue(
      new OpenEmsError("auth failed", "OPENEMS_AUTH_FAILED", 401)
    );

    const { PUT } = await import("../route");
    const res = await PUT(
      makePutRequest({
        type: "direct_url",
        backendUrl: "http://localhost:8075",
        known_edge_ids: ["edge0"],
      }),
      { params: Promise.resolve({ id: MG_ID }) }
    );
    expect(res.status).toBe(503);
    const json = await res.json();
    expect(json).toMatchObject({ reason: "auth_failed" });
    expect(typeof json.error).toBe("string");
    // Persist (microgrids UPDATE) must NOT have been called.
    expect(mockFrom).toHaveBeenCalledTimes(2);
  });

  it("zero_edges path: empty known_edge_ids → skip RPC, return zero_edges without calling getEdgesStatus", async () => {
    registerFrom(mgSelectHandler({ id: MG_ID, name: MG_NAME }));
    registerFrom(billingPeriodsHandler([]));
    registerFrom(mgUpdateHandler(null)); // persist config
    registerFrom(mgUpdateHandler(null)); // health update

    // getEdgesStatus should NOT be called when known_edge_ids is empty
    getEdgesStatusMock.mockResolvedValue([]);

    const { PUT } = await import("../route");
    const res = await PUT(
      makePutRequest({
        type: "direct_url",
        backendUrl: "http://localhost:8075",
        known_edge_ids: [], // empty list → skip RPC
      }),
      { params: Promise.resolve({ id: MG_ID }) }
    );
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.status).toBe("zero_edges");
    expect(json.message).toContain("automatic discovery");
    // Verify getEdgesStatus was NOT called (empty list skips the round-trip)
    expect(getEdgesStatusMock).not.toHaveBeenCalled();
  });

  // AC-TEST-PRESERVE (#102): "Leave blank to keep the current secret"
  it("preserve-secret: blank secretAccessKey + existing ciphertext → no re-encrypt, existing secret used for Discover", async () => {
    registerFrom(
      mgSelectHandler({
        id: MG_ID,
        name: MG_NAME,
        ems_type: "cloud_aws",
        ems_backend_url: "https://lambda.example.com/",
        // sentinel non-null bytea hex representation
        ems_aws_secret_access_key_encrypted: "\\x01020304",
      })
    );
    registerFrom(billingPeriodsHandler([]));
    // getEmsSecretForMicrogrid's authorization read — the RLS row read that
    // must precede the service-role decrypt.
    registerFrom(mgSelectHandler({ id: MG_ID, name: MG_NAME }));
    registerFrom(mgUpdateHandler(null)); // persist config (WITHOUT re-encrypt)
    registerFrom(edgesSelectHandler([]));
    registerFrom(mgUpdateHandler(null)); // health

    getEdgesStatusMock.mockResolvedValue([
      { edgeId: "edge0", online: true },
    ]);

    const { PUT } = await import("../route");
    const res = await PUT(
      makePutRequest({
        type: "cloud_aws",
        backendUrl: "https://lambda.example.com/",
        region: "us-east-1",
        accessKeyId: "AKIAEXAMPLEKEYID12345",
        known_edge_ids: ["edge0"],
        // NO secretAccessKey — preserve branch
      }),
      { params: Promise.resolve({ id: MG_ID }) }
    );
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.status).toBe("success");

    // The decrypt happens on the SERVICE-ROLE client (00049), never on the
    // user client. The preserve branch skips re-encryption entirely.
    const userRpcCalls = mockRpc.mock.calls.map((c) => c[0]);
    expect(userRpcCalls).not.toContain("fn_get_ems_secret");
    expect(userRpcCalls).not.toContain("fn_ems_encrypt_secret");

    const serviceRpcCalls = mockServiceRpc.mock.calls.map((c) => c[0]);
    expect(serviceRpcCalls).toContain("fn_get_ems_secret");
  });

  it("preserve-secret: blank secretAccessKey + NO existing ciphertext → 400", async () => {
    registerFrom(
      mgSelectHandler({
        id: MG_ID,
        name: MG_NAME,
        ems_type: null,
        ems_aws_secret_access_key_encrypted: null,
      })
    );

    const { PUT } = await import("../route");
    const res = await PUT(
      makePutRequest({
        type: "cloud_aws",
        backendUrl: "https://lambda.example.com/",
        region: "us-east-1",
        accessKeyId: "AKIAEXAMPLEKEYID12345",
        known_edge_ids: [],
        // NO secretAccessKey
      }),
      { params: Promise.resolve({ id: MG_ID }) }
    );
    expect(res.status).toBe(400);
    const json = await res.json();
    expect(json.error).toContain("secretAccessKey");
  });

  // AC-TEST-EDGE-IDS (#112): edge-ID validation tests
  it("edge-ID validation: one invalid ID → 400 with invalid_edges, row NOT updated", async () => {
    registerFrom(mgSelectHandler({ id: MG_ID, name: MG_NAME }));
    registerFrom(billingPeriodsHandler([]));

    // Backend returns edge0 but NOT edgeX
    getEdgesStatusMock.mockResolvedValue([{ edgeId: "edge0", online: true }]);

    const { PUT } = await import("../route");
    const res = await PUT(
      makePutRequest({
        type: "direct_url",
        backendUrl: "http://localhost:8075",
        known_edge_ids: ["edge0", "edgeX"],
      }),
      { params: Promise.resolve({ id: MG_ID }) }
    );
    expect(res.status).toBe(400);
    const json = await res.json();
    expect(json.error).toContain("not found on the backend");
    expect(json.invalid_edges).toEqual(["edgeX"]);
    // No UPDATE should have been called — only mgSelect + billingPeriods
    expect(mockFrom).toHaveBeenCalledTimes(2);
  });

  it("edge-ID validation: valid mix of online+offline → save succeeds", async () => {
    registerFrom(mgSelectHandler({ id: MG_ID, name: MG_NAME }));
    registerFrom(billingPeriodsHandler([]));
    registerFrom(mgUpdateHandler(null)); // persist
    registerFrom(edgesSelectHandler([]));
    registerFrom(mgUpdateHandler(null)); // health

    // Both edge0 (online) and edge1 (offline) present in response
    getEdgesStatusMock.mockResolvedValue([
      { edgeId: "edge0", online: true },
      { edgeId: "edge1", online: false },
    ]);

    const { PUT } = await import("../route");
    const res = await PUT(
      makePutRequest({
        type: "direct_url",
        backendUrl: "http://localhost:8075",
        known_edge_ids: ["edge0", "edge1"],
      }),
      { params: Promise.resolve({ id: MG_ID }) }
    );
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.status).toBe("success");
    // Message mentions offline count
    expect(json.message).toContain("offline");
    expect(json.edges).toHaveLength(2);
  });

  it("edge-ID validation: all IDs invalid → 400, ems_type stays unchanged", async () => {
    registerFrom(mgSelectHandler({ id: MG_ID, name: MG_NAME }));
    registerFrom(billingPeriodsHandler([]));

    // Backend returns empty — all IDs unknown
    getEdgesStatusMock.mockResolvedValue([]);

    const { PUT } = await import("../route");
    const res = await PUT(
      makePutRequest({
        type: "direct_url",
        backendUrl: "http://localhost:8075",
        known_edge_ids: ["edgeA", "edgeB"],
      }),
      { params: Promise.resolve({ id: MG_ID }) }
    );
    expect(res.status).toBe(400);
    const json = await res.json();
    expect(json.invalid_edges).toEqual(["edgeA", "edgeB"]);
    // No DB write — only 2 from() calls (select + billingPeriods)
    expect(mockFrom).toHaveBeenCalledTimes(2);
  });

  it("known_edge_ids_count appears in the success log payload (validates log hygiene)", async () => {
    registerFrom(mgSelectHandler({ id: MG_ID, name: MG_NAME }));
    registerFrom(billingPeriodsHandler([]));
    registerFrom(mgUpdateHandler(null));
    registerFrom(edgesSelectHandler([]));
    registerFrom(mgUpdateHandler(null));

    getEdgesStatusMock.mockResolvedValue([
      { edgeId: "edge0", online: true },
    ]);

    const infoSpy = vi.spyOn(console, "info").mockImplementation(() => {});

    const { PUT } = await import("../route");
    await PUT(
      makePutRequest({
        type: "direct_url",
        backendUrl: "http://localhost:8075",
        known_edge_ids: ["edge0"],
      }),
      { params: Promise.resolve({ id: MG_ID }) }
    );

    const logCalls = infoSpy.mock.calls.map((c) => JSON.parse(c[0] as string));
    const saveLog = logCalls.find(
      (l) => l.event === "openems.save_and_test"
    );
    expect(saveLog).toBeDefined();
    expect(saveLog.known_edge_ids_count).toBe(1);
    infoSpy.mockRestore();
  });

  // ── #327: HTTP Basic credentials on direct_url ────────────────────────────
  //
  // The DB tests prove the columns are guarded and encrypted; the factory tests
  // prove the client sends the header. NOTHING covered the layer between them
  // — the save route, which is what the operator's form actually posts to.
  // These fill that in.
  describe("#327 direct_url Basic credentials", () => {
    it("rejects a username with no password (400) before any write", async () => {
      registerFrom(mgSelectHandler({ id: MG_ID, name: MG_NAME }));

      const { PUT } = await import("../route");
      const res = await PUT(
        makePutRequest({
          type: "direct_url",
          backendUrl: "https://ems.example/rest",
          known_edge_ids: [],
          basicAuthUsername: "openems",
        }),
        { params: Promise.resolve({ id: MG_ID }) }
      );

      expect(res.status).toBe(400);
      expect((await res.json()).error).toMatch(/username was provided with no password/i);
      // Only the row read happened — no billing-period check, no UPDATE.
      expect(fromCallIndex).toBe(1);
    });

    it("rejects a password with no username (400)", async () => {
      registerFrom(mgSelectHandler({ id: MG_ID, name: MG_NAME }));

      const { PUT } = await import("../route");
      const res = await PUT(
        makePutRequest({
          type: "direct_url",
          backendUrl: "https://ems.example/rest",
          known_edge_ids: [],
          basicAuthPassword: "s3cret",
        }),
        { params: Promise.resolve({ id: MG_ID }) }
      );

      expect(res.status).toBe(400);
      expect((await res.json()).error).toMatch(/password was provided with no username/i);
    });

    it("persists the username and the ENCRYPTED password when both are given", async () => {
      const sink: { payload?: Record<string, unknown> } = {};
      registerFrom(mgSelectHandler({ id: MG_ID, name: MG_NAME }));
      registerFrom(billingPeriodsHandler([]));
      registerFrom(capturingUpdateHandler(sink)); // persist config
      registerFrom(mgUpdateHandler(null)); // health update
      getEdgesStatusMock.mockResolvedValue([]);

      const { PUT } = await import("../route");
      const res = await PUT(
        makePutRequest({
          type: "direct_url",
          backendUrl: "https://ems.example/rest",
          known_edge_ids: [],
          basicAuthUsername: "openems",
          basicAuthPassword: "s3cret",
        }),
        { params: Promise.resolve({ id: MG_ID }) }
      );

      expect(res.status).toBe(200);
      expect(sink.payload?.ems_basic_auth_username).toBe("openems");
      // Ciphertext from fn_ems_encrypt_secret, never the plaintext.
      expect(sink.payload?.ems_basic_auth_password_encrypted).toBe("\\x01020304");
      expect(JSON.stringify(sink.payload)).not.toContain("s3cret");
      expect(mockRpc).toHaveBeenCalledWith("fn_ems_encrypt_secret", {
        p_plaintext: "s3cret",
      });
    });

    it("OMITS the password column when blank and a ciphertext is on record (preserve)", async () => {
      const sink: { payload?: Record<string, unknown> } = {};
      registerFrom(
        mgSelectHandler({
          id: MG_ID,
          name: MG_NAME,
          ems_type: "direct_url",
          ems_backend_url: "https://ems.example/rest",
          ems_basic_auth_password_encrypted: "\\xDEADBEEF",
        })
      );
      registerFrom(billingPeriodsHandler([]));
      // getEmsBasicAuthPasswordForMicrogrid re-reads the row on the user client
      // before decrypting on the service client — that read is the
      // authorization step, and it happens AFTER the mid-period gate, when the
      // candidate config is assembled.
      registerFrom(mgSelectHandler({ id: MG_ID, name: MG_NAME }));
      registerFrom(capturingUpdateHandler(sink)); // persist config
      registerFrom(mgUpdateHandler(null)); // health update
      getEdgesStatusMock.mockResolvedValue([]);

      const { PUT } = await import("../route");
      const res = await PUT(
        makePutRequest({
          type: "direct_url",
          backendUrl: "https://ems.example/rest",
          known_edge_ids: [],
          basicAuthUsername: "openems",
        }),
        { params: Promise.resolve({ id: MG_ID }) }
      );

      expect(res.status).toBe(200);
      // ABSENT, not null. Setting it to null would wipe the stored credential —
      // the distinction the discarding update handler could not express.
      expect(sink.payload).not.toHaveProperty("ems_basic_auth_password_encrypted");
      expect(sink.payload?.ems_basic_auth_username).toBe("openems");
    });

    it("nulls both credential columns when the connection type is cloud_aws", async () => {
      const sink: { payload?: Record<string, unknown> } = {};
      registerFrom(mgSelectHandler({ id: MG_ID, name: MG_NAME }));
      registerFrom(billingPeriodsHandler([]));
      registerFrom(capturingUpdateHandler(sink)); // persist config
      registerFrom(mgUpdateHandler(null)); // health update
      getEdgesStatusMock.mockResolvedValue([]);

      const { PUT } = await import("../route");
      const res = await PUT(
        makePutRequest({
          type: "cloud_aws",
          backendUrl: "https://abc.lambda-url.us-east-1.on.aws/",
          known_edge_ids: [],
          region: "us-east-1",
          accessKeyId: "AKIA",
          secretAccessKey: "shhh",
        }),
        { params: Promise.resolve({ id: MG_ID }) }
      );

      expect(res.status).toBe(200);
      // A credential left behind a form that no longer shows it is how an
      // operator ends up unable to explain what their microgrid sends.
      expect(sink.payload?.ems_basic_auth_username).toBeNull();
      expect(sink.payload?.ems_basic_auth_password_encrypted).toBeNull();
    });
  });

  // ── Issue #4: Keycloak bearer token on direct_url ─────────────────────────
  describe("direct_url bearer token", () => {
    it("rejects a bearer token mixed with Basic credentials (400)", async () => {
      registerFrom(mgSelectHandler({ id: MG_ID, name: MG_NAME }));

      const { PUT } = await import("../route");
      const res = await PUT(
        makePutRequest({
          type: "direct_url",
          backendUrl: "https://ems.example/rest",
          known_edge_ids: [],
          basicAuthUsername: "openems",
          basicAuthPassword: "s3cret",
          bearerToken: "keycloak-abc",
        }),
        { params: Promise.resolve({ id: MG_ID }) }
      );

      expect(res.status).toBe(400);
      expect((await res.json()).error).toMatch(/not more than one/i);
    });

    it("persists the ENCRYPTED token and clears Basic columns", async () => {
      const sink: { payload?: Record<string, unknown> } = {};
      registerFrom(mgSelectHandler({ id: MG_ID, name: MG_NAME }));
      registerFrom(billingPeriodsHandler([]));
      registerFrom(capturingUpdateHandler(sink)); // persist config
      registerFrom(mgUpdateHandler(null)); // health update
      getEdgesStatusMock.mockResolvedValue([]);

      const { PUT } = await import("../route");
      const res = await PUT(
        makePutRequest({
          type: "direct_url",
          backendUrl: "https://ems.example/rest",
          known_edge_ids: [],
          bearerToken: "keycloak-abc",
        }),
        { params: Promise.resolve({ id: MG_ID }) }
      );

      expect(res.status).toBe(200);
      // Ciphertext from fn_ems_encrypt_secret, never the plaintext.
      expect(sink.payload?.ems_bearer_token_encrypted).toBe("\\x01020304");
      expect(JSON.stringify(sink.payload)).not.toContain("keycloak-abc");
      expect(mockRpc).toHaveBeenCalledWith("fn_ems_encrypt_secret", {
        p_plaintext: "keycloak-abc",
      });
      // Naming a new identity clears the old one.
      expect(sink.payload?.ems_basic_auth_username).toBeNull();
      expect(sink.payload?.ems_basic_auth_password_encrypted).toBeNull();
    });

    it("OMITS the token column when blank and a ciphertext is on record (preserve)", async () => {
      const sink: { payload?: Record<string, unknown> } = {};
      registerFrom(
        mgSelectHandler({
          id: MG_ID,
          name: MG_NAME,
          ems_type: "direct_url",
          ems_backend_url: "https://ems.example/rest",
          ems_bearer_token_encrypted: "\\xDEADBEEF",
        })
      );
      registerFrom(billingPeriodsHandler([]));
      // getEmsBearerTokenForMicrogrid re-reads the row on the user client
      // before decrypting — that read is the authorization step.
      registerFrom(mgSelectHandler({ id: MG_ID, name: MG_NAME }));
      registerFrom(capturingUpdateHandler(sink)); // persist config
      registerFrom(mgUpdateHandler(null)); // health update
      getEdgesStatusMock.mockResolvedValue([]);

      const { PUT } = await import("../route");
      const res = await PUT(
        makePutRequest({
          type: "direct_url",
          backendUrl: "https://ems.example/rest",
          known_edge_ids: [],
        }),
        { params: Promise.resolve({ id: MG_ID }) }
      );

      expect(res.status).toBe(200);
      // ABSENT, not null — setting it to null would wipe the stored token.
      expect(sink.payload).not.toHaveProperty("ems_bearer_token_encrypted");
    });

    it("clears a stored token when switching to Basic explicitly", async () => {
      const sink: { payload?: Record<string, unknown> } = {};
      registerFrom(
        mgSelectHandler({
          id: MG_ID,
          name: MG_NAME,
          ems_type: "direct_url",
          ems_bearer_token_encrypted: "\\xDEADBEEF",
        })
      );
      registerFrom(billingPeriodsHandler([]));
      registerFrom(capturingUpdateHandler(sink)); // persist config
      registerFrom(mgUpdateHandler(null)); // health update
      getEdgesStatusMock.mockResolvedValue([]);

      const { PUT } = await import("../route");
      const res = await PUT(
        makePutRequest({
          type: "direct_url",
          backendUrl: "https://ems.example/rest",
          known_edge_ids: [],
          basicAuthUsername: "openems",
          basicAuthPassword: "s3cret",
        }),
        { params: Promise.resolve({ id: MG_ID }) }
      );

      expect(res.status).toBe(200);
      // Typing the new identity clears the old one — never silent.
      expect(sink.payload?.ems_bearer_token_encrypted).toBeNull();
      expect(sink.payload?.ems_basic_auth_username).toBe("openems");
    });
  });

  // ── Issue #4 follow-up: Keycloak client-credentials on direct_url ────────
  describe("direct_url Keycloak client", () => {
    const KEYCLOAK_BODY = {
      type: "direct_url",
      backendUrl: "https://ems.example/rest",
      known_edge_ids: [],
      keycloakTokenUrl:
        "https://keycloak.example/realms/energy/protocol/openid-connect/token",
      keycloakClientId: "mgm-client",
      keycloakClientSecret: "shhh",
    };

    it("rejects a half-named triple (URL without client id)", async () => {
      registerFrom(mgSelectHandler({ id: MG_ID, name: MG_NAME }));

      const { PUT } = await import("../route");
      const res = await PUT(
        makePutRequest({
          ...KEYCLOAK_BODY,
          keycloakClientId: undefined,
          keycloakClientSecret: undefined,
        }),
        { params: Promise.resolve({ id: MG_ID }) }
      );

      expect(res.status).toBe(400);
      expect((await res.json()).error).toMatch(/both the token URL and the client id/i);
    });

    it("rejects a plaintext http token endpoint (422, nothing persisted)", async () => {
      registerFrom(mgSelectHandler({ id: MG_ID, name: MG_NAME }));
      registerFrom(billingPeriodsHandler([]));

      const { PUT } = await import("../route");
      const res = await PUT(
        makePutRequest({
          ...KEYCLOAK_BODY,
          keycloakTokenUrl: "http://kc.example/token",
        }),
        { params: Promise.resolve({ id: MG_ID }) }
      );

      expect(res.status).toBe(422);
      expect((await res.json()).error).toMatch(/invalid keycloak token endpoint/i);
      // Write-time rejection precedes the periods read, the IdP call, and
      // the persist — from() was consumed only by the row read.
      expect(fromCallIndex).toBe(1);
    });

    it("rejects Keycloak mixed with a bearer token (400)", async () => {
      registerFrom(mgSelectHandler({ id: MG_ID, name: MG_NAME }));

      const { PUT } = await import("../route");
      const res = await PUT(
        makePutRequest({ ...KEYCLOAK_BODY, bearerToken: "keycloak-abc" }),
        { params: Promise.resolve({ id: MG_ID }) }
      );

      expect(res.status).toBe(400);
      expect((await res.json()).error).toMatch(/not more than one/i);
    });

    it("rejects Keycloak mixed with Basic (400)", async () => {
      registerFrom(mgSelectHandler({ id: MG_ID, name: MG_NAME }));

      const { PUT } = await import("../route");
      const res = await PUT(
        makePutRequest({
          ...KEYCLOAK_BODY,
          basicAuthUsername: "openems",
          basicAuthPassword: "s3cret",
        }),
        { params: Promise.resolve({ id: MG_ID }) }
      );

      expect(res.status).toBe(400);
      expect((await res.json()).error).toMatch(/not more than one/i);
    });

    it("rejects a named triple with no secret and nothing stored (400)", async () => {
      registerFrom(mgSelectHandler({ id: MG_ID, name: MG_NAME }));

      const { PUT } = await import("../route");
      const res = await PUT(
        makePutRequest({
          ...KEYCLOAK_BODY,
          keycloakClientSecret: undefined,
        }),
        { params: Promise.resolve({ id: MG_ID }) }
      );

      expect(res.status).toBe(400);
      expect((await res.json()).error).toMatch(/requires the token URL, client id, and client secret/i);
    });

    it("persists identifiers + ENCRYPTED secret and clears other identities", async () => {
      const sink: { payload?: Record<string, unknown> } = {};
      registerFrom(mgSelectHandler({ id: MG_ID, name: MG_NAME }));
      registerFrom(billingPeriodsHandler([]));
      registerFrom(capturingUpdateHandler(sink)); // persist config
      registerFrom(mgUpdateHandler(null)); // health update
      getEdgesStatusMock.mockResolvedValue([]);

      // Stub the Keycloak token endpoint: the save path obtains an access
      // token BEFORE persisting, so an IdP rejection fails the save.
      const fetchMock = vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => ({ access_token: "fresh-access", expires_in: 300 }),
      });
      vi.stubGlobal("fetch", fetchMock);

      const { PUT } = await import("../route");
      const res = await PUT(makePutRequest(KEYCLOAK_BODY), {
        params: Promise.resolve({ id: MG_ID }),
      });

      expect(res.status).toBe(200);
      expect(sink.payload?.ems_keycloak_token_url).toBe(
        "https://keycloak.example/realms/energy/protocol/openid-connect/token"
      );
      expect(sink.payload?.ems_keycloak_client_id).toBe("mgm-client");
      // Ciphertext from fn_ems_encrypt_secret, never the plaintext.
      expect(sink.payload?.ems_keycloak_client_secret_encrypted).toBe("\\x01020304");
      expect(JSON.stringify(sink.payload)).not.toContain("shhh");
      // Naming Keycloak clears the other identities.
      expect(sink.payload?.ems_basic_auth_username).toBeNull();
      expect(sink.payload?.ems_bearer_token_encrypted).toBeNull();
      vi.unstubAllGlobals();
    });

    it("fails the save when the IdP rejects the client (nothing persisted)", async () => {
      registerFrom(mgSelectHandler({ id: MG_ID, name: MG_NAME }));
      registerFrom(billingPeriodsHandler([]));

      const fetchMock = vi.fn().mockResolvedValue({
        ok: false,
        status: 401,
        json: async () => ({}),
      });
      vi.stubGlobal("fetch", fetchMock);

      const { PUT } = await import("../route");
      const res = await PUT(
        makePutRequest({
          ...KEYCLOAK_BODY,
          // Distinct credentials: the token cache is per-process, and the
          // earlier test already cached this triple's credentials.
          keycloakClientSecret: "wrong-secret",
        }),
        { params: Promise.resolve({ id: MG_ID }) }
      );

      expect(res.status).toBe(401);
      expect((await res.json()).error).toMatch(/rejected the client credentials/i);
      // No persist occurred — from() was consumed only by row read + periods.
      expect(fromCallIndex).toBe(2);
      vi.unstubAllGlobals();
    });
  });

  // ── A saved credential stays with its address ─────────────────────────
  //
  // A blank credential field keeps the stored credential only while the
  // address it is sent to is unchanged. Each refusal must come from the row
  // read alone: nothing decrypted, nothing contacted, nothing written.
  describe("a saved credential stays with its address", () => {
    const STORED_URL = "https://ems.example/rest";
    const NEW_URL = "https://ems-new.example/rest";
    const TOKEN_URL =
      "https://keycloak.example/realms/energy/protocol/openid-connect/token";

    async function expectAskedAgain(body: Record<string, unknown>, label: RegExp) {
      const { PUT } = await import("../route");
      const res = await PUT(makePutRequest(body), {
        params: Promise.resolve({ id: MG_ID }),
      });
      expect(res.status).toBe(400);
      expect((await res.json()).error).toMatch(label);
      expect(fromCallIndex).toBe(1); // the row read, nothing after it
      expect(mockServiceRpc).not.toHaveBeenCalled();
      expect(getEdgesStatusMock).not.toHaveBeenCalled();
    }

    it("asks for the secret access key again when the backend URL changes", async () => {
      registerFrom(
        mgSelectHandler({
          id: MG_ID,
          name: MG_NAME,
          ems_type: "cloud_aws",
          ems_backend_url: "https://lambda.example.com/",
          ems_aws_secret_access_key_encrypted: "\\x01020304",
        })
      );
      await expectAskedAgain(
        {
          type: "cloud_aws",
          backendUrl: "https://lambda-new.example.com/",
          region: "us-east-1",
          accessKeyId: "AKIAEXAMPLEKEYID12345",
          known_edge_ids: ["edge0"],
        },
        /Enter the secret access key again/
      );
    });

    it("asks for the password again when the backend URL changes", async () => {
      registerFrom(
        mgSelectHandler({
          id: MG_ID,
          name: MG_NAME,
          ems_type: "direct_url",
          ems_backend_url: STORED_URL,
          ems_basic_auth_password_encrypted: "\\xDEADBEEF",
        })
      );
      await expectAskedAgain(
        {
          type: "direct_url",
          backendUrl: NEW_URL,
          known_edge_ids: [],
          basicAuthUsername: "openems",
        },
        /Enter the password again/
      );
    });

    it("asks for the bearer token again when the backend URL changes", async () => {
      registerFrom(
        mgSelectHandler({
          id: MG_ID,
          name: MG_NAME,
          ems_type: "direct_url",
          ems_backend_url: STORED_URL,
          ems_bearer_token_encrypted: "\\xDEADBEEF",
        })
      );
      await expectAskedAgain(
        { type: "direct_url", backendUrl: NEW_URL, known_edge_ids: [] },
        /Enter the bearer token again/
      );
    });

    it.each([
      ["the backend URL", NEW_URL, TOKEN_URL],
      [
        "the token URL",
        STORED_URL,
        "https://keycloak.example/realms/other/protocol/openid-connect/token",
      ],
    ])(
      "asks for the Keycloak client secret again when %s changes",
      async (_label, backendUrl, keycloakTokenUrl) => {
        registerFrom(
          mgSelectHandler({
            id: MG_ID,
            name: MG_NAME,
            ems_type: "direct_url",
            ems_backend_url: STORED_URL,
            ems_keycloak_token_url: TOKEN_URL,
            ems_keycloak_client_id: "mgm-client",
            ems_keycloak_client_secret_encrypted: "\\xDEADBEEF",
          })
        );
        await expectAskedAgain(
          {
            type: "direct_url",
            backendUrl,
            known_edge_ids: [],
            keycloakTokenUrl,
            keycloakClientId: "mgm-client",
          },
          /Enter the client secret again/
        );
      }
    );

    it("saves a new URL with the password typed again, encrypting what was typed", async () => {
      const sink: { payload?: Record<string, unknown> } = {};
      registerFrom(
        mgSelectHandler({
          id: MG_ID,
          name: MG_NAME,
          ems_type: "direct_url",
          ems_backend_url: STORED_URL,
          ems_basic_auth_password_encrypted: "\\xDEADBEEF",
        })
      );
      registerFrom(billingPeriodsHandler([]));
      registerFrom(capturingUpdateHandler(sink)); // persist config
      registerFrom(mgUpdateHandler(null)); // health update
      getEdgesStatusMock.mockResolvedValue([]);

      const { PUT } = await import("../route");
      const res = await PUT(
        makePutRequest({
          type: "direct_url",
          backendUrl: NEW_URL,
          known_edge_ids: [],
          basicAuthUsername: "openems",
          basicAuthPassword: "typed-again",
        }),
        { params: Promise.resolve({ id: MG_ID }) }
      );

      expect(res.status).toBe(200);
      expect(mockServiceRpc).not.toHaveBeenCalled(); // nothing stored was decrypted
      expect(mockRpc).toHaveBeenCalledWith("fn_ems_encrypt_secret", {
        p_plaintext: "typed-again",
      });
      expect(sink.payload?.ems_backend_url).toBe(NEW_URL);
      expect(sink.payload?.ems_basic_auth_password_encrypted).toBe("\\x01020304");
    });

    it("clears credentials left from earlier modes when the backend URL changes", async () => {
      // A Basic-auth row that still holds a bearer token, an AWS secret and a
      // Keycloak secret from earlier configurations. The guard trigger
      // refuses an address change that leaves any of them in place.
      const sink: { payload?: Record<string, unknown> } = {};
      registerFrom(
        mgSelectHandler({
          id: MG_ID,
          name: MG_NAME,
          ems_type: "direct_url",
          ems_backend_url: STORED_URL,
          ems_basic_auth_password_encrypted: "\\xDEADBEEF",
          ems_bearer_token_encrypted: "\\xBEEF0001",
          ems_aws_secret_access_key_encrypted: "\\xBEEF0002",
          ems_keycloak_client_secret_encrypted: "\\xBEEF0003",
        })
      );
      registerFrom(billingPeriodsHandler([]));
      registerFrom(capturingUpdateHandler(sink)); // persist config
      registerFrom(mgUpdateHandler(null)); // health update
      getEdgesStatusMock.mockResolvedValue([]);

      const { PUT } = await import("../route");
      const res = await PUT(
        makePutRequest({
          type: "direct_url",
          backendUrl: NEW_URL,
          known_edge_ids: [],
          basicAuthUsername: "openems",
          basicAuthPassword: "typed-again",
        }),
        { params: Promise.resolve({ id: MG_ID }) }
      );

      expect(res.status).toBe(200);
      expect(sink.payload).toMatchObject({
        ems_backend_url: NEW_URL,
        ems_basic_auth_password_encrypted: "\\x01020304",
        ems_bearer_token_encrypted: null,
        ems_aws_secret_access_key_encrypted: null,
        ems_keycloak_client_secret_encrypted: null,
      });
    });
  });
});

// Silence `periods` unused-warning when linter is strict about top-level lets.
void periods;
void mgRow;
void buildSupabase;
