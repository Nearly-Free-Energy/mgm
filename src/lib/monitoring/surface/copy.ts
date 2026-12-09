/**
 * The words Monitoring's surface uses for its detectors and incidents (MON
 * 6, #473; RFC #454 § 4.2, § 7.1), in one place, so the views, the watchers
 * and the route say the same thing. Fixed copy chosen by a closed code:
 * never a vendor's text, a tenant's name or a meter's name (RFC § 4.6,
 * decision 10). A gateway is named by its MGM name, which staff gave it, on
 * pages and signals only staff of the organization read.
 *
 * Pure: no server-only import, no clock, no I/O.
 */

/** What each detector watches for, as a person reads it. */
const DETECTOR_TITLES: Readonly<Record<string, string>> = {
  "gateway-offline": "Gateway offline",
  "grid-outage": "Grid outage",
  "battery-charge": "Low battery charge",
  "battery-voltage": "Low battery voltage",
  "meter-voltage": "Low meter voltage",
};

/** A detector's title; one this release does not know is named plainly, never by its code alone. */
export const detectorTitle = (detector: string): string => DETECTOR_TITLES[detector] ?? "A monitored condition";

/** What an incident is about: its detector and subject, as one phrase. */
export function conditionOf(incident: { detector: string; subject_edge_id: string | null; subject_device_id: string | null }, gatewayName: string | null): string {
  if (incident.detector === "gateway-offline") {
    if (incident.subject_edge_id !== null) return `Gateway ${gatewayName ?? "(removed)"} offline`;
    return "Metering backend unreadable";
  }
  // A meter is never named here (decision 10): its page names it to staff, a
  // signal and a mail do not. Meter subjects arrive with MON 7.
  if (incident.subject_device_id !== null) return `${detectorTitle(incident.detector)} at a meter`;
  return detectorTitle(incident.detector);
}

/** A length of time as hours and minutes ("2 h 5 min", "45 min", "under a minute"). */
export function durationText(ms: number): string {
  if (!Number.isFinite(ms) || ms < 60_000) return "under a minute";
  const minutes = Math.floor(ms / 60_000);
  const days = Math.floor(minutes / 1440);
  const hours = Math.floor((minutes % 1440) / 60);
  const rest = minutes % 60;
  const parts = [days ? `${days} d` : "", hours ? `${hours} h` : "", rest ? `${rest} min` : ""].filter(Boolean);
  return parts.join(" ");
}
