/**
 * Every DETAIL code Notifying's migrations raise is placed: a person-facing
 * function's refusal has a typed answer in NOTIFYING_REFUSALS, a code of
 * fn_notifying_enqueue (reached only as the owner, by a producer's worker
 * function) is in NOTIFYING_ENQUEUE_CODES, a code of the notifying-deliver
 * job's worker functions or its cron entry's (reached only by its route with
 * the service role, or by pg_cron) is in NOTIFYING_WORKER_CODES, and a guard
 * trigger's is in
 * GUARD_CODES below, since no API role writes the tables and so no person
 * meets one. A migration that adds a code fails here until it is placed.
 */
import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { NOTIFYING_ENQUEUE_CODES, NOTIFYING_REFUSALS, NOTIFYING_WORKER_CODES, notifyingRefusal } from "../errors";

const GUARD_CODES = ["notifying_subscription_immutable", "notifying_notice_immutable", "notifying_delivery_immutable", "notifying_delivery_settled", "notifying_delivery_attempts"];

const MIGRATIONS_DIR = join(process.cwd(), "supabase", "migrations");

function raisedCodes(): string[] {
  const codes = new Set<string>();
  for (const file of readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith(".sql") && f.includes("notifying"))) {
    const sql = readFileSync(join(MIGRATIONS_DIR, file), "utf8");
    for (const match of sql.matchAll(/DETAIL\s*=\s*'(notifying_[a-z_]+)'/g)) codes.add(match[1]);
  }
  return [...codes].sort();
}

describe("Notifying's refusal codes", () => {
  it("places every code the migrations raise", () => {
    const placed = new Set([...Object.keys(NOTIFYING_REFUSALS), ...NOTIFYING_ENQUEUE_CODES, ...NOTIFYING_WORKER_CODES, ...GUARD_CODES]);
    const codes = raisedCodes();
    expect(codes.length).toBeGreaterThan(0);
    expect(codes.filter((code) => !placed.has(code))).toEqual([]);
  });

  it("maps a refusal by its DETAIL, never by the status PostgREST put on it", () => {
    expect(notifyingRefusal({ code: "55000", details: "notifying_disabled", message: "x" })).toMatchObject({
      ok: false,
      status: 409,
      code: "notifying_disabled",
    });
    expect(notifyingRefusal({ code: "42501", details: "notifying_forbidden", message: "x" })).toMatchObject({
      status: 403,
      code: "notifying_forbidden",
    });
    expect(notifyingRefusal({ code: "22023", details: "notifying_topic_unknown", message: "x" })).toMatchObject({
      status: 400,
      code: "notifying_topic_unknown",
      field: "topic",
    });
  });

  it("answers an error with no known DETAIL as unavailable", () => {
    expect(notifyingRefusal({ code: "57014", details: null, message: "timeout" })).toMatchObject({
      status: 503,
      code: "notifying_unavailable",
    });
  });
});
