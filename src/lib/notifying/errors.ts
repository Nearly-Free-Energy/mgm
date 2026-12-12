/**
 * What the Notifying capability answers for the gate and for a refusal of
 * the database's functions (20261208150000 header item 5).
 *
 * The functions raise with DETAIL the code. PostgREST returns it as the
 * error's `details` and puts its own HTTP status on the answer (500 for
 * SQLSTATE class 55, `notifying_disabled`), so the capability maps by the
 * DETAIL and never by that status: each known code gets a typed answer
 * here. An error with no known DETAIL is `notifying_unavailable`.
 *
 * Pure: no clock, no database, no server-only import.
 */

export type NotifyingResult<T> =
  | { ok: true; data: T }
  | {
      ok: false;
      status: 400 | 401 | 403 | 409 | 429 | 500 | 503;
      code: string;
      message: string;
      field?: string;
    };

export type NotifyingFailure = Extract<NotifyingResult<never>, { ok: false }>;

export function notifyingFailure(error: Omit<NotifyingFailure, "ok">): NotifyingFailure {
  return { ok: false, ...error };
}

/**
 * The gate's copy for a disabled Notifying plugin (DISABLED_MESSAGES in
 * src/lib/runtime/disabled-messages.ts): compose-fail-closed.test.ts compares
 * the composer's refusal with the gate's, so change both together.
 */
export const NOTIFYING_DISABLED_MESSAGE =
  "Notifying is turned off for this organization. An organization manager turns it on in Settings → Plugins; subscriptions are preserved.";

/** The gate's 503 wording, with the catalog's display name (MgmGate.check). */
export const NOTIFYING_GATE_UNAVAILABLE_MESSAGE =
  "Could not verify whether Notifying is enabled. Retry the request.";

export function notifyingDisabled(): NotifyingFailure {
  return notifyingFailure({ status: 409, code: "notifying_disabled", message: NOTIFYING_DISABLED_MESSAGE });
}

export function notifyingGateUnavailable(): NotifyingFailure {
  return notifyingFailure({
    status: 503,
    code: "notifying_gate_unavailable",
    message: NOTIFYING_GATE_UNAVAILABLE_MESSAGE,
  });
}

/** A database error as the capability reads it; `details` is the DETAIL the function raised. */
export type NotifyingDatabaseError = { code?: string; details?: string | null; message: string };

/**
 * Every DETAIL code the person-facing functions raise with. If the migration
 * adds a code, add it here: errors.test.ts reads the codes the Notifying
 * migrations raise from those functions and fails while one is missing.
 */
export const NOTIFYING_REFUSALS: Readonly<Record<string, Omit<NotifyingFailure, "ok" | "code">>> = {
  notifying_unauthenticated: { status: 401, message: "Authentication required." },
  notifying_arguments: { status: 400, message: "The request is missing a value or has one of the wrong kind." },
  notifying_forbidden: { status: 403, message: "Not authorized to act on this organization." },
  notifying_disabled: { status: 409, message: NOTIFYING_DISABLED_MESSAGE },
  notifying_topic_unknown: { status: 400, message: "No such notice topic.", field: "topic" },
  notifying_channel_unknown: { status: 400, message: "No such notice channel.", field: "channel" },
  // fn_notifying_test_send (20261209120000 header item 5).
  notifying_test_no_address: { status: 409, message: "Your account has no email address to send a test notice to." },
  notifying_test_limit: {
    status: 429,
    message: "You have sent all of today's test notices. Try again tomorrow (UTC).",
  },
};

/**
 * The codes fn_notifying_enqueue raises with. Only a producer's worker
 * function reaches it, as the owner (header item 6), so no person sees them
 * through this capability; errors.test.ts lists them so that a new code in
 * the migration is placed in one list or the other.
 */
export const NOTIFYING_ENQUEUE_CODES = [
  "notifying_enqueue_arguments",
  "notifying_no_live_lease",
  "notifying_not_producer",
  "notifying_worker_org_mismatch",
  "notifying_notice_too_large",
  "notifying_topic_unknown",
] as const;

/**
 * The codes the notifying-deliver job's worker functions and its cron
 * entry's function raise with (migration 20261209130000). Only the job's
 * route reaches the worker functions, with the service role, and only
 * pg_cron the cron entry's, so no person sees them through this capability:
 * the route records a refusal as its run's error code
 * (src/lib/notifying/deliver-run.ts), and a missing Vault entry fails the
 * cron run. errors.test.ts lists them so that a new code in a migration is
 * placed in one list or another.
 */
export const NOTIFYING_WORKER_CODES = [
  "notifying_due_arguments",
  "notifying_claim_arguments",
  "notifying_settle_arguments",
  "notifying_prune_arguments",
  "notifying_delivery_not_found",
  "notifying_delivery_settled",
  "notifying_delivery_not_claimed",
  "notifying_deliver_not_configured",
] as const;

export function notifyingRefusal(error: NotifyingDatabaseError): NotifyingFailure {
  const detail = error.details ?? "";
  const known = NOTIFYING_REFUSALS[detail];
  if (known) return notifyingFailure({ code: detail, ...known });
  return notifyingFailure({
    status: 503,
    code: "notifying_unavailable",
    message: "Could not reach Notifying's records. Retry the request.",
  });
}
