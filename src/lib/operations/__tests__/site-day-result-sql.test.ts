/**
 * The result schema's closed lists are the database's. `siteDayResultSchema`
 * (../site-day-result.ts) and `fn_operation_result_shape_error` /
 * `fn_operation_result` (the newest migration that defines each) say the same
 * thing twice, by hand: this reads the lists out of the migration's text and
 * compares them with the TypeScript constants, so a code added to one side
 * and not the other fails here. It needs no database. The database-backed
 * counterpart, which runs each value through the function on a real stack,
 * is in investigator/__tests__/cases.db.test.ts.
 *
 * The extraction reads the function's own text, so if the migration's way of
 * writing a list changes (an ARRAY constant, a jsonb IN list, a CASE), this
 * fails to find it, loudly, and is changed with it.
 */
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  RESULT_CATEGORIES,
  RESULT_CITATION_RE,
  RESULT_CONFIRM_BY,
  RESULT_ESCALATE_TO,
  RESULT_HYPOTHESES,
  RESULT_HYPOTHESIS_CATEGORY,
  RESULT_MAX_CITATIONS,
  RESULT_MAX_LIST,
  RESULT_OUTCOMES,
  SITE_DAY_RESULT_SCHEMA,
} from "../site-day-result";

const MIGRATIONS = path.resolve(__dirname, "../../../../supabase/migrations");

/** The text of the newest migration that creates `fn`, from its CREATE to the end of its body. */
function newestDefinition(fn: string): string {
  const files = readdirSync(MIGRATIONS).filter((f) => f.endsWith(".sql")).sort();
  for (const file of files.reverse()) {
    const text = readFileSync(path.join(MIGRATIONS, file), "utf8");
    const at = text.search(new RegExp(`CREATE OR REPLACE FUNCTION public\\.${fn}\\(`));
    if (at >= 0) {
      const end = text.indexOf("\n$$;", at);
      return text.slice(at, end);
    }
  }
  throw new Error(`no migration defines ${fn}`);
}

const SHAPE = newestDefinition("fn_operation_result_shape_error");
const RESULT = newestDefinition("fn_operation_result");

const strings = (text: string) => [...text.matchAll(/'([^']*)'/g)].map((m) => m[1]);
const arrayConstant = (name: string): string[] => {
  const m = new RegExp(`${name} CONSTANT TEXT\\[\\] := ARRAY\\[([^\\]]*)\\]`).exec(SHAPE);
  if (!m) throw new Error(`no ${name} in the shape function`);
  return strings(m[1]);
};
/** The values of `->'<key>' NOT IN ('null'::jsonb, '"x"'::jsonb, …)`: the quoted words. */
const jsonbList = (key: string): (string | null)[] => {
  const m = new RegExp(`->'${key}' NOT IN \\(([^)]*)\\)`).exec(SHAPE);
  if (!m) throw new Error(`no ${key} list in the shape function`);
  return [...m[1].matchAll(/'("?)([a-z_]+)\1'::jsonb/g)].map((x) => (x[1] === '"' ? x[2] : null));
};
const integerConstant = (name: string): number => {
  const m = new RegExp(`${name}\\s+CONSTANT INTEGER := (\\d+)`).exec(RESULT);
  if (!m) throw new Error(`no ${name} in the result function`);
  return Number(m[1]);
};

describe("site-day-result/1: the TypeScript lists are the database's", () => {
  it("finds the migration it reads", () => {
    expect(SHAPE).toContain("fn_operation_result_shape_error");
    expect(RESULT).toContain("fn_operation_result");
  });

  it("categories", () => expect([...RESULT_CATEGORIES]).toEqual(arrayConstant("c_cats")));
  it("hypothesis codes", () => expect([...RESULT_HYPOTHESES]).toEqual(arrayConstant("c_codes")));
  it("outcomes", () => expect([...RESULT_OUTCOMES]).toEqual(jsonbList("outcome")));
  it("escalation roles, and null", () =>
    expect([null, ...RESULT_ESCALATE_TO]).toEqual(jsonbList("escalateTo")));
  it("confirmation roles", () => expect([...RESULT_CONFIRM_BY]).toEqual(jsonbList("confirmBy")));

  it("the schema name", () => {
    expect(SHAPE).toContain(`'${SITE_DAY_RESULT_SCHEMA}'`);
  });

  it("the category each hypothesis code may explain", () => {
    const m = /v_text := CASE v_el->>'code'([\s\S]*?)END;/.exec(SHAPE);
    if (!m) throw new Error("no category CASE in the shape function");
    const pairs = Object.fromEntries([...m[1].matchAll(/WHEN '([a-z_]+)' THEN '([a-z_]+)'/g)].map((x) => [x[1], x[2]]));
    const fallback = /ELSE '([a-z_]+)'/.exec(m[1])?.[1];
    // The ELSE is the one code the WHENs leave out.
    const left = RESULT_HYPOTHESES.filter((code) => !(code in pairs));
    expect(left).toHaveLength(1);
    expect({ ...pairs, [left[0]]: fallback }).toEqual(RESULT_HYPOTHESIS_CATEGORY);
  });

  it("the keys of a result, a finding, a hypothesis and an unavailable entry", () => {
    const keyLists = [...SHAPE.matchAll(/k <> ALL \(ARRAY\[([^\]]*)\]\)/g)].map((m) => strings(m[1]));
    expect(keyLists).toEqual([
      ["schema", "outcome", "escalateTo", "findings", "hypotheses", "unavailable"],
      ["cat", "cites"],
      ["code", "finding", "supports", "against", "confirmBy"],
    ]);
    expect(SHAPE).toContain("WHERE k <> 'cites'");
  });

  it("the caps on a list and on a result", () => {
    expect(RESULT_MAX_LIST).toBe(integerConstant("c_max_list"));
    expect(RESULT_MAX_CITATIONS).toBe(integerConstant("c_max_cites"));
  });

  it("the citation form", () => {
    const cites = newestDefinition("fn_operation_result_cites_ok");
    const sql = /c_cite CONSTANT TEXT :=\s*'([^']*)'/.exec(cites)?.[1];
    expect(RESULT_CITATION_RE.source.replaceAll("\\/", "/").replace("(?:", "(")).toBe(sql);
  });
});
