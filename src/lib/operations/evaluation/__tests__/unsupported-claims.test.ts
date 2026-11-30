import { describe, expect, it } from "vitest";
import { siteDayResultSchema } from "../../site-day-result";
import { claimsOfResult, countUnsupportedClaims, unsupportedClaimsOfResult } from "../unsupported-claims";

const result = siteDayResultSchema.parse({
  schema: "site-day-result/1",
  outcome: "answered",
  escalateTo: null,
  findings: [],
  hypotheses: [],
  unavailable: [],
});

describe("the unsupported-claim counter", () => {
  it("counts what the checker does not support", () => {
    const claims = [{ text: "a", cites: ["x"] }, { text: "b", cites: [] }, { text: "c", cites: [] }];
    expect(countUnsupportedClaims(claims, (c) => c.cites.length > 0)).toBe(2);
    expect(countUnsupportedClaims([], () => false)).toBe(0);
  });

  it("is 0 for a site-day-result/1 document, which holds no claim", () => {
    expect(claimsOfResult(result)).toEqual([]);
    expect(unsupportedClaimsOfResult(result)).toBe(0);
  });

  it("stays true only while the result schema takes no free text: every string in it is a closed code or a citation", () => {
    // If the schema gains a string that is neither, this fails, and `claimsOfResult` needs a claim shape and a checker.
    const free = siteDayResultSchema.safeParse({ ...result, note: "the grid was cut" });
    expect(free.success).toBe(false);
    const finding = siteDayResultSchema.safeParse({ ...result, findings: [{ cat: "no_data", cites: ["the grid was cut"] }] });
    expect(finding.success).toBe(false);
  });
});
