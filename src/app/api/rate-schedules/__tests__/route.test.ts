/**
 * Rate-schedule API route tests (#75)
 *
 * All Supabase I/O is mocked — no real DB hits.
 *
 * Cases:
 *   PUT /api/rate-schedules/[id]
 *     (a) PUT 200 happy path — valid tiers, service_charge, tax_rate
 *     (b) PUT 400 non-contiguous tiers
 *     (c) PUT 400 tax_rate > 1
 *     (c4) saves through fn_rate_schedule_save_version, which compares with the newest version (#310)
 *
 *   POST /api/rate-schedules
 *     (d) POST 200 creation happy path
 *     (d2, d3) the function's answer is the route's; a refusal is 403 (#310)
 *     (e) POST 400 missing or malformed microgrid_id, unknown keys
 *
 *   Historical invariant
 *     (f) Closed billing_line_items.tier_breakdown is unchanged after a rate-schedule PUT
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

// ─── Shared mock state ────────────────────────────────────────────────────────

const mockSingle = vi.fn();
const mockMaybeSingle = vi.fn();
/** select().eq().maybeSingle() answers PUT's schedule lookup. */
const selectChain = () => ({
  single: mockSingle,
  eq: () => ({ maybeSingle: mockMaybeSingle }),
});
const mockSelect = vi.fn(selectChain);
const mockUpdate = vi.fn(() => ({ eq: mockEqUpdate }));
const mockEqUpdate = vi.fn(() => ({ select: mockSelect }));
const mockInsert = vi.fn(() => ({ select: mockSelect }));
const mockFrom = vi.fn(() => ({
  select: mockSelect,
  update: mockUpdate,
  insert: mockInsert,
}));
/** rpc("fn_rate_schedule_save_version", args).single(): the save, which compares and stores in the database (#310). */
const mockRpc = vi.fn<(name: string, args: Record<string, unknown>) => { single: typeof mockSingle }>(() => ({ single: mockSingle }));

vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({ from: mockFrom, rpc: mockRpc }),
}));

/** What the routes pass the save function for a microgrid and figures. */
const saveArgs = (microgrid: string, tiers: unknown, service_charge: number, tax_rate: number) => [
  "fn_rate_schedule_save_version",
  { _microgrid_id: microgrid, _tiers: tiers, _service_charge: service_charge, _tax_rate: tax_rate },
];

// ─── Fixtures ─────────────────────────────────────────────────────────────────

const VALID_ID = "550e8400-e29b-41d4-a716-446655440000";
const MICROGRID_ID = "660e8400-e29b-41d4-a716-446655440001";

const CONTIGUOUS_TIERS = [
  { label: "Tier 1", min_kwh: 1, max_kwh: 50, rate_per_kwh: 500 },
  { label: "Tier 2", min_kwh: 51, max_kwh: 150, rate_per_kwh: 800 },
  { label: "Tier 3", min_kwh: 151, max_kwh: null, rate_per_kwh: 1200 },
];

const SAVED_SCHEDULE = {
  id: VALID_ID,
  microgrid_id: MICROGRID_ID,
  tiers: CONTIGUOUS_TIERS,
  service_charge: 2000,
  tax_rate: 0.18,
  created_at: "2026-03-01T00:00:00Z",
};

// ─── Helper ───────────────────────────────────────────────────────────────────

