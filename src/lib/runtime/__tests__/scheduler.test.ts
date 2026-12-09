/**
 * The scheduler's header secret (../scheduler.ts, RFC #398 § 5): a worker
 * route's first step, checked as the payments worker checks its own.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

vi.mock("@/lib/security/constant-time", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/security/constant-time")>();
  return { ...actual, secretMatches: vi.fn(actual.secretMatches) };
});

import { secretMatches } from "@/lib/security/constant-time";
import { SCHEDULER_SECRET_ENV, SCHEDULER_SECRET_HEADER, schedulerRefusal } from "../scheduler";

const URL = "https://mgm.test/api/workers/example-job";
const SECRET = "test-scheduler-secret";

const post = (headers: Record<string, string> = {}, url = URL) => new NextRequest(url, { method: "POST", headers });

async function refusal(request: NextRequest) {
  const res = schedulerRefusal(request);
  return res === null ? null : { status: res.status, body: await res.json() };
}

beforeEach(() => vi.clearAllMocks());
afterEach(() => vi.unstubAllEnvs());

describe("schedulerRefusal", () => {
  it("uses its own header and setting, not the payments worker's or a bearer token", () => {
    expect(SCHEDULER_SECRET_HEADER).toBe("x-mgm-scheduler-secret");
    expect(SCHEDULER_SECRET_ENV).toBe("MGM_SCHEDULER_SECRET");
  });

  it("fails closed while the secret is unset or blank, whatever is sent", async () => {
    for (const value of ["", "   \n"]) {
      vi.stubEnv(SCHEDULER_SECRET_ENV, value);
      for (const header of [undefined, "", value]) {
        const headers: Record<string, string> = header === undefined ? {} : { [SCHEDULER_SECRET_HEADER]: header };
        expect(await refusal(post(headers)), JSON.stringify(value)).toEqual({
          status: 503,
          body: { error: "The scheduler is not configured for this installation.", code: "scheduler_not_configured" },
        });
      }
    }
  });

  it("refuses a missing, wrong, shorter or longer header with 403", async () => {
    vi.stubEnv(SCHEDULER_SECRET_ENV, SECRET);
    const forbidden = { status: 403, body: { error: "Forbidden", code: "scheduler_refused" } };
    expect(await refusal(post())).toEqual(forbidden);
    for (const header of ["wrong", `${SECRET}-and-more`, SECRET.slice(0, -1), `${SECRET.slice(0, -1)}T`, ""]) {
      expect(await refusal(post({ [SCHEDULER_SECRET_HEADER]: header })), header).toEqual(forbidden);
    }
  });

  it("does not take the secret from a bearer header, the payments worker's header or the query string", async () => {
    vi.stubEnv(SCHEDULER_SECRET_ENV, SECRET);
    expect((await refusal(post({ authorization: `Bearer ${SECRET}` })))?.status).toBe(403);
    expect((await refusal(post({ "x-payments-worker-secret": SECRET })))?.status).toBe(403);
    expect((await refusal(post({}, `${URL}?secret=${SECRET}`)))?.status).toBe(403);
  });

  it("lets the scheduler's request through, with the setting's surrounding whitespace trimmed", async () => {
    vi.stubEnv(SCHEDULER_SECRET_ENV, `  ${SECRET}\n`);
    expect(await refusal(post({ [SCHEDULER_SECRET_HEADER]: SECRET }))).toBeNull();
  });

  it("compares in constant time", async () => {
    vi.stubEnv(SCHEDULER_SECRET_ENV, SECRET);
    for (const header of [`${SECRET}-and-more`, "x", SECRET]) {
      schedulerRefusal(post({ [SCHEDULER_SECRET_HEADER]: header }));
      expect(vi.mocked(secretMatches)).toHaveBeenLastCalledWith(SECRET, header);
    }
    expect(vi.mocked(secretMatches)).toHaveBeenCalledTimes(3);
  });
});
