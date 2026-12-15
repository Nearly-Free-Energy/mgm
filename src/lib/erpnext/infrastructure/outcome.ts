/**
 * A Supabase answer as an ErpnextOutcome: its value, or the refusal with the
 * DETAIL the function raised. A database's own message is kept only for a
 * log line; nothing answers it to a person (../refusals.ts maps by DETAIL).
 */
import type { ErpnextDatabaseError } from "../refusals";
import type { ErpnextOutcome } from "../repository";

export function outcome<T>(
  answer: { data: T | null; error: { code?: string; details?: string | null; message?: string } | null },
  options: { nullable?: boolean } = {}
): ErpnextOutcome<T> {
  if (answer.error) {
    const error: ErpnextDatabaseError = {
      code: answer.error.code,
      details: answer.error.details ?? null,
      message: answer.error.message ?? "Unknown database error",
    };
    return { data: null, error };
  }
  if (answer.data === null || answer.data === undefined) {
    if (options.nullable) return { data: null as T, error: null };
    return { data: null, error: { message: "The database returned no value" } };
  }
  return { data: answer.data, error: null };
}
