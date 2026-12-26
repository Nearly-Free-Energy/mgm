/**
 * `gateway-offline` (RFC #454 § 4.2): opens when the backend cannot be read,
 * or when a gateway is reported disconnected, on N checks in a row; resolves
 * on N healthy checks in a row. Critical.
 *
 * Two conditions, judged backend first: the site subject is the backend, and
 * each gateway is its own subject. A check whose backend could not be read
 * is that outage's reading and no gateway's: it gives every gateway no data,
 * which counts toward no gateway's run in either direction and leaves an open
 * one open, so a backend outage is never reported as a gateway's.
 */
import { COMMON_FIELDS, readFields } from "../params";
import { isFresh, step, type Observation } from "../step";
import type { MonitoringReading, Detector, ParamsCheck, Subject } from "../types";

export type GatewayOfflineParams = { confirmations: number; quietMinutes: number };

function observe(reading: MonitoringReading, subject: Subject): Observation {
  if (subject.kind === "site") {
    return reading.site === null ? { depth: 1, recovered: false } : { depth: 0, recovered: true };
  }
  if (subject.kind !== "gateway") return null;
  const gateway = reading.site?.gateways.find((entry) => entry.edgeId === subject.edgeId);
  if (!gateway || !isFresh(gateway.at, reading)) return null;
  return gateway.state === "offline" ? { depth: 1, recovered: false } : { depth: 0, recovered: true };
}

export const gatewayOffline: Detector<GatewayOfflineParams> = {
  name: "gateway-offline",
  defaults: { confirmations: 3, quietMinutes: 30 },
  checkParams(raw: unknown): ParamsCheck<GatewayOfflineParams> {
    const { values, problems } = readFields(raw, COMMON_FIELDS);
    return problems.length ? { ok: false, problems } : { ok: true, params: values };
  },
  subjects({ gatewayEdgeIds }) {
    return [{ kind: "site" }, ...gatewayEdgeIds.map((edgeId) => ({ kind: "gateway" as const, edgeId }))];
  },
  evaluate({ reading, subject, state, params }) {
    return step(state, reading.at, observe(reading, subject), {
      confirmations: params.confirmations,
      quietMs: params.quietMinutes * 60_000,
      severityOf: () => "critical",
      facts: () => ({}),
    });
  },
};
