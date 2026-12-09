import "server-only";

/**
 * How Monitoring's loaders answer when the capability refuses (MON 6,
 * #473). Fixed copy by status and code, never the capability's message,
 * which a refusal of the database can carry text of.
 */
import type { Loaded } from "@/lib/gui/surface";
import { MONITORING_DISABLED_MESSAGE, type MonitoringFailure } from "../errors";

type Refusal = Extract<Loaded<never>, { ok: false }>;

export const MONITORING_REFUSALS = {
  forbidden: { ok: false, status: 403, message: "You do not have access to this microgrid's monitoring." },
  notFound: { ok: false, status: 404, message: "This incident could not be found." },
  microgridNotFound: { ok: false, status: 404, message: "This microgrid could not be found." },
  disabled: { ok: false, status: 409, message: MONITORING_DISABLED_MESSAGE },
  failed: { ok: false, status: 500, message: "Monitoring could not be loaded." },
  unavailable: { ok: false, status: 503, message: "Monitoring could not be loaded right now. Try again shortly." },
} as const satisfies Record<string, Refusal>;

/**
 * A capability failure as a refusal. A 401 means the session ended after the
 * host checked it, so it reads as 403. An incident of another organization
 * is not found, as the host answers a path it cannot resolve; the gate's
 * 409 is the plugin being off (the rules page, which composes the gated
 * capability); any other 4xx is not found. A 500 is ours, and anything else,
 * a read that failed, is worth retrying.
 */
export function monitoringLoadRefusal(failure: Pick<MonitoringFailure, "status" | "code">): Refusal {
  if (failure.code === "monitoring_scope_mismatch") return MONITORING_REFUSALS.notFound;
  if (failure.code === "monitoring_disabled") return MONITORING_REFUSALS.disabled;
  if (failure.status === 401 || failure.status === 403) return MONITORING_REFUSALS.forbidden;
  if (failure.status >= 400 && failure.status < 500) return MONITORING_REFUSALS.notFound;
  if (failure.status === 500) return MONITORING_REFUSALS.failed;
  return MONITORING_REFUSALS.unavailable;
}
