/**
 * Middleware's public paths from WORKER_ROUTES (RFC #398 § 5): a listed
 * worker route reaches its handler with no session, where the scheduler's
 * secret is checked; a bearer header on it is read as a client token and
 * refused, as on any path, which is why the scheduler sends its own header.
 *
 * The list is replaced with one test route, released here too, as a job's
 * route is, so the matching is tested apart from the real routes.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const WORKER_PATH = "/api/workers/example-job";

vi.mock("@/lib/runtime/worker-routes", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/runtime/worker-routes")>();
  const routes = Object.freeze([Object.freeze({ method: "POST" as const, path: WORKER_PATH, job: "example-job" })]);
  return { ...actual, WORKER_ROUTES: routes, isWorkerRoute: (pathname: string) => actual.isWorkerRoute(pathname, routes) };
});
vi.mock("@/lib/mgm/released-routes", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/mgm/released-routes")>();
  return { ...actual, isReleasedRoute: (pathname: string) => pathname === WORKER_PATH || actual.isReleasedRoute(pathname) };
});

const getClaims = vi.fn();
vi.mock("@supabase/ssr", () => ({
  createServerClient: () => ({ auth: { getClaims } }),
}));

beforeEach(() => {
  getClaims.mockResolvedValue({ data: null, error: null });
  vi.stubEnv("MGM_PUBLIC_SUPABASE_URL", "http://localhost:54321");
  vi.stubEnv("MGM_PUBLIC_SUPABASE_ANON_KEY", "sb_publishable_test");
});

afterEach(() => {
  vi.unstubAllEnvs();
});

async function run(pathname: string, init: { method?: string; headers?: Record<string, string> } = {}) {
  vi.resetModules();
  const { middleware } = await import("../../middleware");
  return middleware(new NextRequest(`http://localhost${pathname}`, { method: init.method ?? "POST", headers: init.headers }));
}

describe("middleware and the worker routes", () => {
  it("passes a listed worker route on with no session, as pg_cron sends it", async () => {
    const res = await run(WORKER_PATH, { headers: { "x-mgm-scheduler-secret": "anything" } });
    expect(res.status).toBe(200);
    expect(res.headers.get("location")).toBeNull();
  });

  it("refuses a bearer header on it before the route runs", async () => {
    const res = await run(WORKER_PATH, { headers: { authorization: "Bearer scheduler-secret" } });
    expect(res.status).not.toBe(200);
    expect(["unauthenticated", "client_tokens_unavailable", "client_tokens_off", "auth_unavailable"]).toContain((await res.json()).code);
  });

  it("matches the listed path only", async () => {
    expect((await run(`${WORKER_PATH}/x`)).status).toBe(404);
    expect((await run("/api/workers/other-job")).status).toBe(404);
    // A released path that is not a worker route still needs a session.
    expect((await run("/api/communities")).status).toBe(401);
  });
});
