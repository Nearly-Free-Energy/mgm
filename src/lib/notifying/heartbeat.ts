/**
 * The delivery heartbeat (NTF 2, #469; RFC #454 § 6): when the deployment
 * sets MGM_NOTIFYING_HEARTBEAT_URL, the notifying-deliver route requests it
 * after each run that completed while deliveries are not stuck, so an
 * outside uptime check alerts when the job stops, falls behind or every send
 * fails (docs/setup.md, "Heartbeats for Monitoring and Notifying").
 *
 * Unset or blank means no heartbeat. A value that is not an http(s) URL is
 * not requested, and is logged without the value. The request is a plain
 * GET with no body and no credential of MGM's, bounded by a short timeout;
 * its answer and any failure are ignored, since the outside check is what
 * judges whether it arrived.
 */
import "server-only";

export const NOTIFYING_HEARTBEAT_ENV = "MGM_NOTIFYING_HEARTBEAT_URL";

/** How long the route waits for the outside check. */
export const HEARTBEAT_TIMEOUT_MS = 5_000;

/** The heartbeat's URL, or null when none is set or the value is not an http(s) URL. */
export function notifyingHeartbeatUrl(env: Record<string, string | undefined> = process.env): string | null {
  const value = (env[NOTIFYING_HEARTBEAT_ENV] ?? "").trim();
  if (!value) return null;
  try {
    const url = new URL(value);
    if (url.protocol === "https:" || url.protocol === "http:") return url.toString();
  } catch {
    // Reported below, without the value.
  }
  console.warn(`[mgm] ${NOTIFYING_HEARTBEAT_ENV} is not an http(s) URL; no heartbeat is sent.`);
  return null;
}

/** Requests the heartbeat when one is configured. Never throws. Answers whether a request went out. */
export async function requestNotifyingHeartbeat(
  options: { env?: Record<string, string | undefined>; fetchImpl?: typeof fetch } = {}
): Promise<boolean> {
  const url = notifyingHeartbeatUrl(options.env);
  if (!url) return false;
  try {
    await (options.fetchImpl ?? fetch)(url, {
      method: "GET",
      redirect: "manual",
      cache: "no-store",
      signal: AbortSignal.timeout(HEARTBEAT_TIMEOUT_MS),
    });
  } catch {
    console.warn("[mgm] The Notifying heartbeat request failed.");
  }
  return true;
}
