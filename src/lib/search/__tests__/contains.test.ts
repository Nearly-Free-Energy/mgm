/**
 * The match the contributed searches share (#415): the person's query is a
 * literal "contains" on a name, so LIKE's wildcards and PostgREST's `*` in it
 * match only themselves.
 */
import { describe, expect, it } from "vitest";
import { containsRegex, labelOf, nameContains, rowsOf } from "../contains";

describe("containsRegex", () => {
  it("leaves a query without metacharacters as it is, LIKE's wildcards included", () => {
    expect(containsRegex("North")).toBe("North");
    expect(containsRegex("50%")).toBe("50%");
    expect(containsRegex("unit_1")).toBe("unit_1");
  });

  it("escapes every metacharacter of Postgres's regular expressions, * among them", () => {
    expect(containsRegex("a*b")).toBe("a\\*b");
    expect(containsRegex("a\\b")).toBe("a\\\\b");
    expect(containsRegex("^$.|?*+()[]{}")).toBe("\\^\\$\\.\\|\\?\\*\\+\\(\\)\\[\\]\\{\\}");
    // The director that would make the rest a literal or change the flavour, and an embedded option, cannot form.
    expect(containsRegex("***:x")).toBe("\\*\\*\\*:x");
    expect(containsRegex("(?x)a")).toBe("\\(\\?x\\)a");
  });

  it("adds no backslash before a letter or digit, where it would start an escape", () => {
    expect(containsRegex("d1 w")).toBe("d1 w");
  });

  it("matches as a literal contains under JavaScript's regular expressions too", () => {
    for (const q of ["a*b", "^x$", "(.+)", "[ab]", "{2}", "a|b", "\\d"]) {
      expect(new RegExp(containsRegex(q), "i").test(`Site ${q} north`), q).toBe(true);
      expect(new RegExp(containsRegex(q), "i").test("Site axb ab d"), q).toBe(false);
    }
  });

  it("passes PostgREST's filter syntax through as plain text, for the single filter value it is", () => {
    expect(containsRegex("x,name.eq.y)")).toBe("x,name\\.eq\\.y\\)");
  });
});

describe("nameContains", () => {
  it("matches case-insensitively", () => {
    expect(nameContains("North Site", "nORTH s")).toBe(true);
    expect(nameContains("North Site", "south")).toBe(false);
  });
  it("reads an en or em dash as a hyphen and a run of spaces as one", () => {
    expect(nameContains("1 Oct 2026 \u2013 31 Oct 2026", "1 oct 2026 - 31 oct")).toBe(true);
    expect(nameContains("1 Oct 2026 \u2014 31 Oct 2026", "2026  -  31")).toBe(true);
    expect(nameContains("1 Oct 2026 - 31 Oct 2026", "2026 \u2013 31")).toBe(true);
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
