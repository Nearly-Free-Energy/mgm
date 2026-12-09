/**
 * The monitoring heartbeat (RFC #454 § 6; docs/setup.md, "Heartbeats for
 * Monitoring and Notifying"): when the deployment sets
 * MGM_MONITORING_HEARTBEAT_URL, the monitoring-evaluate route requests it
 * after each run that completed, so an outside uptime check of the "expect a
 * request every N minutes" kind tells the operator when the job stops: the
 * one sign that still works when the scheduler, the application or the
 * database is down. Optional, since MGM cannot require an outside service.
 *
 * The URL is the operator's, set in the deployment's own settings, and is
 * treated as a secret (an uptime service may put its token in it): it is
 * never logged, and neither is what the service answers. One GET, no body,
 * a five-second limit, redirects not followed; whatever happens, the run's
 * record is already settled and nothing is retried. An http URL is accepted
 * only for a local host, as for an OpenEMS backend.
 */
export const MONITORING_HEARTBEAT_ENV = "MGM_MONITORING_HEARTBEAT_URL";

/** How long the heartbeat request may take. */
export const HEARTBEAT_TIMEOUT_MS = 5_000;

export type HeartbeatResult = "not_configured" | "invalid_url" | "sent" | "failed";

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

/** Requests the heartbeat URL, if one is set; never throws. */
export async function requestMonitoringHeartbeat(
  env: Readonly<Record<string, string | undefined>> = process.env,
  fetcher: typeof fetch = fetch
): Promise<HeartbeatResult> {
  const raw = (env[MONITORING_HEARTBEAT_ENV] ?? "").trim();
  if (!raw) return "not_configured";
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    console.error("[monitoring] heartbeat URL is not a URL");
    return "invalid_url";
  }
  if (url.username || url.password || !(url.protocol === "https:" || (url.protocol === "http:" && LOCAL_HOSTS.has(url.hostname)))) {
    console.error("[monitoring] heartbeat URL must be https, with no credentials before the host");
    return "invalid_url";
  }
  try {
    const response = await fetcher(url, {
      method: "GET",
      redirect: "manual",
      signal: AbortSignal.timeout(HEARTBEAT_TIMEOUT_MS),
    });
    if (response.status >= 200 && response.status < 300) return "sent";
    console.error("[monitoring] heartbeat not accepted", { status: response.status });
    return "failed";
  } catch (error) {
    console.error("[monitoring] heartbeat failed", { code: error instanceof Error ? error.name : typeof error });
    return "failed";
  }
}
