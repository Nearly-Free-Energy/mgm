/**
 * `battery-charge` (RFC #454 § 4.2): opens when the state of charge is at or
 * under a level on N readings in a row, and escalates each time it is at or
 * under a lower one; resolves when it is above the highest level plus the
 * margin on N readings in a row. Warn, and critical at or under the reserve.
 *
 * The levels are `levelsPct` (warn, highest first) and then `reservePct`
 * (critical). No defaults: a site's levels follow its battery and its
 * inverter's cut-off, so the detector stays off until someone enters them.
 */
import { COMMON_FIELDS, readFields } from "../params";
import { isFresh, step, type Observation } from "../step";
import type { MonitoringReading, Detector, Facts, ParamsCheck, ParamsProblem } from "../types";

export type BatteryChargeParams = {
  /** Warn levels, %, highest first, each above the reserve. */
  levelsPct: number[];
  /** The critical level, %. */
  reservePct: number;
  /** Where the inverter shuts the site down, %; a level at or under it could never fire. */
  cutoffPct: number;
  /** How far above the highest level the charge must rise to resolve, %. */
  marginPct: number;
  confirmations: number;
  quietMinutes: number;
};

const FIELDS = {
  ...COMMON_FIELDS,
  reservePct: { min: 1, max: 99, integer: true },
  cutoffPct: { min: 0, max: 98, integer: true },
  marginPct: { min: 1, max: 20, integer: true },
};
const LISTS = { levelsPct: { min: 1, max: 99, integer: true, minLength: 0, maxLength: 5 } };

/** Every level, highest first; the last is the reserve. */
const levels = (params: BatteryChargeParams) => [...params.levelsPct, params.reservePct];

function charge(reading: MonitoringReading): number | null {
  const soc = reading.site?.battery.socPct;
  if (!soc || !Number.isFinite(soc.value) || !isFresh(soc.at, reading)) return null;
  if (soc.value < 0 || soc.value > 100) return null;
  return soc.value;
}

function observe(soc: number | null, params: BatteryChargeParams): Observation {
  if (soc === null) return null;
  const all = levels(params);
  return {
    // How many levels the charge is at or under; the levels descend.
    depth: all.filter((level) => soc <= level).length,
    recovered: soc > all[0] + params.marginPct,
  };
}

export const batteryCharge: Detector<BatteryChargeParams> = {
  name: "battery-charge",
  defaults: null,
  checkParams(raw: unknown): ParamsCheck<BatteryChargeParams> {
    const { values, problems } = readFields(raw, FIELDS, LISTS);
    if (problems.length) return { ok: false, problems };
    const more: ParamsProblem[] = [];
    if (values.reservePct <= values.cutoffPct) more.push({ field: "reservePct", problem: "cannot_fire" });
    const descending = values.levelsPct.every((level, i) => i === 0 || level < values.levelsPct[i - 1]);
    if (!descending || values.levelsPct.some((level) => level <= values.reservePct)) {
      more.push({ field: "levelsPct", problem: "order" });
    }
    // The charge must be able to rise above the highest level plus the margin.
    if (levels(values)[0] + values.marginPct >= 100) more.push({ field: "marginPct", problem: "cannot_resolve" });
    return more.length ? { ok: false, problems: more } : { ok: true, params: values };
  },
  subjects: () => [{ kind: "site" }],
  evaluate({ reading, state, params }) {
    const soc = charge(reading);
    const all = levels(params);
    return step(state, reading.at, observe(soc, params), {
      confirmations: params.confirmations,
      quietMs: params.quietMinutes * 60_000,
      severityOf: (depth) => (depth >= all.length ? "critical" : "warn"),
      facts: (kind, depth): Facts =>
        kind === "resolved"
          ? { socPct: soc ?? 0, restorePct: all[0] + params.marginPct }
          : { socPct: soc ?? 0, levelPct: all[depth - 1] },
    });
  },
};
