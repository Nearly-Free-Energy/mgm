/**
 * The Supabase Auth account for an address, whatever role rows it holds, or
 * none. It runs on the service client the caller passes, so the caller
 * settles the session before it creates that client; this module creates
 * no client of its own.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

export type AccountLookup = { ok: true; userId: string | null } | { ok: false };

/**
 * The id of the account whose address is `email` (compared lowercased), in
 * one query: fn_auth_account_by_email (20261205110000, #227), which the
 * service role alone may run. Answers { ok: false } when the lookup fails,
 * never "no account", which would create a second account for the address.
 */
export async function findAuthAccountByEmail(
  svc: SupabaseClient,
  email: string
): Promise<AccountLookup> {
  const { data, error } = await svc.rpc("fn_auth_account_by_email", {
    _email: email.trim().toLowerCase(),
  });
  if (error) return { ok: false };
  if (data === null || data === undefined) return { ok: true, userId: null };
  if (typeof data !== "string") return { ok: false };
  return { ok: true, userId: data };
}

/**
 * Whether createUser refused because the address already has an account,
 * across SDK versions: the error code, or its message.
 */
export function isEmailExistsError(error: { message?: string; code?: string }): boolean {
  const msg = error.message?.toLowerCase() ?? "";
  return (
    error.code === "email_exists" ||
    msg.includes("already registered") ||
    msg.includes("already been registered") ||
    msg.includes("user already exists") ||
    msg.includes("already in use")
  );
}
