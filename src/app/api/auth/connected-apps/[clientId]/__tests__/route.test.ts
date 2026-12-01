/**
 * DELETE /api/auth/connected-apps/[clientId] (#273, ADR-008 decision 4): who
 * may revoke, and what each refusal answers. A bearer token, a client's
 * caller and a cross-site request are refused before anything is read; the
 * revoke goes with the person's own client, for an app on their own list.
 * Against a real database and Supabase Auth: revoke.db.test.ts beside this
 * file.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const mocks = vi.hoisted(() => ({
  createClient: vi.fn(),
  getUser: vi.fn(),
  getClaims: vi.fn(),
  revokeGrant: vi.fn(),
  rpc: vi.fn(),
  callerOf: vi.fn(),
}));

vi.mock("@/lib/supabase/server", () => ({ createClient: mocks.createClient }));
vi.mock("@/lib/runtime/caller", async (original) => ({
  ...(await original<typeof import("@/lib/runtime/caller")>()),
  callerOf: mocks.callerOf,
}));

import { DELETE } from "../route";

const SITE = "https://mgm.example.org";
const CLIENT = "7c0f3a5e-1b2d-4e8f-9a6b-3c4d5e6f7a8b";
const ROW = { client_id: CLIENT, kind: "operator", label: "MGM CLI", granted_at: "2026-11-30T10:00:00Z", sessions: 2 };

function request(headers: Record<string, string> = {}, clientId = CLIENT) {
  const req = new NextRequest(`${SITE}/api/auth/connected-apps/${clientId}`, {
    method: "DELETE",
    headers: { "sec-fetch-site": "same-origin", ...headers },
  });
  return DELETE(req, { params: Promise.resolve({ clientId }) });
}

function readNothing() {
  expect(mocks.createClient).not.toHaveBeenCalled();
  expect(mocks.rpc).not.toHaveBeenCalled();
  expect(mocks.revokeGrant).not.toHaveBeenCalled();
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("MGM_APP_URL", SITE);
  vi.spyOn(console, "info").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
  mocks.createClient.mockResolvedValue({
    auth: { getUser: mocks.getUser, getClaims: mocks.getClaims, oauth: { revokeGrant: mocks.revokeGrant } },
    rpc: mocks.rpc,
  });
  mocks.callerOf.mockReturnValue({ kind: "browser" });
  mocks.getUser.mockResolvedValue({ data: { user: { id: "user-1" } } });
  mocks.getClaims.mockResolvedValue({ data: { claims: { sub: "user-1", role: "authenticated" } } });
  mocks.rpc.mockResolvedValue({ data: [ROW], error: null });
  mocks.revokeGrant.mockResolvedValue({ data: {}, error: null });
});

describe("DELETE /api/auth/connected-apps/[clientId]", () => {
  it("revokes the person's own app with their own client and answers 204", async () => {
    const res = await request();
    expect(res.status).toBe(204);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await res.text()).toBe("");
    expect(mocks.rpc).toHaveBeenCalledWith("fn_client_grants_list");
    expect(mocks.revokeGrant).toHaveBeenCalledWith({ clientId: CLIENT });
  });

  it("checks the session with getUser() and the claims before the list and the revoke", async () => {
    const order: string[] = [];
    mocks.getUser.mockImplementation(async () => (order.push("getUser"), { data: { user: { id: "user-1" } } }));
    mocks.getClaims.mockImplementation(async () => (order.push("getClaims"), { data: { claims: { sub: "user-1" } } }));
    mocks.rpc.mockImplementation(async () => (order.push("list"), { data: [ROW], error: null }));
    mocks.revokeGrant.mockImplementation(async () => (order.push("revoke"), { data: {}, error: null }));
    await request();
    expect(order).toEqual(["getUser", "getClaims", "list", "revoke"]);
  });

  it("revokes an id sent in upper case as the stored lower-case id", async () => {
    const res = await request({}, CLIENT.toUpperCase());
    expect(res.status).toBe(204);
    expect(mocks.revokeGrant).toHaveBeenCalledWith({ clientId: CLIENT });
  });

  it.each(["Bearer a.b.c", "Basic eDp5", ""])(
    "refuses any Authorization header (%j) with 403 browser_only, reading nothing",
    async (value) => {
      const res = await request({ authorization: value });
      expect(res.status).toBe(403);
      expect((await res.json()).code).toBe("browser_only");
      readNothing();
    }
  );

  it.each(["operator", "agent"] as const)(
    "refuses a client's caller (%s) with 403 browser_only before any read",
    async (kind) => {
      mocks.callerOf.mockReturnValue({ kind, clientId: CLIENT });
      const res = await request();
      expect(res.status).toBe(403);
      expect((await res.json()).code).toBe("browser_only");
      expect(mocks.getUser).not.toHaveBeenCalled();
      expect(mocks.rpc).not.toHaveBeenCalled();
      expect(mocks.revokeGrant).not.toHaveBeenCalled();
    }
  );

  it.each([
    ["a cross-site request", { "sec-fetch-site": "cross-site" }],
    ["a same-site request from another origin", { "sec-fetch-site": "same-site" }],
    ["a request with neither header", { "sec-fetch-site": "" }],
  ])("refuses %s with 403 cross_site, reading nothing", async (_name, headers) => {
    const req = new NextRequest(`${SITE}/api/auth/connected-apps/${CLIENT}`, { method: "DELETE", headers });
    if (headers["sec-fetch-site"] === "") req.headers.delete("sec-fetch-site");
    const res = await DELETE(req, { params: Promise.resolve({ clientId: CLIENT }) });
    expect(res.status).toBe(403);
    expect((await res.json()).code).toBe("cross_site");
    readNothing();
  });

  it("accepts this site's Origin where the browser sends no Sec-Fetch-Site, and refuses another", async () => {
    const own = new NextRequest(`${SITE}/api/auth/connected-apps/${CLIENT}`, { method: "DELETE", headers: { origin: SITE } });
    expect((await DELETE(own, { params: Promise.resolve({ clientId: CLIENT }) })).status).toBe(204);
    const other = new NextRequest(`${SITE}/api/auth/connected-apps/${CLIENT}`, {
      method: "DELETE",
      headers: { origin: "https://evil.example" },
    });
    expect((await DELETE(other, { params: Promise.resolve({ clientId: CLIENT }) })).status).toBe(403);
  });

  it.each(["not-a-uuid", "7c0f3a5e-1b2d-4e8f-9a6b-3c4d5e6f7a8", "%2e%2e"])(
    "refuses a client id that is not a uuid (%s) with 422, reading nothing",
    async (clientId) => {
      const res = await request({}, clientId);
      expect(res.status).toBe(422);
      readNothing();
    }
  );

  it("answers 401 with no session, and revokes nothing", async () => {
    mocks.getUser.mockResolvedValue({ data: { user: null } });
    expect((await request()).status).toBe(401);
    expect(mocks.rpc).not.toHaveBeenCalled();
    expect(mocks.revokeGrant).not.toHaveBeenCalled();
  });

  it("refuses a client's token in the cookie, which getUser() answers for", async () => {
    mocks.getClaims.mockResolvedValue({ data: { claims: { sub: "user-1", client_id: CLIENT } } });
    expect((await request()).status).toBe(401);
    expect(mocks.revokeGrant).not.toHaveBeenCalled();
  });

  it("refuses claims that are missing or name someone else", async () => {
    mocks.getClaims.mockResolvedValue({ data: null });
    expect((await request()).status).toBe(401);
    mocks.getClaims.mockResolvedValue({ data: { claims: { sub: "user-2" } } });
    expect((await request()).status).toBe(401);
    expect(mocks.revokeGrant).not.toHaveBeenCalled();
  });

  it("answers 404 not_connected for an app not on the person's own list, and asks Supabase Auth nothing", async () => {
    mocks.rpc.mockResolvedValue({ data: [{ ...ROW, client_id: "11111111-1111-4111-8111-111111111111" }], error: null });
    const res = await request();
    expect(res.status).toBe(404);
    expect((await res.json()).code).toBe("not_connected");
    expect(mocks.revokeGrant).not.toHaveBeenCalled();
  });

  it("answers 502 revoke_failed when the list cannot be read", async () => {
    mocks.rpc.mockResolvedValue({ data: null, error: { message: "boom", code: "XX000" } });
    const res = await request();
    expect(res.status).toBe(502);
    expect((await res.json()).code).toBe("revoke_failed");
    expect(mocks.revokeGrant).not.toHaveBeenCalled();
  });

  it.each([400, 404, 500])("answers 502 revoke_failed for any Supabase Auth refusal (%i)", async (status) => {
    mocks.revokeGrant.mockResolvedValue({ data: null, error: { message: "no", status } });
    const res = await request();
    expect(res.status).toBe(502);
    expect((await res.json()).code).toBe("revoke_failed");
    expect(res.headers.get("cache-control")).toBe("no-store");
  });
});
