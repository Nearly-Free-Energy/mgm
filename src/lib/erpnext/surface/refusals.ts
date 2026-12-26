import "server-only";

/**
 * How the ERPNext pages' loaders answer when the capability refuses. Fixed
 * copy by status and code, never the capability's message.
 */
import type { Loaded } from "@/lib/gui/surface";
import { ERPNEXT_DISABLED_MESSAGE, type ErpnextFailure } from "../refusals";

type Refusal = Extract<Loaded<never>, { ok: false }>;

export const ERPNEXT_PAGE_REFUSALS = {
  forbidden: { ok: false, status: 403, message: "You do not have access to this organization's ERPNext setup." },
  notFound: { ok: false, status: 404, message: "This organization could not be found." },
  disabled: { ok: false, status: 409, message: ERPNEXT_DISABLED_MESSAGE },
  failed: { ok: false, status: 500, message: "The ERPNext page could not be loaded." },
  unavailable: { ok: false, status: 503, message: "The ERPNext page could not be loaded right now. Try again shortly." },
} as const satisfies Record<string, Refusal>;

/**
 * A capability failure as a refusal. A 401 means the session ended after the
 * host checked it, so it reads as 403; the gate's 409 is the plugin being off
 * (the mapping page, which composes the gated capability); any other 4xx is
 * not found; a 500 is ours, and anything else, a read that failed, is worth
 * retrying.
 */
export function erpnextLoadRefusal(failure: Pick<ErpnextFailure, "status" | "code">): Refusal {
  if (failure.code === "erpnext_disabled") return ERPNEXT_PAGE_REFUSALS.disabled;
  if (failure.status === 401 || failure.status === 403) return ERPNEXT_PAGE_REFUSALS.forbidden;
  if (failure.status >= 400 && failure.status < 500) return ERPNEXT_PAGE_REFUSALS.notFound;
  if (failure.status === 500) return ERPNEXT_PAGE_REFUSALS.failed;
  return ERPNEXT_PAGE_REFUSALS.unavailable;
}
