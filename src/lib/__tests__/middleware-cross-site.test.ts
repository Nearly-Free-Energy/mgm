/**
 * Middleware takes a write under /api that carries no bearer token from
 * MGM's own pages only (#374; ownPagesOnlyRefusal in
 * src/lib/security/cross-site.ts):
 *   - refused, 403 `cross_site_request` before any route runs, signed in or
 *     not: Sec-Fetch-Site cross-site or same-site, and, without
 *     Sec-Fetch-Site, an Origin of another site or `null`;
 *   - taken: Sec-Fetch-Site same-origin or none, the request's own Origin or
 *     MGM_APP_URL's, and neither header;
 *   - not held to it: a request with a bearer token, a read (GET, HEAD,
 *     OPTIONS), and the routes in OWN_PAGES_EXEMPT_WRITES;
 *   - the invoice-logo upload, which relies on this check, is refused.
 * src/lib/security/__tests__/cross-site-writes.test.ts holds every write
 * route file to it.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { NextRequest } from "next/server";
import { OWN_PAGES_EXEMPT_WRITES } from "@/lib/security/cross-site";
import { operatorClaims, jwksAnswer, tokenWith, USER_ID } from "@/lib/runtime/__tests__/token-fixtures";

const getClaimsMock = vi.fn();
vi.mock("@supabase/ssr", () => ({
  createServerClient: () => ({ auth: { getClaims: getClaimsMock, getUser: vi.fn() } }),
}));

const signedIn = () => getClaimsMock.mockResolvedValue({ data: { claims: { sub: "u1" } }, error: null });
const signedOut = () => getClaimsMock.mockResolvedValue({ data: null, error: null });

const APP_ORIGIN = "https://mgm.example.org";
const COMMUNITY = "550e8400-e29b-41d4-a716-446655440010";
/** A released write route that no exemption names. */
const WRITE_ROUTE = "/api/communities";

