/**
 * PUT and DELETE /api/communities/[id]/payment/override
 * (payments.set-community-account, payments.clear-community-account): the
 * routes' own checks and answers, the typed confirmation the DELETE
 * requires included, with the Payments capability mocked. What the
 * capability does is in src/lib/payments/__tests__/capability-configuration.test.ts.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const mocks = vi.hoisted(() => ({
  access: vi.fn(),
  community: vi.fn(),
  compose: vi.fn(),
  set: vi.fn(),
  dispose: vi.fn(),
}));
vi.mock("@/lib/auth/access", () => ({ currentUserCanAccessOrg: mocks.access }));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    from: () => {
      const query = { select: () => query, eq: () => query, maybeSingle: mocks.community };
      return query;
    },
  }),
}));
vi.mock("@/lib/payments/compose", () => ({ composePayments: mocks.compose }));

import { DELETE, PUT } from "../route";

const community = "33333333-3333-4333-8333-333333333333";
const org = "11111111-1111-1111-1111-111111111111";
const account = "22222222-2222-2222-2222-222222222222";
const NAME = "Kasenge";

function invoke(handler: typeof PUT, method: string, body?: unknown, id = community, raw?: string) {
  return handler(
    new NextRequest(`https://mgm.test/api/communities/${id}/payment/override`, {
      method,
      headers: { "Content-Type": "application/json" },
      ...(raw !== undefined ? { body: raw } : body === undefined ? {} : { body: JSON.stringify(body) }),
    }),
    { params: Promise.resolve({ id }) }
  );
}
const put = (body?: unknown, id?: string, raw?: string) => invoke(PUT, "PUT", body, id, raw);
const del = (body?: unknown, id?: string, raw?: string) => invoke(DELETE, "DELETE", body, id, raw);
const typed = (name: string) => ({ confirmation: { acknowledged: [], typed: name } });

beforeEach(() => {
  vi.clearAllMocks();
  mocks.access.mockResolvedValue(true);
  mocks.community.mockResolvedValue({ data: { id: community, org_id: org, name: ` ${NAME} ` }, error: null });
  mocks.set.mockResolvedValue({ ok: true, data: { changed: true } });
  mocks.compose.mockResolvedValue({ ok: true, data: { payments: { setCommunityOverride: mocks.set }, dispose: mocks.dispose } });
});

describe("both writes refuse", () => {
  it.each([
    ["PUT", () => put({ merchantAccountId: account }, "nope")],
    ["DELETE", () => del(typed(NAME), "nope")],
  ])("%s for a community id that is not one: 400", async (_m, send) => {
    expect((await send()).status).toBe(400);
    expect(mocks.community).not.toHaveBeenCalled();
  });

  it.each([
    ["PUT", () => put({ merchantAccountId: account })],
    ["DELETE", () => del(typed(NAME))],
  ])("%s for a community the caller cannot see: 404, before composing Payments", async (_m, send) => {
    mocks.community.mockResolvedValue({ data: null, error: null });
    const response = await send();
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: "Community not found." });
    expect(mocks.compose).not.toHaveBeenCalled();
  });

  it.each([
    ["PUT", () => put({ merchantAccountId: account })],
    ["DELETE", () => del(typed(NAME))],
  ])("%s for another organization's community: 403, before composing Payments", async (_m, send) => {
    mocks.access.mockResolvedValue(false);
    const response = await send();
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ error: "Not authorized." });
    expect(mocks.access).toHaveBeenCalledWith(expect.anything(), org);
    expect(mocks.compose).not.toHaveBeenCalled();
  });

  it.each([
    ["PUT", () => put({ merchantAccountId: account })],
    ["DELETE", () => del(typed(NAME))],
  ])("%s with what composing Payments refuses", async (_m, send) => {
    mocks.compose.mockResolvedValue({ ok: false, status: 403, code: "payments_forbidden", message: "Not authorized to act on this organization." });
    const response = await send();
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ error: "Not authorized to act on this organization.", reason: "payments_forbidden" });
  });

  it.each([
    ["PUT", () => put({ merchantAccountId: account })],
    ["DELETE", () => del(typed(NAME))],
  ])("%s with what the capability refuses, and disposes the composition", async (_m, send) => {
    mocks.set.mockResolvedValue({ ok: false, status: 404, code: "payments_account_not_found", message: "Merchant account not found for this organization." });
    const response = await send();
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: "Merchant account not found for this organization.", reason: "payments_account_not_found" });
    expect(mocks.dispose).toHaveBeenCalledTimes(1);
  });

  it("passes on the field the capability names", async () => {
    mocks.set.mockResolvedValue({ ok: false, status: 400, code: "payments_invalid_override", message: "merchantAccountId must be a UUID string or null.", field: "merchantAccountId" });
    const response = await put({ merchantAccountId: account });
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "merchantAccountId must be a UUID string or null.", reason: "payments_invalid_override", field: "merchantAccountId" });
  });
});

describe("PUT", () => {
  it.each([
    ["a body that is not JSON", undefined, "{"],
    ["a body that is not an object", null, undefined],
    ["no merchantAccountId", {}, undefined],
    ["a merchantAccountId that is not an id", { merchantAccountId: "nope" }, undefined],
    ["a merchantAccountId of another type", { merchantAccountId: 7 }, undefined],
  ])("refuses %s: 400 with the route's own answer", async (_label, body, raw) => {
    const response = await put(body, community, raw);
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "merchantAccountId must be a UUID string or null." });
    expect(mocks.community).not.toHaveBeenCalled();
  });

  it("refuses an unknown key: 400", async () => {
    const response = await put({ merchantAccountId: account, communityId: community });
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ code: "invalid_body" });
  });

  it.each([account, null])("sets the community's account (%s) through the capability", async (merchantAccountId) => {
    const response = await put({ merchantAccountId });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ status: "success" });
    expect(mocks.compose).toHaveBeenCalledWith({ supabase: expect.anything(), organizationId: org });
    expect(mocks.set).toHaveBeenCalledWith(community, { action: "set", merchantAccountId });
    expect(mocks.dispose).toHaveBeenCalledTimes(1);
  });
});

describe("DELETE asks for the community's name typed", () => {
  it.each([
    ["no body", undefined, undefined],
    ["an empty body", undefined, "  "],
    ["a body without a confirmation", {}, undefined],
  ])("refuses %s: 428 confirmation required, naming the community, clearing nothing", async (_label, body, raw) => {
    const response = await del(body, community, raw);
    expect(response.status).toBe(428);
    expect(await response.json()).toEqual({
      error: `Type the community's name, ${NAME}, to clear its payment account.`,
      code: "payments_override_confirmation_required",
    });
    expect(mocks.compose).not.toHaveBeenCalled();
  });

  it.each([["another name", "Kasenge North"], ["nothing typed", undefined]])(
    "refuses %s: 428 name mismatch, clearing nothing",
    async (_label, name) => {
      const response = await del({ confirmation: { acknowledged: [], ...(name === undefined ? {} : { typed: name }) } });
      expect(response.status).toBe(428);
      expect(await response.json()).toMatchObject({ code: "payments_override_name_mismatch", field: "confirmation" });
      expect(mocks.set).not.toHaveBeenCalled();
    }
  );

  it("refuses a community with no name to type: 409", async () => {
    mocks.community.mockResolvedValue({ data: { id: community, org_id: org, name: "  " }, error: null });
    const response = await del(typed(""));
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: "Unnamed entity cannot be typed-to-confirm.", code: "payments_override_unnamed" });
    expect(mocks.set).not.toHaveBeenCalled();
  });

  it("refuses a confirmation of the wrong shape: 400", async () => {
    const response = await del({ confirmation: { typed: NAME } });
    expect(response.status).toBe(400);
    expect(mocks.community).not.toHaveBeenCalled();
  });

  it("clears the override through the capability, the name compared ignoring case and spacing", async () => {
    const response = await del(typed("  kasenge "));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ status: "success" });
    expect(mocks.set).toHaveBeenCalledWith(community, { action: "clear" });
    expect(mocks.dispose).toHaveBeenCalledTimes(1);
  });
});
