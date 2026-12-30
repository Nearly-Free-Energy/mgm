/**
 * Every DETAIL code the ERPNext migrations raise has a typed answer in
 * ERPNEXT_REFUSALS, so a refusal is mapped by its DETAIL and never by the
 * status PostgREST put on it, or is one of the job's own database codes
 * (SYNC_DATABASE_CODES, which no person sees). A migration that adds a code
 * fails here until it is placed.
 */
import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { DISABLED_MESSAGES } from "@/lib/runtime/disabled-messages";
import {
  ERPNEXT_DISABLED_MESSAGE,
  ERPNEXT_REFUSALS,
  ERPNEXT_TEST_UNAVAILABLE_MESSAGE,
  erpnextRefusal,
  erpnextTestUnavailable,
} from "../refusals";
import { SYNC_DATABASE_CODES } from "../sync-codes";

const MIGRATIONS_DIR = join(process.cwd(), "supabase", "migrations");

function raisedCodes(): string[] {
  const codes = new Set<string>();
  for (const file of readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith(".sql") && f.includes("erpnext"))) {
    const sql = readFileSync(join(MIGRATIONS_DIR, file), "utf8");
    for (const match of sql.matchAll(/DETAIL\s*=\s*'(erpnext_[a-z_]+)'/g)) codes.add(match[1]);
    // A code fn_erpnext_mapping_name raises is its third argument (20261214120000).
    for (const match of sql.matchAll(/fn_erpnext_mapping_name\([^;]*?'(erpnext_[a-z_]+)'\)/g)) codes.add(match[1]);
  }
  return [...codes].sort();
}

describe("ERPNext's refusal codes", () => {
  it("places every code the migrations raise", () => {
    const codes = raisedCodes();
    expect(codes.length).toBeGreaterThan(0);
    // The mapping's names, raised through fn_erpnext_mapping_name, are read too.
    expect(codes).toEqual(expect.arrayContaining(["erpnext_invalid_receivable_account", "erpnext_invalid_territory"]));
    const job = new Set<string>(SYNC_DATABASE_CODES);
    expect(codes.filter((code) => !Object.hasOwn(ERPNEXT_REFUSALS, code) && !job.has(code))).toEqual([]);
    // Each of the job's codes is raised, and none is also a person's refusal.
    expect([...job].filter((code) => !codes.includes(code))).toEqual([]);
    expect([...job].filter((code) => Object.hasOwn(ERPNEXT_REFUSALS, code))).toEqual([]);
  });

  it("repeats the gate's copy for a disabled plugin", () => {
    expect(ERPNEXT_DISABLED_MESSAGE).toBe(DISABLED_MESSAGES.erpnext);
  });

  it("maps a refusal by its DETAIL, never by the status PostgREST put on it", () => {
    expect(erpnextRefusal({ code: "55000", details: "erpnext_disabled", message: "x" })).toMatchObject({
      ok: false,
      status: 409,
      code: "erpnext_disabled",
    });
    expect(erpnextRefusal({ code: "22023", details: "erpnext_invalid_base_url", message: "x" })).toMatchObject({
      status: 400,
      code: "erpnext_invalid_base_url",
      field: "base_url",
    });
    // The selection form's refusals name its field.
    expect(erpnextRefusal({ code: "22023", details: "erpnext_cutover_required", message: "x" })).toMatchObject({
      status: 400,
      field: "cutover_date",
    });
    expect(erpnextRefusal({ code: "22023", details: "erpnext_invoices_need_customers", message: "x" })).toMatchObject({
      field: "customers_mode",
    });
    expect(erpnextRefusal({ code: "23514", details: "erpnext_connection_in_use", message: "x" })).toMatchObject({
      status: 409,
      code: "erpnext_connection_in_use",
    });
  });

  it("answers a test stopped by something unexpected with a fixed 503, under a code no migration raises", () => {
    expect(erpnextTestUnavailable()).toEqual({
      ok: false,
      status: 503,
      code: "erpnext_test_unavailable",
      message: ERPNEXT_TEST_UNAVAILABLE_MESSAGE,
    });
    expect(raisedCodes()).not.toContain("erpnext_test_unavailable");
    expect(Object.hasOwn(ERPNEXT_REFUSALS, "erpnext_test_unavailable")).toBe(false);
  });

  it("answers an error with no known DETAIL as unavailable, without the database's words", () => {
    const refused = erpnextRefusal({ code: "57014", details: null, message: "canceling statement due to timeout" });
    expect(refused).toMatchObject({ status: 503, code: "erpnext_unavailable" });
    expect(refused.message).not.toContain("canceling");
  });
});
