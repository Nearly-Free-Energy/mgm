import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import * as path from "node:path";
import {
  MAPPED_REFUSAL_CODES,
  OPERATIONS_DISABLED_MESSAGE,
  fromDatabaseRefusal,
  operationsUnavailable,
  refusal,
} from "../errors";

const MIGRATIONS = path.resolve(__dirname, "../../../../supabase/migrations");
const WRITE_MIGRATIONS = [
  "20261126190000_operation_records.sql",
  "20261126200000_operation_capture.sql",
  "20261126210000_operation_result.sql",
  "20261130120000_operation_agent_runs.sql",
];

/**
 * Raised by the guard triggers, which sit under the write functions: a
 * function that is correct never reaches them, so one that does is a defect,
 * answered as an unknown refusal (the investigation is unchanged).
 */
const GUARD_ONLY = [
  "operation_immutable",
  "operation_transition_refused",
  "operation_evidence_immutable",
  "operation_agent_run_immutable",
  "operation_agent_run_transition_refused",
];

describe("the codes the write functions raise", () => {
  it("are every one mapped (a migration that adds a code fails here until it is)", () => {
    const raised = new Set<string>();
    for (const file of WRITE_MIGRATIONS) {
      const sql = readFileSync(path.join(MIGRATIONS, file), "utf8");
      for (const match of sql.matchAll(/DETAIL = '([a-z_]+)'/g)) raised.add(match[1]);
    }
    expect([...raised].sort().length).toBeGreaterThan(15);
    const unmapped = [...raised].filter((code) => !MAPPED_REFUSAL_CODES.includes(code) && !GUARD_ONLY.includes(code));
    expect(unmapped).toEqual([]);
    // And nothing mapped that no function raises.
    expect(MAPPED_REFUSAL_CODES.filter((code) => !raised.has(code))).toEqual([]);
  });
});

describe("fromDatabaseRefusal", () => {
  it.each([
    ["operations_unauthenticated", "42501", 401],
    ["operation_request_invalid", "22023", 400],
    ["operations_forbidden", "42501", 403],
    ["operations_disabled", "55000", 409],
    ["operation_not_running", "55000", 409],
    ["operation_read_captured", "55000", 409],
    ["operation_capture_limit", "55000", 409],
    ["evidence_shape_invalid", "22023", 500],
    ["window_zone_stale", "22023", 409],
    ["window_zone_unrecognised", "22023", 500],
    ["window_not_closed", "22023", 422],
    ["window_too_early", "22023", 422],
    ["operation_running_limit", "55000", 409],
    ["result_evidence_missing", "55000", 409],
    ["result_too_large", "54000", 422],
    ["result_shape_invalid", "22023", 422],
    ["result_citation_invalid", "22023", 422],
    ["evidence_budget_full", "53400", 409],
    ["agent_run_exists", "55000", 409],
    ["agent_run_cap_reached", "54000", 409],
    ["agent_run_not_running", "55000", 409],
  ])("maps %s (SQLSTATE %s) by its DETAIL to a stable code and status %i", (detail, sqlstate, status) => {
    expect(fromDatabaseRefusal({ code: sqlstate, details: detail, message: `${detail}: text` })).toMatchObject({
      ok: false,
      status,
      code: detail,
    });
  });

  it("never reads the budget, size and state refusals as a server fault", () => {
    // PostgREST answers these with HTTP 503 (class 53), 500 (class 54) and
    // 500 (class 55); the mapping is by DETAIL, so none is a 5xx here that
    // is not MGM's own defect, and none is operations_unavailable.
    for (const [sqlstate, detail] of [
      ["53400", "evidence_budget_full"],
      ["54000", "result_too_large"],
      ["55000", "operation_not_running"],
      ["55000", "operations_disabled"],
      ["55000", "operation_running_limit"],
      ["55000", "result_evidence_missing"],
    ] as const) {
      const failure = fromDatabaseRefusal({ code: sqlstate, details: detail, message: `${detail}: x` });
      expect(failure.status, detail).toBeLessThan(500);
      expect(failure.code, detail).not.toBe("operations_unavailable");
    }
  });

  it("names the failed check of a shape or citation refusal as the reason", () => {
    expect(
      fromDatabaseRefusal({ code: "22023", details: "result_shape_invalid", message: "result_shape_invalid: outcome_limited" })
    ).toMatchObject({ code: "result_shape_invalid", reason: "outcome_limited" });
    expect(
      fromDatabaseRefusal({ code: "22023", details: "evidence_shape_invalid", message: "evidence_shape_invalid: window_t0" })
    ).toMatchObject({ code: "evidence_shape_invalid", reason: "window_t0" });
    expect(
      fromDatabaseRefusal({ code: "22023", details: "result_citation_invalid", message: "result_citation_invalid: citation_pointer" })
    ).toMatchObject({ reason: "citation_pointer" });
    // Free text is never taken for a check.
    expect(
      fromDatabaseRefusal({ code: "22023", details: "result_shape_invalid", message: "result_shape_invalid: Not a check!" })
    ).not.toHaveProperty("reason");
  });

  it("reads a code from the message when a layer dropped the DETAIL, for a known code only", () => {
    expect(fromDatabaseRefusal({ code: "55000", message: "operations_disabled: investigations are turned off" })).toMatchObject({
      status: 409,
      code: "operations_disabled",
    });
    expect(fromDatabaseRefusal({ code: "55000", message: "some_other_thing: text" })).toMatchObject({
      code: "operations_unavailable",
    });
  });

  it("answers a held lock as busy, not as a fault", () => {
    expect(fromDatabaseRefusal({ code: "55P03", message: "canceling statement due to lock timeout" })).toMatchObject({
      status: 409,
      code: "operation_busy",
    });
  });

  it("answers an unknown DETAIL from a refusing class as a refusal, not an outage", () => {
    expect(fromDatabaseRefusal({ code: "55000", details: "a_new_code", message: "a_new_code: x" })).toMatchObject({
      status: 409,
      code: "operations_refused",
      reason: "a_new_code",
    });
    expect(fromDatabaseRefusal({ code: "22023", details: "a_new_code", message: "a_new_code: x" })).toMatchObject({
      status: 422,
      code: "operations_refused",
    });
    expect(fromDatabaseRefusal({ code: "54000", details: "a_new_code", message: "x" })).toMatchObject({ status: 409 });
    expect(fromDatabaseRefusal({ code: "53400", details: "a_new_code", message: "x" })).toMatchObject({ status: 409 });
  });

  it("answers an error with no refusal code as unavailable: 503 when transient, 500 otherwise", () => {
    expect(fromDatabaseRefusal({ message: "TypeError: fetch failed" })).toMatchObject({ status: 503, code: "operations_unavailable" });
    expect(fromDatabaseRefusal({ code: "57014", message: "statement timeout" })).toMatchObject({ status: 503 });
    expect(fromDatabaseRefusal({ code: "XX000", message: "internal error" })).toMatchObject({ status: 500, code: "operations_unavailable" });
    expect(operationsUnavailable()).toMatchObject({ status: 503 });
  });

  it("carries no database message text", () => {
    const failure = fromDatabaseRefusal({ code: "55000", details: "operation_not_running", message: "operation_not_running: the investigation is already failed" });
    expect(failure.message).not.toContain("already failed");
  });
});

describe("refusal", () => {
  it("answers the gate's copy for a disabled plugin", () => {
    expect(refusal("operations_disabled").message).toBe(OPERATIONS_DISABLED_MESSAGE);
  });

  it("refuses a code it does not know", () => {
    expect(() => refusal("nope")).toThrow();
  });
});
