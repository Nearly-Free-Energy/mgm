import { describe, expect, it } from "vitest";
import { z } from "zod";
import { RESULT_CITATION_RE, siteDayResultSchema } from "../../site-day-result";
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

  it("walks the result schema: every string in it is a closed list, a constant or the citation pattern, and every object is closed", () => {
    // The structural claim of unsupported-claims.ts, proven over the schema itself rather than asserted in a
    // comment: a string with no enum, const or pattern (free text), or an object that takes extra keys, fails here.
    const schema = z.toJSONSchema(siteDayResultSchema) as unknown;
    const strings: string[] = [];
    const open: string[] = [];
    const walk = (node: unknown, at: string): void => {
      if (Array.isArray(node)) return node.forEach((item, i) => walk(item, `${at}[${i}]`));
      if (typeof node !== "object" || node === null) return;
      const n = node as Record<string, unknown>;
      if (n.type === "string") strings.push(n.enum || n.const !== undefined ? `${at} closed` : n.pattern === RESULT_CITATION_RE.source ? `${at} citation` : `${at} FREE`);
      if (n.type === "object" && n.additionalProperties !== false) open.push(at);
      for (const [key, child] of Object.entries(n)) walk(child, `${at}/${key}`);
    };
    walk(schema, "");
    expect(strings.length).toBeGreaterThan(0);
    expect(strings.filter((s) => s.endsWith("FREE")), "a free-text string leaf").toEqual([]);
    expect(open, "an object that takes extra keys").toEqual([]);
    // The only pattern is the citation shape (an evidence id and a pointer): `strings` calls nothing else a pattern.
    expect(strings.some((s) => s.endsWith("citation"))).toBe(true);
  });

  it("stays true only while the result schema takes no free text: every string in it is a closed code or a citation", () => {
    // If the schema gains a string that is neither, this fails, and `claimsOfResult` needs a claim shape and a checker.
    const free = siteDayResultSchema.safeParse({ ...result, note: "the grid was cut" });
    expect(free.success).toBe(false);
    const finding = siteDayResultSchema.safeParse({ ...result, findings: [{ cat: "no_data", cites: ["the grid was cut"] }] });
    expect(finding.success).toBe(false);
  });
});
