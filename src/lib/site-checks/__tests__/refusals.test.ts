/** The answers the routes give for the database functions' refusals. */
import { readFileSync } from "node:fs";
import * as path from "node:path";
import { describe, expect, it } from "vitest";
import { DISABLED_MESSAGES } from "@/lib/runtime/disabled-messages";
import { SITE_CHECKS_DISABLED_MESSAGE, refusalBody, refusalOf } from "../refusals";

const MIGRATIONS = ["20261221100000_site_checks_records.sql", "20261221110000_site_checks_photos.sql"].map((f) =>
  readFileSync(path.resolve(__dirname, "../../../../supabase/migrations", f), "utf8"),
);

describe("refusalOf", () => {
  it("answers every code the functions raise, none with the fallback", () => {
    const codes = new Set(MIGRATIONS.flatMap((sql) => [...sql.matchAll(/DETAIL = '([a-z_]+)'/g)].map((m) => m[1])));
    expect(codes.size).toBeGreaterThan(10);
    for (const code of codes) expect(refusalOf({ details: code }).code, code).toBe(code);
  });

  it("maps by the DETAIL, not the message or PostgREST's status", () => {
    expect(refusalOf({ details: "site_checks_disabled", message: "anything" })).toMatchObject({ status: 409, message: SITE_CHECKS_DISABLED_MESSAGE });
    expect(refusalOf({ details: "site_checks_no_reading" })).toMatchObject({ status: 400, field: "reading" });
  });

  it("uses the function's own words where the code has none", () => {
    expect(refusalOf({ details: "site_checks_lines_open", message: "site_checks_lines_open: 3 line(s) are still open" })).toEqual({
      status: 409,
      code: "site_checks_lines_open",
      message: "3 line(s) are still open.",
    });
  });

  it("answers an unknown error as unavailable", () => {
    expect(refusalOf({ details: "boom" })).toMatchObject({ status: 500, code: "site_checks_unavailable" });
    expect(refusalOf(null)).toMatchObject({ status: 500, code: "site_checks_unavailable" });
  });

  it("keeps the gate's copy and its own the same", () => {
    expect(DISABLED_MESSAGES["site-checks"]).toBe(SITE_CHECKS_DISABLED_MESSAGE);
  });

  it("gives the body the other plugins' routes give", () => {
    expect(refusalBody({ status: 400, code: "c", message: "m", field: "f" })).toEqual({ error: "m", code: "c", field: "f" });
    expect(refusalBody({ status: 400, code: "c", message: "m" })).toEqual({ error: "m", code: "c" });
  });
});
