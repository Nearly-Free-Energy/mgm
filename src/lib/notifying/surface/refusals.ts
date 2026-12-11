import "server-only";

/**
 * How Notifying's loader and watcher answer when the capability refuses.
 * Fixed copy by status, never the capability's message.
 */
import type { Loaded } from "@/lib/gui/surface";
import type { NotifyingFailure } from "../errors";

type Refusal = Extract<Loaded<never>, { ok: false }>;

export const SUBSCRIPTIONS_REFUSALS = {
  forbidden: { ok: false, status: 403, message: "You do not have access to this organization's notifications." },
  notFound: { ok: false, status: 404, message: "This organization could not be found." },
  failed: { ok: false, status: 500, message: "Your subscriptions could not be loaded." },
  unavailable: { ok: false, status: 503, message: "Your subscriptions could not be loaded right now. Try again shortly." },
} as const satisfies Record<string, Refusal>;

/**
 * A capability failure as a refusal. A 401 means the session ended after the
 * host checked it, so it reads as 403; any other 4xx is not found; a 500 is
 * ours, and anything else, a read that failed, is worth retrying.
 */
export function subscriptionsRefusal(failure: Pick<NotifyingFailure, "status">): Refusal {
  if (failure.status === 401 || failure.status === 403) return SUBSCRIPTIONS_REFUSALS.forbidden;
  if (failure.status >= 400 && failure.status < 500) return SUBSCRIPTIONS_REFUSALS.notFound;
  if (failure.status === 500) return SUBSCRIPTIONS_REFUSALS.failed;
  return SUBSCRIPTIONS_REFUSALS.unavailable;
}
