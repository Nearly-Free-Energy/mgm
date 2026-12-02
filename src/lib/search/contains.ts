/**
 * What the contributed searches (GET /api/gui/search, #415) share: a
 * "contains" match on a record's name that a person's query cannot widen.
 *
 * The query goes to PostgREST as the value of one
 * `.regexIMatch(column, pattern)` filter (Postgres's `~*`, case-insensitive),
 * never into an `.or()` or other filter string, so it cannot add a filter.
 * In the pattern every metacharacter of Postgres's regular expressions is
 * escaped with a backslash, so the pattern is the query as literal text and
 * an unanchored match is "contains". A like or ilike filter would not do:
 * PostgREST reads `*` in its value as `%`, and no escape keeps it literal.
 */

/**
 * How many hits one search returns. The host keeps at most MAX_HITS (20,
 * src/lib/gui/host/server/search.ts) from all searches together, taking each
 * search's hits in turn; if MAX_HITS grows past this, raise it with it.
 */
export const SEARCH_LIMIT = 20;

/**
 * The pattern for `regexIMatch` that matches any name containing `q`. Each
 * escaped character is punctuation, which a backslash makes literal; a
 * backslash before a letter or digit would be an escape of its own, so none
 * is added there.
 */
export function containsRegex(q: string): string {
  return q.replace(/[\\^$.|?*+()[\]{}]/g, "\\$&");
}

/**
 * Whether `name` contains `q`, case-insensitively, for a search that matches
 * here rather than in the database. En and em dashes count as a hyphen and a
 * run of spaces as one, so a range typed with a hyphen finds the label that
 * shows an en dash.
 */
export function nameContains(name: string, q: string): boolean {
  return loose(name).includes(loose(q));
}

function loose(s: string): string {
  return s
    .toLocaleLowerCase()
    .replace(/[–—]/g, "-")
    .replace(/\s+/g, " ");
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
