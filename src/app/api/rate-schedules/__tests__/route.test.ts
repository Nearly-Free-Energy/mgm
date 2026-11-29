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
 *     (c4, c5) the newest version with the same figures stores nothing (#310)
 *
 *   POST /api/rate-schedules
 *     (d) POST 200 creation happy path
 *     (d2, d3) the newest version with the same figures stores nothing (#310)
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
/** The microgrid's newest version, which the routes compare the body with (#310); none by default. */
const mockNewest = vi.fn(async () => ({ data: null as unknown, error: null as unknown }));
/** select().eq() answers the schedule lookup (maybeSingle) and the newest version (order().order().limit().maybeSingle()). */
type Ordered = { order: () => Ordered; limit: () => { maybeSingle: typeof mockNewest } };
const ordered: Ordered = { order: () => ordered, limit: () => ({ maybeSingle: mockNewest }) };
const selectChain = () => ({
  single: mockSingle,
  eq: () => ({ maybeSingle: mockMaybeSingle, order: () => ordered }),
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

vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({ from: mockFrom }),
}));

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
    mockNewest.mockResolvedValue({ data: null, error: null });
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

    // Supabase should have been called correctly
    expect(mockFrom).toHaveBeenCalledWith("rate_schedules");
    expect(mockInsert).toHaveBeenCalledWith({
      microgrid_id: MICROGRID_ID,
      tiers: CONTIGUOUS_TIERS,
      service_charge: 2000,
      tax_rate: 0.18,
    });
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
    expect(mockInsert).toHaveBeenCalledWith({ microgrid_id: MICROGRID_ID, tiers, service_charge: 0, tax_rate: 0 });

    mockFrom.mockClear();
    const refused = await PUT(
      makePutRequest(VALID_ID, { tiers: [{ ...tiers[0], note: "kept" }, tiers[1]], service_charge: 0, tax_rate: 0 }),
      { params: Promise.resolve({ id: VALID_ID }) },
    );
    expect(refused.status).toBe(400);
    expect(await refused.json()).toEqual({ error: "Tier 1: unknown field: note", field: "tiers", code: "invalid_body" });
    expect(mockFrom).not.toHaveBeenCalled();
  });

  it("(c4) stores nothing when the microgrid's newest version already has these figures, and answers it", async () => {
    const newest = { ...SAVED_SCHEDULE, id: "newest-id", service_charge: 2000, tax_rate: 0.18, service_charge_description: null };
    mockNewest.mockResolvedValueOnce({ data: newest, error: null });
    const { PUT } = await import("../[id]/route");
    const res = await PUT(makePutRequest(VALID_ID, { tiers: CONTIGUOUS_TIERS, service_charge: 2000, tax_rate: 0.18 }), {
      params: Promise.resolve({ id: VALID_ID }),
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual(newest);
    expect(mockInsert).not.toHaveBeenCalled();
  });

  it("(c5) stores a new version when the newest differs in any figure", async () => {
    const { PUT } = await import("../[id]/route");
    const differing = [
      { ...SAVED_SCHEDULE, service_charge: 1999 },
      { ...SAVED_SCHEDULE, tax_rate: 0.1 },
      { ...SAVED_SCHEDULE, tiers: CONTIGUOUS_TIERS.slice(1) },
      { ...SAVED_SCHEDULE, tiers: [{ ...CONTIGUOUS_TIERS[0], label: "Lifeline" }, ...CONTIGUOUS_TIERS.slice(1)] },
      { ...SAVED_SCHEDULE, tiers: [{ ...CONTIGUOUS_TIERS[0], note: "kept" }, ...CONTIGUOUS_TIERS.slice(1)] },
      { ...SAVED_SCHEDULE, service_charge_description: "Meter rental" },
    ];
    for (const newest of differing) {
      mockInsert.mockClear();
      mockNewest.mockResolvedValueOnce({ data: newest, error: null });
      mockSingle.mockResolvedValueOnce({ data: SAVED_SCHEDULE, error: null });
      const res = await PUT(makePutRequest(VALID_ID, { tiers: CONTIGUOUS_TIERS, service_charge: 2000, tax_rate: 0.18 }), {
        params: Promise.resolve({ id: VALID_ID }),
      });
      expect(res.status, JSON.stringify(newest)).toBe(200);
      expect(mockInsert, JSON.stringify(newest)).toHaveBeenCalledTimes(1);
    }
  });
});

// ─── POST tests ───────────────────────────────────────────────────────────────

describe("POST /api/rate-schedules", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockNewest.mockResolvedValue({ data: null, error: null });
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

    expect(mockFrom).toHaveBeenCalledWith("rate_schedules");
    expect(mockInsert).toHaveBeenCalledWith({
      microgrid_id: MICROGRID_ID,
      tiers: CONTIGUOUS_TIERS,
      service_charge: 2000,
      tax_rate: 0.18,
    });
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
    expect(mockInsert).toHaveBeenCalledWith({ microgrid_id, tiers: CONTIGUOUS_TIERS, service_charge: 0, tax_rate: 0 });
  });

  it("(d2) stores nothing when the microgrid's newest version already has these figures, and answers it", async () => {
    mockNewest.mockResolvedValueOnce({ data: SAVED_SCHEDULE, error: null });
    const { POST } = await import("../route");
    const res = await POST(makePostRequest({ microgrid_id: MICROGRID_ID, tiers: CONTIGUOUS_TIERS, service_charge: 2000, tax_rate: 0.18 }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual(SAVED_SCHEDULE);
    expect(mockInsert).not.toHaveBeenCalled();
  });

  it("(d3) answers 503 when the newest version cannot be read, storing nothing", async () => {
    mockNewest.mockResolvedValueOnce({ data: null, error: { message: "down" } });
    const { POST } = await import("../route");
    const res = await POST(makePostRequest({ microgrid_id: MICROGRID_ID, tiers: CONTIGUOUS_TIERS, service_charge: 2000, tax_rate: 0.18 }));
    expect(res.status).toBe(503);
    expect(mockInsert).not.toHaveBeenCalled();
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
    expect(mockInsert).toHaveBeenCalledWith(expect.objectContaining({ microgrid_id: MICROGRID_ID, tiers: updatedTiers }));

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
