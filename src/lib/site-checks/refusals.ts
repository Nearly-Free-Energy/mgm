/**
 * What the site checks routes answer for a refusal of the database's
 * functions (20261221100000 item 5, 20261221110000).
 *
 * The functions raise with DETAIL the code. PostgREST returns it as the
 * error's `details` and puts its own HTTP status on the answer (500 for
 * SQLSTATE class 55, `site_checks_disabled`), so the routes map by the
 * DETAIL and never by that status: each known code gets its answer here.
 * An error with no known DETAIL is `site_checks_unavailable`.
 *
 * Pure: no clock, no database, no server-only import.
 */

export interface Refusal {
  status: 400 | 401 | 403 | 404 | 409 | 413 | 500;
  code: string;
  message: string;
  field?: string;
}

/**
 * The gate's copy for a disabled site checks plugin (DISABLED_MESSAGES in
 * src/lib/runtime/disabled-messages.ts); change both together.
 */
export const SITE_CHECKS_DISABLED_MESSAGE =
  "Site checks is turned off for this organization. An organization manager turns it on in Settings → Plugins; checklists, runs and photos are preserved and stay readable.";

const KNOWN: Readonly<Record<string, Omit<Refusal, "message"> & { message?: string }>> = {
  site_checks_unauthenticated: { status: 401, code: "site_checks_unauthenticated", message: "Sign in first." },
  site_checks_forbidden: { status: 403, code: "site_checks_forbidden", message: "You do not have access to this organization's site checks." },
  site_checks_disabled: { status: 409, code: "site_checks_disabled", message: SITE_CHECKS_DISABLED_MESSAGE },
  site_checks_invalid_checklist: { status: 400, code: "site_checks_invalid_checklist", field: "file" },
  site_checks_duplicate_ref: { status: 400, code: "site_checks_duplicate_ref", field: "file" },
  site_checks_version_exists: { status: 409, code: "site_checks_version_exists", field: "file" },
  site_checks_version_not_found: { status: 400, code: "site_checks_version_not_found", field: "version_id", message: "Choose a checklist of this organization." },
  site_checks_invalid_title: { status: 400, code: "site_checks_invalid_title", field: "title" },
  site_checks_run_closed: { status: 409, code: "site_checks_run_closed", message: "This run has been submitted; its lines can no longer change." },
  site_checks_invalid_status: { status: 400, code: "site_checks_invalid_status", field: "status" },
  site_checks_no_reading: { status: 400, code: "site_checks_no_reading", field: "reading", message: "This line takes no reading." },
  site_checks_invalid_reading: { status: 400, code: "site_checks_invalid_reading", field: "reading", message: "The reading must be a number." },
  site_checks_invalid_comment: { status: 400, code: "site_checks_invalid_comment", field: "comment" },
  site_checks_result_changed: {
    status: 409,
    code: "site_checks_result_changed",
    message: "This line was changed on another device since you opened it. Reload the run to see the change.",
  },
  site_checks_lines_open: { status: 409, code: "site_checks_lines_open" },
  site_checks_invalid_photo: { status: 400, code: "site_checks_invalid_photo", field: "file" },
  site_checks_photo_missing: { status: 400, code: "site_checks_photo_missing", field: "file", message: "The photo was not stored; send it again." },
  site_checks_photo_limit: { status: 409, code: "site_checks_photo_limit", field: "file", message: "A line takes at most 20 photos." },
};

/** The words after the code in a function's message ("site_checks_lines_open: 3 line(s) are still open"). */
function wordsOf(message: string | undefined, code: string): string | undefined {
  if (!message?.startsWith(`${code}: `)) return undefined;
  const words = message.slice(code.length + 2).trim();
  return words ? words.charAt(0).toUpperCase() + words.slice(1) + (/[.!?]$/.test(words) ? "" : ".") : undefined;
}

/** The answer for an error from one of the plugin's functions. */
export function refusalOf(error: { details?: string | null; message?: string } | null | undefined): Refusal {
  const code = error?.details ?? "";
  const known = Object.hasOwn(KNOWN, code) ? KNOWN[code] : undefined;
  if (!known) {
    return { status: 500, code: "site_checks_unavailable", message: "The site checks could not be saved. Try again." };
  }
  const message = known.message ?? wordsOf(error?.message, code) ?? "The request was refused.";
  return { ...known, message };
}

/** The JSON body of a refusal, as the other plugins' routes answer: `{ error, code, field? }`. */
export function refusalBody(r: Refusal): { error: string; code: string; field?: string } {
  return r.field ? { error: r.message, code: r.code, field: r.field } : { error: r.message, code: r.code };
}

export const NOT_FOUND = (what: string): Refusal => ({ status: 404, code: "site_checks_not_found", message: `${what} not found.` });
export const INVALID_ID = (what: string): Refusal => ({ status: 400, code: "site_checks_invalid_id", message: `Invalid ${what} id.` });
export const UNAUTHENTICATED: Refusal = { status: 401, code: "site_checks_unauthenticated", message: "Sign in first." };
export const UNAVAILABLE: Refusal = { status: 500, code: "site_checks_unavailable", message: "The site checks could not be read. Try again." };
