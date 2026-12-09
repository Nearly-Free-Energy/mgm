/**
 * `grid-outage` (RFC #454 § 4.2): opens when every readable grid phase is
 * below the floor on N readings in a row; resolves when any phase is back at
 * or above the restore level on N readings in a row, and the resolve gives
 * the outage's length (`durationMs`). Warn.
 *
 * Every phase for the outage and any phase for the recovery, so a
 * single-phase meter that reports its unused phases as 0 V neither opens an
 * outage while its phase is up nor holds one open once it is back.
 */
import { COMMON_FIELDS, readFields } from "../params";
import { isFresh, step, type Observation } from "../step";
import type { MonitoringReading, Detector, Facts, ParamsCheck } from "../types";

export type GridOutageParams = {
  floorV: number;
  restoreV: number;
  confirmations: number;
  quietMinutes: number;
};

/** Above this a grid phase reading is implausible and counts as no data. */
export const GRID_PLAUSIBLE_MAX_V = 500;

/** Its own fields' ranges, beside the common ones; the set-rule body (../schemas.ts) takes them from here. */
export const GRID_OUTAGE_FIELDS = {
  ...COMMON_FIELDS,
  // A floor of 0 could never fire: no reading is below it.
  floorV: { min: 1, max: 400 },
  restoreV: { min: 1, max: 400 },
};

/** The readable phases' voltages, or null when none is readable. */
function phases(reading: MonitoringReading): number[] | null {
  const grid = reading.site?.grid;
  if (!grid) return null;
  const readable = [grid.l1, grid.l2, grid.l3]
    .filter((phase) => phase !== undefined)
    .filter((phase) => isFresh(phase.at, reading))
    .map((phase) => phase.value)
    .filter((volts) => volts >= 0 && volts <= GRID_PLAUSIBLE_MAX_V);
  return readable.length ? readable : null;
}

function observe(volts: number[] | null, params: GridOutageParams): Observation {
  if (!volts) return null;
  return {
    depth: volts.every((v) => v < params.floorV) ? 1 : 0,
    recovered: volts.some((v) => v >= params.restoreV),
  };
}

export const gridOutage: Detector<GridOutageParams> = {
  name: "grid-outage",
  // 50 V is far below any real grid sag. 100 V is back for a 230 V grid and
  // for a 120 V one.
  defaults: { floorV: 50, restoreV: 100, confirmations: 3, quietMinutes: 30 },
  checkParams(raw: unknown): ParamsCheck<GridOutageParams> {
    const { values, problems } = readFields(raw, GRID_OUTAGE_FIELDS);
    if (!problems.length && values.restoreV <= values.floorV) {
      problems.push({ field: "restoreV", problem: "order" });
    }
    return problems.length ? { ok: false, problems } : { ok: true, params: values };
  },
  subjects: () => [{ kind: "site" }],
  evaluate({ reading, state, params }) {
    const volts = phases(reading);
    const highest = volts ? Math.max(...volts) : 0;
    return step(state, reading.at, observe(volts, params), {
      confirmations: params.confirmations,
      quietMs: params.quietMinutes * 60_000,
      severityOf: () => "warn",
      facts: (kind): Facts =>
        kind === "resolved"
          ? { voltageV: highest, restoreV: params.restoreV }
          : { voltageV: highest, floorV: params.floorV },
    });
  },
};
