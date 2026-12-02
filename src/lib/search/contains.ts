/**
 * What the contributed searches (GET /api/gui/search, #415) share: a
 * "contains" match on a record's name that a person's query cannot widen.
 *
 * The query goes to PostgREST as the value of one `.ilike(column, pattern)`
 * filter, never into an `.or()` or other filter string, so it cannot add a
 * filter. In the pattern, `\`, `%` and `_` are escaped with a backslash,
 * Postgres's default LIKE escape. PostgREST also reads `*` in a like or ilike
 * value as `%`, and no escape keeps it literal, so a `*` in the query is sent
 * as `_` (any one character) and the rows are checked again here with
 * `nameContains`. If PostgREST stops rewriting `*`, the recheck is only
 * redundant.
 */

/** How many hits one search returns: the host keeps at most MAX_HITS (20) from all searches together. */
export const SEARCH_LIMIT = 20;

/** The ilike pattern that matches any name containing `q`, case-insensitively. */
export function containsPattern(q: string): string {
  return `%${q.replace(/[\\%_]/g, (c) => `\\${c}`).replace(/\*/g, "_")}%`;
}

/** Whether `name` contains `q`, case-insensitively: the recheck of a query whose `*` was sent as `_`. */
export function nameContains(name: string, q: string): boolean {
  return name.toLocaleLowerCase().includes(q.toLocaleLowerCase());
}

/** Keeps the rows whose name contains `q` when the pattern was widened for a `*`; otherwise all of them, as the database matched them. */
export function recheck<T>(rows: T[], q: string, name: (row: T) => string): T[] {
  return q.includes("*") ? rows.filter((row) => nameContains(name(row), q)) : rows;
}

/** A string field of a row PostgREST returned, or null. */
export function text(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

/** An embedded to-one row (`table!inner(...)`): PostgREST answers an object, a fake may answer an array. */
export function one(value: unknown): Record<string, unknown> | null {
  const row = Array.isArray(value) ? value[0] : value;
  return row !== null && typeof row === "object" ? (row as Record<string, unknown>) : null;
}

/** The rows of a read, or a throw whose message names only `what`, never the database's message. */
export function rowsOf(read: { data: unknown; error: unknown }, what: string): Record<string, unknown>[] {
  if (read.error) throw new Error(`${what} could not be searched`);
  return Array.isArray(read.data) ? (read.data as Record<string, unknown>[]) : [];
}

/** "Name · parent", which tells apart records of the same name in different places; the name alone when the parent's is missing. */
export function labelOf(name: string, parent: string | null): string {
  return parent ? `${name} · ${parent}` : name;
}