beforeEach(() => {
  vi.clearAllMocks();
  getClaimsMock.mockReset();
  vi.stubEnv("MGM_PUBLIC_SUPABASE_URL", "http://localhost:54321");
  vi.stubEnv("MGM_PUBLIC_SUPABASE_ANON_KEY", "sb_publishable_test");
  vi.stubEnv("MGM_APP_URL", APP_ORIGIN);
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

async function loadMiddleware() {
  vi.resetModules();
  return (await import("../../middleware")).middleware;
}

function request(pathname: string, method: string, headers: Record<string, string> = {}) {
  return new NextRequest(`http://localhost${pathname}`, { method, headers });
}

async function expectRefused(res: Response) {
  expect(res.status).toBe(403);
  expect(await res.json()).toEqual({ error: expect.any(String), code: "cross_site_request" });
}

const REFUSED: [string, Record<string, string>][] = [
  ["Sec-Fetch-Site cross-site", { "sec-fetch-site": "cross-site", origin: "https://elsewhere.example" }],
  ["Sec-Fetch-Site same-site (another host of the site)", { "sec-fetch-site": "same-site", origin: "https://other.localhost" }],
  ["an Origin of another site, without Sec-Fetch-Site", { origin: "https://elsewhere.example" }],
  ["Origin null, without Sec-Fetch-Site", { origin: "null" }],
  // Sec-Fetch-Site decides when present, whatever Origin says.
  ["Sec-Fetch-Site cross-site with the request's own Origin", { "sec-fetch-site": "cross-site", origin: "http://localhost" }],
];

const TAKEN: [string, Record<string, string>][] = [
  ["Sec-Fetch-Site same-origin", { "sec-fetch-site": "same-origin", origin: "http://localhost" }],
  ["Sec-Fetch-Site none (typed or bookmarked)", { "sec-fetch-site": "none" }],
  ["the request's own Origin, without Sec-Fetch-Site", { origin: "http://localhost" }],
  ["MGM_APP_URL's Origin, without Sec-Fetch-Site", { origin: APP_ORIGIN }],
  ["neither header", {}],
];

describe("middleware takes writes from MGM's own pages only", () => {
  describe.each(["POST", "PUT", "PATCH", "DELETE"])("%s", (method) => {
    it.each(REFUSED)("refuses a write sent with %s, before the session check", async (_name, headers) => {
      signedIn();
      const middleware = await loadMiddleware();
      await expectRefused(await middleware(request(WRITE_ROUTE, method, headers)));
      expect(getClaimsMock).not.toHaveBeenCalled();
    });

    it.each(TAKEN)("passes a write sent with %s on to the route", async (_name, headers) => {
      signedIn();
      const middleware = await loadMiddleware();
      const res = await middleware(request(WRITE_ROUTE, method, headers));
      expect(res.status).toBe(200);
      expect(res.headers.get("x-middleware-next")).toBe("1");
    });
  });

  it("refuses a write with no session as well, with the same 403 rather than a 401", async () => {
    signedOut();
    const middleware = await loadMiddleware();
    await expectRefused(await middleware(request(WRITE_ROUTE, "POST", { "sec-fetch-site": "cross-site" })));
  });

  it("refuses the sign-in link request from another site's page, a public path a page of MGM's posts", async () => {
    signedOut();
    const middleware = await loadMiddleware();
    await expectRefused(await middleware(request("/api/auth/sign-in-link", "POST", { "sec-fetch-site": "cross-site" })));
    const own = await middleware(request("/api/auth/sign-in-link", "POST", { "sec-fetch-site": "same-origin" }));
    expect(own.status).toBe(200);
  });

  it("refuses the invoice-logo upload from another site's page, which relies on this check", async () => {
    signedIn();
    const middleware = await loadMiddleware();
    for (const [, headers] of REFUSED) {
      await expectRefused(await middleware(request(`/api/communities/${COMMUNITY}/invoice-logo`, "POST", headers)));
    }
    const own = await middleware(request(`/api/communities/${COMMUNITY}/invoice-logo`, "POST", { "sec-fetch-site": "same-origin" }));
    expect(own.status).toBe(200);
  });

  it.each(["GET", "HEAD", "OPTIONS"])("does not hold a %s to it", async (method) => {
    signedIn();
    const middleware = await loadMiddleware();
    for (const [, headers] of REFUSED) {
      const res = await middleware(request(WRITE_ROUTE, method, headers));
      expect(res.status, JSON.stringify(headers)).toBe(200);
    }
  });

  it("answers a path outside the release with its 404 first", async () => {
    signedIn();
    const middleware = await loadMiddleware();
    const res = await middleware(request("/api/no-such-route", "POST", { "sec-fetch-site": "cross-site" }));
    expect(res.status).toBe(404);
  });

  it("does not hold a page request to it", async () => {
    signedIn();
    const middleware = await loadMiddleware();
    const res = await middleware(request("/organizations", "POST", { "sec-fetch-site": "cross-site" }));
    expect(res.status).toBe(200);
  });

  it.each(Object.keys(OWN_PAGES_EXEMPT_WRITES))("does not hold the exempt %s to it", async (key) => {
    signedOut();
    const [method, route] = key.split(" ");
    const middleware = await loadMiddleware();
    for (const [, headers] of REFUSED) {
      const res = await middleware(request(route.replace(/\[[^\]]+\]/g, COMMUNITY), method, headers));
      expect(res.status, JSON.stringify(headers)).toBe(200);
    }
  });

  it("does not exempt another method on an exempt route, or a path beside one", async () => {
    signedOut();
    const middleware = await loadMiddleware();
    await expectRefused(await middleware(request("/api/payments/ipn", "DELETE", { "sec-fetch-site": "cross-site" })));
    await expectRefused(await middleware(request("/api/payments/attempts/x/refresh", "POST", { "sec-fetch-site": "cross-site" })));
  });
});

describe("middleware does not hold a bearer request to it", () => {
  const OPERATOR = tokenWith(operatorClaims());

  beforeEach(() => {
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "service-role-key-for-the-mark");
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const keys = jwksAnswer(String(input));
        if (keys) return keys;
        const user = { id: USER_ID, aud: "authenticated", role: "authenticated", app_metadata: {}, user_metadata: {}, created_at: "" };
        return new Response(JSON.stringify(user), { status: 200, headers: { "content-type": "application/json" } });
      }),
    );
  });

  it.each(REFUSED)("passes an operator client's write sent with %s on to the route", async (_name, headers) => {
    const middleware = await loadMiddleware();
    const res = await middleware(request(WRITE_ROUTE, "POST", { authorization: `Bearer ${OPERATOR}`, ...headers }));
    expect(res.status).toBe(200);
    expect(res.headers.get("x-middleware-next")).toBe("1");
  });
});
