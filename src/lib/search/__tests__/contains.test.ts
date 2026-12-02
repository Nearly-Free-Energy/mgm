/**
 * The match the contributed searches share (#415): the person's query is a
 * literal "contains" on a name, so LIKE's wildcards and PostgREST's `*` in it
 * match only themselves.
 */
import { describe, expect, it } from "vitest";
import { containsPattern, labelOf, nameContains, recheck, rowsOf } from "../contains";

describe("containsPattern", () => {
  it("wraps the query in % and escapes LIKE's wildcards and the escape character", () => {
    expect(containsPattern("North")).toBe("%North%");
    expect(containsPattern("50%")).toBe("%50\\%%");
    expect(containsPattern("unit_1")).toBe("%unit\\_1%");
    expect(containsPattern("a\\b")).toBe("%a\\\\b%");
    expect(containsPattern("%_\\")).toBe("%\\%\\_\\\\%");
  });

  it("sends a * as one any-character, since PostgREST reads * as %", () => {
    expect(containsPattern("a*b")).toBe("%a_b%");
    expect(containsPattern("**")).toBe("%__%");
  });

  it("passes PostgREST's filter syntax through as plain text, for the single ilike value it is", () => {
    expect(containsPattern("x,name.eq.y)")).toBe("%x,name.eq.y)%");
  });
});

describe("recheck", () => {
  const rows = [{ name: "Site a*b" }, { name: "Site axb" }, { name: "A*B north" }];
  it("keeps only the names that contain a query with a *, case-insensitively", () => {
    expect(recheck(rows, "a*b", (r) => r.name)).toEqual([{ name: "Site a*b" }, { name: "A*B north" }]);
  });
  it("keeps every row the database matched for a query without one", () => {
    expect(recheck(rows, "site", (r) => r.name)).toBe(rows);
  });
  it("matches case-insensitively", () => {
    expect(nameContains("North Site", "nORTH s")).toBe(true);
    expect(nameContains("North Site", "south")).toBe(false);
  });
});

describe("rowsOf and labelOf", () => {
  it("throws a message that carries none of the database's", () => {
    expect(() => rowsOf({ data: null, error: { message: "permission denied for table tenants" } }, "tenants")).toThrow(
      /^tenants could not be searched$/,
    );
    expect(rowsOf({ data: null, error: null }, "tenants")).toEqual([]);
  });
  it("names the parent after the record, or the record alone", () => {
    expect(labelOf("Unit 4", "North site")).toBe("Unit 4 · North site");
    expect(labelOf("Unit 4", null)).toBe("Unit 4");
  });
});
