/**
 * Every write handler is held to MGM's own pages by middleware or listed,
 * with its reason, in OWN_PAGES_EXEMPT_WRITES (../cross-site.ts, #374):
 * - each POST, PUT, PATCH and DELETE handler a route file under
 *   src/app/api exports is reached by middleware (its matcher matches the
 *   route), and middleware holds it to MGM's own pages unless an exemption
 *   names it; a released one is refused end to end, an exempt one passed on;
 * - every exemption names a write handler that a route file still exports,
 *   with a reason that says what would make it wrong;
 * - a write handler outside src/app/api, which the check does not cover, is
 *   listed in OUTSIDE_API below with its reason.
 */
import { readdirSync, readFileSync } from "node:fs";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { unstable_doesMiddlewareMatch } from "next/experimental/testing/server";
import { isReleasedRoute } from "@/lib/mgm/released-routes";
import { apiRouteFiles, exemptionKey, exportedWriteMethods } from "@/lib/runtime/__tests__/route-rules";
import { CHECKED_METHODS, OWN_PAGES_EXEMPT_WRITES, ownPagesOnly } from "../cross-site";

vi.mock("@supabase/ssr", () => ({
  createServerClient: () => ({
    auth: { getClaims: async () => ({ data: { claims: { sub: "u1" } }, error: null }), getUser: vi.fn() },
  }),
}));

const APP = path.resolve(__dirname, "..", "..", "..", "app");
const ID = "550e8400-e29b-41d4-a716-446655440010";

/**
 * Write handlers outside src/app/api, keyed as the exemptions are. The check
 * covers /api only; a page's form posts are Next.js's own. Wrong once one of
 * these reads a session or writes anything: then it moves under /api or the
 * check widens to it.
 */
const OUTSIDE_API: Readonly<Record<string, string>> = {
  "POST /payment/callback":
    "The receipt page the payment provider may send a tenant back to with a POST: it answers the plain pending page, reads no session and writes nothing. Wrong once it reads a session or writes.",
};

/** A route as a request path, each bracket filled with an id. */
const concrete = (route: string) => route.replace(/\[[^\]]+\]/g, ID);

/** Each write handler under src/app/api: its key, method and request path. */
const handlers = apiRouteFiles().flatMap(({ route, text }) =>
  [...exportedWriteMethods(text)].map((method) => ({ key: exemptionKey(method, route), method, route, url: concrete(route) })),
);

/** Every route.ts under src/app outside src/app/api and `__tests__` folders. */
function otherRouteFiles(dir = APP): { route: string; text: string }[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === "__tests__" || full === path.join(APP, "api")) return [];
      return otherRouteFiles(full);
    }
    if (entry.name !== "route.ts") return [];
    const route = `/${path.relative(APP, dir).split(path.sep).join("/")}`;
    return [{ route, text: readFileSync(full, "utf8") }];
  });
}

beforeEach(() => {
  vi.stubEnv("MGM_PUBLIC_SUPABASE_URL", "http://localhost:54321");
  vi.stubEnv("MGM_PUBLIC_SUPABASE_ANON_KEY", "sb_publishable_test");
});
afterEach(() => vi.unstubAllEnvs());

describe("every write handler under src/app/api", () => {
  it("is found", () => {
    // Not vacuous: the walk finds the route files' handlers.
    expect(handlers.length).toBeGreaterThan(40);
    expect(handlers.map((h) => h.key)).toEqual(expect.arrayContaining(["POST /api/communities/[id]/invoice-logo"]));
  });

  it("is reached by middleware", async () => {
    vi.resetModules();
    const { config } = await import("../../../middleware");
    for (const { key, url } of handlers) expect(unstable_doesMiddlewareMatch({ config, url }), key).toBe(true);
  });

  it("is held to MGM's own pages unless an exemption names it", () => {
    for (const { key, method, url } of handlers) {
      expect(ownPagesOnly(method, url), key).toBe(!Object.hasOwn(OWN_PAGES_EXEMPT_WRITES, key));
    }
  });

  it("is refused from another site's page by middleware when released, unless exempt", async () => {
    vi.resetModules();
    const { middleware } = await import("../../../middleware");
    let released = 0;
    for (const { key, method, url } of handlers) {
      if (!isReleasedRoute(url)) continue;
      released += 1;
      const res = await middleware(new NextRequest(`http://localhost${url}`, { method, headers: { "sec-fetch-site": "cross-site" } }));
      if (Object.hasOwn(OWN_PAGES_EXEMPT_WRITES, key)) expect(res.status, key).not.toBe(403);
      else {
        expect(res.status, key).toBe(403);
        expect((await res.json()).code, key).toBe("cross_site_request");
      }
    }
    expect(released).toBeGreaterThan(30);
  });
});

describe("OWN_PAGES_EXEMPT_WRITES", () => {
  it("names only write handlers a route file still exports", () => {
    const exported = new Set(handlers.map((h) => h.key));
    for (const key of Object.keys(OWN_PAGES_EXEMPT_WRITES)) {
      expect(CHECKED_METHODS.has(key.split(" ")[0]), key).toBe(true);
      expect(exported.has(key), `${key} names no handler under src/app/api`).toBe(true);
    }
  });

  it("gives each exemption a reason that says what would make it wrong", () => {
    for (const [key, reason] of Object.entries(OWN_PAGES_EXEMPT_WRITES)) expect(reason, key).toMatch(/Wrong once /);
  });
});

describe("write handlers outside src/app/api", () => {
  it("are each listed with a reason, and every listed one still exists", () => {
    const found = otherRouteFiles().flatMap(({ route, text }) => [...exportedWriteMethods(text)].map((m) => exemptionKey(m, route)));
    expect(found.sort()).toEqual(Object.keys(OUTSIDE_API).sort());
    for (const [key, reason] of Object.entries(OUTSIDE_API)) expect(reason, key).toMatch(/Wrong once /);
  });
});