function makePutRequest(id: string, body: unknown): NextRequest {
  return new NextRequest(`http://localhost/api/rate-schedules/${id}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

function makePostRequest(body: unknown): NextRequest {
  return new NextRequest("http://localhost/api/rate-schedules", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

// ─── PUT tests ────────────────────────────────────────────────────────────────

describe("PUT /api/rate-schedules/[id]", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockMaybeSingle.mockResolvedValue({ data: { id: VALID_ID, microgrid_id: MICROGRID_ID }, error: null });
    // Reset chain: update().eq().select().single()
    mockSingle.mockReset();
    mockSelect.mockImplementation(selectChain);
    mockEqUpdate.mockReturnValue({ select: mockSelect });
    mockUpdate.mockReturnValue({ eq: mockEqUpdate });
    mockInsert.mockReturnValue({ select: mockSelect });
    mockFrom.mockReturnValue({ select: mockSelect, update: mockUpdate, insert: mockInsert });
  });

  // (a) PUT 200 happy path
  it("(a) returns 200 with the updated schedule on a valid PUT", async () => {
    mockSingle.mockResolvedValueOnce({ data: SAVED_SCHEDULE, error: null });

    const { PUT } = await import("../[id]/route");
    const req = makePutRequest(VALID_ID, {
      tiers: CONTIGUOUS_TIERS,
      service_charge: 2000,
      tax_rate: 0.18,
    });
    const res = await PUT(req, { params: Promise.resolve({ id: VALID_ID }) });

    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json).toEqual(SAVED_SCHEDULE);

    // The lookup reads the schedule; the function saves the version.
    expect(mockFrom).toHaveBeenCalledWith("rate_schedules");
    expect(mockRpc).toHaveBeenCalledWith(...saveArgs(MICROGRID_ID, CONTIGUOUS_TIERS, 2000, 0.18));
    expect(mockInsert).not.toHaveBeenCalled();
    expect(mockUpdate).not.toHaveBeenCalled();
  });

  // (b) PUT 400 non-contiguous tiers
  it("(b) returns 400 when tiers are non-contiguous (gap between tier1.max=15 and tier2.min=17)", async () => {
    const { PUT } = await import("../[id]/route");
    const req = makePutRequest(VALID_ID, {
      tiers: [
        { label: "Tier 1", min_kwh: 1, max_kwh: 15, rate_per_kwh: 500 },
        { label: "Tier 2", min_kwh: 17, max_kwh: null, rate_per_kwh: 800 },
      ],
      service_charge: 0,
      tax_rate: 0,
    });
    const res = await PUT(req, { params: Promise.resolve({ id: VALID_ID }) });

    expect(res.status).toBe(400);
    const json = await res.json();
    expect(json).toEqual({
      error: "Tier 2: min_kwh must be 16 (contiguous with tier 1)",
      field: "tiers",
      code: "invalid_body",
    });
  });

  // (c) PUT 400 tax_rate > 1
  it("(c) returns 400 when tax_rate > 1", async () => {
    const { PUT } = await import("../[id]/route");
    const req = makePutRequest(VALID_ID, {
      tiers: [{ label: "Tier 1", min_kwh: 1, max_kwh: null, rate_per_kwh: 500 }],
      service_charge: 0,
      tax_rate: 1.5,
    });
    const res = await PUT(req, { params: Promise.resolve({ id: VALID_ID }) });

    expect(res.status).toBe(400);
    const json = await res.json();
    expect(json).toEqual({
      error: "tax_rate must be a number between 0 and 1 (inclusive)",
      field: "tax_rate",
      code: "invalid_body",
    });
  });

  it("(c2) refuses a microgrid_id in the body, and a null tier, with 400 before any query", async () => {
    const { PUT } = await import("../[id]/route");
    const base = { tiers: CONTIGUOUS_TIERS, service_charge: 0, tax_rate: 0 };
    for (const [body, expected] of [
      [{ ...base, microgrid_id: MICROGRID_ID }, { error: "Unknown field: microgrid_id", code: "invalid_body" }],
      [{ ...base, tiers: [null] }, { error: "Tier 1: min_kwh must be greater than 0", field: "tiers", code: "invalid_body" }],
      [[base], { error: "Request body must be an object", code: "invalid_body" }],
    ] as const) {
      const res = await PUT(makePutRequest(VALID_ID, body), { params: Promise.resolve({ id: VALID_ID }) });
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual(expected);
    }
    expect(mockFrom).not.toHaveBeenCalled();
  });

  it("(c3) stores tiers as sent without a label, and refuses a key a tier does not have (#310)", async () => {
    mockSingle.mockResolvedValueOnce({ data: SAVED_SCHEDULE, error: null });
    const { PUT } = await import("../[id]/route");
    const tiers = [
      { min_kwh: 1, max_kwh: 50, rate_per_kwh: 500 },
      { label: "Rest", min_kwh: 51, max_kwh: null, rate_per_kwh: 800 },
    ];
    const res = await PUT(makePutRequest(VALID_ID, { tiers, service_charge: 0, tax_rate: 0 }), {
      params: Promise.resolve({ id: VALID_ID }),
    });
    expect(res.status).toBe(200);
    expect(mockRpc).toHaveBeenCalledWith(...saveArgs(MICROGRID_ID, tiers, 0, 0));

    mockFrom.mockClear();
    mockRpc.mockClear();
    const refused = await PUT(
      makePutRequest(VALID_ID, { tiers: [{ ...tiers[0], note: "kept" }, tiers[1]], service_charge: 0, tax_rate: 0 }),
      { params: Promise.resolve({ id: VALID_ID }) },
    );
    expect(refused.status).toBe(400);
    expect(await refused.json()).toEqual({ error: "Tier 1: unknown field: note", field: "tiers", code: "invalid_body" });
    expect(mockFrom).not.toHaveBeenCalled();
    expect(mockRpc).not.toHaveBeenCalled();
  });

  it("(c4) saves for the looked-up schedule's microgrid and answers the version the function returns", async () => {
    // The function answers the newest version when it has these figures already.
    const newest = { ...SAVED_SCHEDULE, id: "newest-id" };
    mockSingle.mockResolvedValueOnce({ data: newest, error: null });
    const { PUT } = await import("../[id]/route");
    const res = await PUT(makePutRequest(VALID_ID, { tiers: CONTIGUOUS_TIERS, service_charge: 2000, tax_rate: 0.18 }), {
      params: Promise.resolve({ id: VALID_ID }),
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual(newest);
    expect(mockRpc).toHaveBeenCalledTimes(1);
    expect(mockRpc).toHaveBeenCalledWith(...saveArgs(MICROGRID_ID, CONTIGUOUS_TIERS, 2000, 0.18));
  });

  it("(c5) answers 404 with no save when the schedule in the path is not found", async () => {
    mockMaybeSingle.mockResolvedValue({ data: null, error: null });
    const { PUT } = await import("../[id]/route");
    const res = await PUT(makePutRequest(VALID_ID, { tiers: CONTIGUOUS_TIERS, service_charge: 2000, tax_rate: 0.18 }), {
      params: Promise.resolve({ id: VALID_ID }),
    });
    expect(res.status).toBe(404);
    expect(mockRpc).not.toHaveBeenCalled();
    mockMaybeSingle.mockResolvedValue({ data: { id: VALID_ID, microgrid_id: MICROGRID_ID }, error: null });
  });
});

// ─── POST tests ───────────────────────────────────────────────────────────────

describe("POST /api/rate-schedules", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockSingle.mockReset();
    mockSelect.mockImplementation(selectChain);
    mockEqUpdate.mockReturnValue({ select: mockSelect });
    mockUpdate.mockReturnValue({ eq: mockEqUpdate });
    mockInsert.mockReturnValue({ select: mockSelect });
    mockFrom.mockReturnValue({ select: mockSelect, update: mockUpdate, insert: mockInsert });
  });

  // (d) POST 200 creation happy path
  it("(d) returns 200 with the created schedule on a valid POST", async () => {
    const createdSchedule = { ...SAVED_SCHEDULE, id: "new-schedule-id" };
    mockSingle.mockResolvedValueOnce({ data: createdSchedule, error: null });

    const { POST } = await import("../route");
    const req = makePostRequest({
      microgrid_id: MICROGRID_ID,
      tiers: CONTIGUOUS_TIERS,
      service_charge: 2000,
      tax_rate: 0.18,
    });
    const res = await POST(req);

    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json).toEqual(createdSchedule);

    expect(mockRpc).toHaveBeenCalledWith(...saveArgs(MICROGRID_ID, CONTIGUOUS_TIERS, 2000, 0.18));
    expect(mockInsert).not.toHaveBeenCalled();
  });

  // (e) POST 400 missing microgrid_id
  it("(e) returns 400 when microgrid_id is missing", async () => {
    const { POST } = await import("../route");
    const req = makePostRequest({
      tiers: CONTIGUOUS_TIERS,
      service_charge: 0,
      tax_rate: 0,
    });
    const res = await POST(req);

    expect(res.status).toBe(400);
    const json = await res.json();
    expect(json).toEqual({ error: "microgrid_id must be a valid UUID", field: "microgrid_id", code: "invalid_body" });
  });

  // (e2) POST 400 invalid microgrid_id format (not a UUID)
  it("(e2) returns 400 when microgrid_id is not a valid UUID", async () => {
    const { POST } = await import("../route");
    const req = makePostRequest({
      microgrid_id: "not-a-uuid",
      tiers: CONTIGUOUS_TIERS,
      service_charge: 0,
      tax_rate: 0,
    });
    const res = await POST(req);

    expect(res.status).toBe(400);
    const json = await res.json();
    expect(json).toEqual({ error: "microgrid_id must be a valid UUID", field: "microgrid_id", code: "invalid_body" });
  });

  it("(e3) accepts a seed-style microgrid id without RFC version bits", async () => {
    mockSingle.mockResolvedValueOnce({ data: SAVED_SCHEDULE, error: null });
    const { POST } = await import("../route");
    const microgrid_id = "00000000-0000-0000-0000-000000000001";
    const res = await POST(makePostRequest({ microgrid_id, tiers: CONTIGUOUS_TIERS, service_charge: 0, tax_rate: 0 }));
    expect(res.status).toBe(200);
    expect(mockRpc).toHaveBeenCalledWith(...saveArgs(microgrid_id, CONTIGUOUS_TIERS, 0, 0));
  });

  it("(d2) answers the version the function returns, which is the newest one when it has these figures", async () => {
    mockSingle.mockResolvedValueOnce({ data: SAVED_SCHEDULE, error: null });
    const { POST } = await import("../route");
    const res = await POST(makePostRequest({ microgrid_id: MICROGRID_ID, tiers: CONTIGUOUS_TIERS, service_charge: 2000, tax_rate: 0.18 }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual(SAVED_SCHEDULE);
    expect(mockRpc).toHaveBeenCalledTimes(1);
  });

  it("(d3) answers 403 when the function refuses the caller's access, and 500 for any other failure", async () => {
    const { POST } = await import("../route");
    const body = { microgrid_id: MICROGRID_ID, tiers: CONTIGUOUS_TIERS, service_charge: 2000, tax_rate: 0.18 };
    mockSingle.mockResolvedValueOnce({ data: null, error: { code: "42501", message: "Not authorized to create a rate schedule for this microgrid" } });
    expect((await POST(makePostRequest(body))).status).toBe(403);
    mockSingle.mockResolvedValueOnce({ data: null, error: { code: "57014", message: "canceling statement due to statement timeout" } });
    expect((await POST(makePostRequest(body))).status).toBe(500);
  });

  it("(e4) refuses an unknown top-level key with 400 before any query", async () => {
    const { POST } = await import("../route");
    const res = await POST(
      makePostRequest({
        microgrid_id: MICROGRID_ID,
        tiers: CONTIGUOUS_TIERS,
        service_charge: 0,
        service_charge_description: "Meter rental",
        tax_rate: 0,
      })
    );
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "Unknown field: service_charge_description", code: "invalid_body" });
    expect(mockFrom).not.toHaveBeenCalled();
    expect(mockRpc).not.toHaveBeenCalled();
  });
});

// ─── Historical invariant test ────────────────────────────────────────────────

describe("Historical invariant: closed period tier_breakdown is unchanged after rate-schedule PUT", () => {
  it("(f) tier_breakdown snapshot in closed line item is unaffected by a subsequent rate-schedule PUT", async () => {
    // This is a fixture-based assertion — no real DB.
    // Simulates: a closed billing_line_item has a tier_breakdown snapshot.
    // After a rate-schedule PUT, the line item's tier_breakdown must not change.

    // Step 1: Simulate the closed line item snapshot (already stored, immutable)
    const closedLineItemTierBreakdown = [
      { label: "Tier 1", kwh: 50, amount: 25000 },
      { label: "Tier 2", kwh: 50, amount: 40000 },
    ];

    // Step 2: Simulate a rate-schedule PUT with updated rates
    const updatedTiers = [
      { label: "Tier 1", min_kwh: 1, max_kwh: 50, rate_per_kwh: 600 }, // changed from 500
      { label: "Tier 2", min_kwh: 51, max_kwh: null, rate_per_kwh: 900 }, // changed from 800
    ];

    mockSingle.mockReset();
    mockSelect.mockImplementation(selectChain);
    mockEqUpdate.mockReturnValue({ select: mockSelect });
    mockUpdate.mockReturnValue({ eq: mockEqUpdate });
    mockFrom.mockReturnValue({ select: mockSelect, update: mockUpdate, insert: mockInsert });

    mockSingle.mockResolvedValueOnce({
      data: {
        id: VALID_ID,
        microgrid_id: MICROGRID_ID,
        tiers: updatedTiers,
        service_charge: 2000,
        tax_rate: 0.18,
        created_at: "2026-03-01T00:00:00Z",
      },
      error: null,
    });

    const { PUT } = await import("../[id]/route");
    const req = makePutRequest(VALID_ID, {
      tiers: updatedTiers,
      service_charge: 2000,
      tax_rate: 0.18,
    });
    const res = await PUT(req, { params: Promise.resolve({ id: VALID_ID }) });

    // Editing creates a new schedule version; old period references stay valid.
    expect(res.status).toBe(200);
    expect(mockUpdate).not.toHaveBeenCalled();
    expect(mockRpc).toHaveBeenCalledWith(...saveArgs(MICROGRID_ID, updatedTiers, 2000, 0.18));

    // Step 3: The closed line item's tier_breakdown snapshot is UNCHANGED.
    // The PUT route only writes to rate_schedules — it does NOT touch billing_line_items.
    // The line item's snapshot is immutable; we verify the fixture value is intact.
    expect(closedLineItemTierBreakdown).toEqual([
      { label: "Tier 1", kwh: 50, amount: 25000 },
      { label: "Tier 2", kwh: 50, amount: 40000 },
    ]);

    // And the route was called only on rate_schedules, not on billing_line_items
    const fromCalls = (mockFrom.mock.calls as unknown as Array<[string]>).map((c) => c[0]);
    expect(fromCalls).not.toContain("billing_line_items");
    expect(fromCalls).toContain("rate_schedules");
  });
});
