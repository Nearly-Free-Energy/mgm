/**
 * The database's check of a stored trace mirrors trace.ts (#133 A3-9). The
 * check is `fn_operation_agent_run_trace_shape_error` in
 * supabase/migrations/20261130120000_operation_agent_runs.sql, a pure SQL
 * function that holds the closed lists in the database. Nothing else ties its
 * lists to the schema this module owns, so this reads the newest migration
 * that defines it and compares: a kind, a code or a pattern added to
 * `traceEventSchema` and not to the migration fails here, instead of a run's
 * finish being recorded as an error with an empty trace in production.
 *
 * It reads the migration file only. If the function is re-issued by a later
 * migration, this reads that one (the newest that defines it).
 */
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { BUDGET_KINDS } from "../budgets";
import { READ_REFUSALS } from "../ports";
import { EVIDENCE_POINTER_RE, TOOL_ID_RE, TOOL_REFUSALS, TRACE_MAX_POINTERS, traceEventSchema } from "../trace";

const FUNCTION = "fn_operation_agent_run_trace_shape_error";
const MIGRATIONS = path.resolve(__dirname, "../../../../../supabase/migrations");

function newestDefinition(): string {
  const files = readdirSync(MIGRATIONS)
    .filter((name) => name.endsWith(".sql"))
    .sort();
  for (const name of files.reverse()) {
    const text = readFileSync(path.join(MIGRATIONS, name), "utf8");
    const start = text.indexOf(`CREATE OR REPLACE FUNCTION public.${FUNCTION}(`);
    if (start >= 0) return text.slice(start, text.indexOf("$$;", text.indexOf("$$", start) + 2));
  }
  throw new Error(`no migration defines ${FUNCTION}`);
}

/** The strings of one `c_name ... := ARRAY[ ... ];` or `:= '...';` constant of the function. */
function constant(body: string, name: string): string {
  const match = new RegExp(`${name}\\s+CONSTANT\\s+\\w+(?:\\[\\])?\\s*:=\\s*([^;]+);`).exec(body);
  if (!match) throw new Error(`constant ${name} not found`);
  return match[1];
}

function list(body: string, name: string): string[] {
  return [...constant(body, name).matchAll(/'([^']*)'/g)].map((m) => m[1]);
}

/** A single-quoted SQL string constant, unquoted (no escaped quotes in these patterns). */
function pattern(body: string, name: string): string {
  const match = /'([^']*)'/.exec(constant(body, name));
  if (!match) throw new Error(`pattern ${name} not found`);
  return match[1];
}

describe("the database's trace check mirrors trace.ts", () => {
  const body = newestDefinition();
  const kinds = traceEventSchema.options.map((option) => option.shape.kind.value as string);

  it("holds the same event kinds, the step-only ones among them", () => {
    expect(list(body, "c_kinds").sort()).toEqual([...kinds].sort());
    const stepOnly = traceEventSchema.options
      .filter((option) => Object.keys(option.shape).sort().join() === "kind,step")
      .map((option) => option.shape.kind.value as string);
    expect(list(body, "c_step_kinds").sort()).toEqual(stepOnly.sort());
  });

  it("holds the same closed code lists", () => {
    expect(list(body, "c_reasons").sort()).toEqual([...TOOL_REFUSALS].sort());
    expect(list(body, "c_codes").sort()).toEqual([...READ_REFUSALS].sort());
    expect(list(body, "c_budgets").sort()).toEqual([...BUDGET_KINDS].sort());
  });

  it("holds the same patterns and the pointer cap", () => {
    expect(pattern(body, "c_tool")).toBe(TOOL_ID_RE.source);
    // The database writes groups as capturing ones and a slash unescaped; compare with those normalised.
    const plain = (source: string) => source.replaceAll("(?:", "(").replaceAll("\\/", "/");
    expect(plain(pattern(body, "c_pointer"))).toBe(plain(EVIDENCE_POINTER_RE.source));
    expect(Number(/\d+/.exec(constant(body, "c_max_pointers"))?.[0])).toBe(TRACE_MAX_POINTERS);
  });

  it("holds the field names each kind has", () => {
    // Every key an event may carry, by kind, is spelled in the function's v_want arms.
    for (const option of traceEventSchema.options) {
      for (const key of Object.keys(option.shape)) {
        expect(body, `${option.shape.kind.value}.${key}`).toContain(`'${key}'`);
      }
    }
  });
});
