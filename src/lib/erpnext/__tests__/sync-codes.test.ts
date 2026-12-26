/**
 * The erpnext-sync job's closed codes (./sync-codes.ts) are the database's:
 * the newest migration that defines each list holds the same codes, so a
 * code added on one side fails here until the other has it (migration
 * 20261215100000 header item 2).
 */
import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { ERPNEXT_ERROR_MESSAGES } from "../errors";
import {
  BLOCKED_CODES,
  HELD_CODES,
  ORGANIZATION_CODES,
  POSTING_CODES,
  RETRY_CODES,
  SKIPPED_CODES,
  SYNC_STATE_CODES,
  TRANSIENT_CODES,
} from "../sync-codes";
import { isTransient } from "../errors";

const MIGRATIONS_DIR = join(process.cwd(), "supabase", "migrations");

/** The newest migration whose text matches `marker`, as text. */
function newest(marker: RegExp): string {
  const files = readdirSync(MIGRATIONS_DIR)
    .filter((f) => f.endsWith(".sql"))
    .sort()
    .reverse();
  for (const file of files) {
    const sql = readFileSync(join(MIGRATIONS_DIR, file), "utf8");
    if (marker.test(sql)) return sql;
  }
  throw new Error(`no migration matches ${marker}`);
}

/** The quoted words of the first ARRAY[...] after `start` in `sql`. */
function arrayAfter(sql: string, start: RegExp): string[] {
  const at = sql.search(start);
  if (at < 0) throw new Error(`not found: ${start}`);
  const rest = sql.slice(at);
  const body = /ARRAY\[([\s\S]*?)\]/.exec(rest);
  if (!body) throw new Error(`no ARRAY after ${start}`);
  return [...body[1].matchAll(/'([a-z_]+)'/g)].map((m) => m[1]);
}

const sorted = (list: readonly string[]) => [...list].sort();

describe("the job's codes and the database's lists", () => {
  it("POSTING_CODES are the posting's code CHECK", () => {
    const sql = newest(/ADD CONSTRAINT erpnext_postings_last_error_code_known/);
    expect(sorted(arrayAfter(sql, /ADD CONSTRAINT erpnext_postings_last_error_code_known/))).toEqual(sorted(POSTING_CODES));
  });

  it("SYNC_STATE_CODES are the sync state's code CHECK and fn_erpnext_sync_mark's list", () => {
    const sql = newest(/erpnext_sync_state_last_code_known/);
    expect(sorted(arrayAfter(sql, /CONSTRAINT erpnext_sync_state_last_code_known/))).toEqual(sorted(SYNC_STATE_CODES));
    const mark = newest(/FUNCTION public\.fn_erpnext_sync_mark/);
    expect(sorted(arrayAfter(mark, /FUNCTION public\.fn_erpnext_sync_mark/))).toEqual(sorted(SYNC_STATE_CODES));
  });

  it("fn_erpnext_settle takes each outcome's codes and no other", () => {
    const sql = newest(/FUNCTION public\.fn_erpnext_settle/);
    const body = sql.slice(sql.search(/FUNCTION public\.fn_erpnext_settle/));
    expect(sorted(arrayAfter(body, /WHEN 'retry' THEN/))).toEqual(sorted(RETRY_CODES));
    expect(sorted(arrayAfter(body, /WHEN 'blocked' THEN/))).toEqual(sorted(BLOCKED_CODES));
    expect(sorted(arrayAfter(body, /WHEN 'held' THEN/))).toEqual(sorted(HELD_CODES));
    expect(sorted(arrayAfter(body, /WHEN 'skipped' THEN/))).toEqual(sorted(SKIPPED_CODES));
    expect(sorted(arrayAfter(body, /WHEN 'release' THEN/))).toEqual(sorted(ORGANIZATION_CODES));
  });

  it("sorts every error of the books into exactly one set, or none for the duplicate the job looks for again", () => {
    const books = Object.keys(ERPNEXT_ERROR_MESSAGES);
    for (const code of books) {
      const sets = [
        (TRANSIENT_CODES as readonly string[]).includes(code),
        (ORGANIZATION_CODES as readonly string[]).includes(code),
        (BLOCKED_CODES as readonly string[]).includes(code),
      ].filter(Boolean).length;
      expect(sets, code).toBe(code === "erpnext_duplicate" ? 0 : 1);
    }
    // TRANSIENT is exactly isTransient.
    expect(books.filter((code) => isTransient(code as keyof typeof ERPNEXT_ERROR_MESSAGES)).sort()).toEqual(sorted(TRANSIENT_CODES));
  });
});
