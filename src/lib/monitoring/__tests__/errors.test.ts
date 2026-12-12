/**
 * Every DETAIL code Monitoring's migrations raise is placed: a person-facing
 * function's refusal has a typed answer in MONITORING_REFUSALS, a guard
 * trigger's or insert check's is in MONITORING_GUARD_CODES, since no API role
 * writes the tables and so no person meets one, and a worker function's is
 * in MONITORING_WORKER_CODES, since only the job's route calls them. A migration that adds a code
 * fails here until it is placed.
 */
import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { MONITORING_GUARD_CODES, MONITORING_REFUSALS, MONITORING_WORKER_CODES, monitoringRefusal } from "../errors";

const MIGRATIONS_DIR = join(process.cwd(), "supabase", "migrations");

function raisedCodes(): string[] {
  const codes = new Set<string>();
  for (const file of readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith(".sql") && f.includes("monitoring"))) {
    const sql = readFileSync(join(MIGRATIONS_DIR, file), "utf8");
    for (const match of sql.matchAll(/DETAIL\s*=\s*'(monitoring_[a-z_]+)'/g)) codes.add(match[1]);
  }
  return [...codes].sort();
}

describe("Monitoring's refusal codes", () => {
  it("places every code the migrations raise, and lists none they do not", () => {
    const placed = [...Object.keys(MONITORING_REFUSALS), ...MONITORING_GUARD_CODES, ...MONITORING_WORKER_CODES].sort();
    const codes = raisedCodes();
    expect(codes.length).toBeGreaterThan(0);
    expect(codes.filter((code) => !placed.includes(code))).toEqual([]);
    expect(placed.filter((code) => !codes.includes(code))).toEqual([]);
  });

  it("maps a refusal by its DETAIL, never by the status PostgREST put on it", () => {
    expect(monitoringRefusal({ code: "55000", details: "monitoring_disabled", message: "x" })).toMatchObject({
      ok: false,
      status: 409,
      code: "monitoring_disabled",
    });
    expect(monitoringRefusal({ code: "42501", details: "monitoring_forbidden", message: "x" })).toMatchObject({
      status: 403,
      code: "monitoring_forbidden",
    });
    expect(monitoringRefusal({ code: "22023", details: "monitoring_detector_unknown", message: "x" })).toMatchObject({
      status: 400,
      field: "detector",
    });
  });

  it("names the field a params refusal's HINT gives, and no more than the field", () => {
    expect(
      monitoringRefusal({ code: "22023", details: "monitoring_params_invalid", hint: "restoreV:order", message: "x" })
    ).toMatchObject({ status: 400, code: "monitoring_params_invalid", field: "params.restoreV" });
    expect(
      monitoringRefusal({ code: "22023", details: "monitoring_params_invalid", hint: "something else", message: "x" })
    ).toMatchObject({ field: "params" });
  });

  it("answers an error with no known DETAIL as unavailable", () => {
    expect(monitoringRefusal({ code: "57014", details: null, message: "timeout" })).toMatchObject({
      status: 503,
      code: "monitoring_unavailable",
    });
  });
});
