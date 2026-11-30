import "server-only";

/**
 * How an investigation view's loader answers when the capability refuses.
 * Fixed copy by status and code, never the capability's message, which a
 * refusal of the database can carry text of. Both loaders use it.
 */
import type { Loaded } from "@/lib/gui/surface";
import type { OperationsFailure } from "../repository";

type Refusal = Extract<Loaded<never>, { ok: false }>;

export const INVESTIGATION_REFUSALS = {
  forbidden: { ok: false, status: 403, message: "You do not have access to this microgrid's investigations." },
  notFound: { ok: false, status: 404, message: "This investigation could not be found." },
  microgridNotFound: { ok: false, status: 404, message: "This microgrid could not be found." },
  failed: { ok: false, status: 500, message: "This investigation could not be loaded." },
  unavailable: { ok: false, status: 503, message: "Investigations could not be loaded right now. Try again shortly." },
} as const satisfies Record<string, Refusal>;

/**
 * A capability failure as a refusal. A 401 means the session ended after the
 * host checked it, so it reads as 403. An investigation of another
 * organization, or one this person cannot see, is not found, as the host
 * answers a path it cannot resolve; any other 4xx is not found too. A 500 is
 * ours, and anything else, a read that failed, is worth retrying.
 */
export function investigationRefusal(failure: Pick<OperationsFailure, "status" | "code">): Refusal {
  if (failure.code === "operations_scope_mismatch") return INVESTIGATION_REFUSALS.notFound;
  if (failure.status === 401 || failure.status === 403) return INVESTIGATION_REFUSALS.forbidden;
  if (failure.status >= 400 && failure.status < 500) return INVESTIGATION_REFUSALS.notFound;
  if (failure.status === 500) return INVESTIGATION_REFUSALS.failed;
  return INVESTIGATION_REFUSALS.unavailable;
}
