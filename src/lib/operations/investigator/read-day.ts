/**
 * The findings and hypotheses of a successful read (docs/investigation-
 * evidence.md § 4, § 5, § 7). Pure: it reads the snapshot and nothing else,
 * and never changes it.
 */
import {
  meterEntries,
  type MeterOutcome,
  type SiteDayEvidenceRead,
} from "@/lib/metering/site-day-evidence";
import type { ResultFinding } from "../site-day-result";
import type { Analysis, HypothesisDraft } from "./analysis";
import { byDevice, capList, cite, FINDING_MAX_CITES, HYPOTHESIS_MAX_CITES } from "./citations";
import { commsLoss, counterReset, missingSides } from "./meter-hypotheses";

/** The range items a finding of a gap cites, in item-key order. */
const RANGE_KEYS = ["dark_cut", "dark_lowbat", "dark_after_lowbat", "no_data"] as const;

export function analyseRead(id: string, s: SiteDayEvidenceRead): Analysis {
  const { items } = s;
  const findings: ResultFinding[] = [];
  const hypotheses: HypothesisDraft[] = [];
  const unavailable: string[] = [];
  let commsLossUncovered = false;
  const found = (cat: ResultFinding["cat"], cites: string[]) => findings.push({ cat, cites });

  // Dark time, by cause.
  if (items.dark_cut?.c === "calculated") found("dark_known_cut", [cite(id, "dark_cut")]);
  const lowBattery = (["dark_lowbat", "dark_after_lowbat"] as const).filter((key) => items[key]?.c === "calculated");
  if (lowBattery.length > 0) found("dark_low_battery", lowBattery.map((key) => cite(id, key)));

  // No-data time, with the one explanation its evidence gives. Unreadable
  // timestamps are the other: where any were dropped, the gap may be theirs,
  // and the snapshot holds only their count, not their places, so that
  // hypothesis stands in for the gateway's rather than beside it (C18).
  if (items.no_data?.c === "calculated") {
    found("no_data", [cite(id, "no_data")]);
    const dropped = items.timestamps.c === "fact" ? items.timestamps.dropped : 0;
    if (dropped > 0) {
      hypotheses.push({
        code: "gap_from_unreadable_timestamps",
        supports: [cite(id, "timestamps")],
        against: [],
        confirmBy: "ems_vendor",
      });
    } else {
      // Each gap's last readings before it, which show the site was up. A gap
      // with no reading before it has none: its ranges are the support then.
      const ruledOut = items.no_data.ruledOut.flatMap((entry, index) =>
        entry.grid || entry.soc ? [cite(id, "no_data", "ruledOut", index)] : []
      );
      const ranges = items.no_data.ranges.map((_, index) => cite(id, "no_data", "ranges", index));
      hypotheses.push({
        code: "gateway_or_link_down",
        supports: capList(ruledOut.length > 0 ? ruledOut : ranges, cite(id, "no_data"), HYPOTHESIS_MAX_CITES),
        against: [],
        confirmBy: "provider_history",
      });
    }
  }

  // Tenant meters: one finding per kind, citing each meter by device id.
  const outcomes = byDevice(meterEntries<MeterOutcome>(items.meter_outcomes));
  const missing = missingSides(outcomes);
  if (missing.length > 0) {
    found(
      "meter_no_reading",
      capList(missing.map(({ device }) => cite(id, "meter_outcomes", device)), cite(id, "meter_outcomes"), FINDING_MAX_CITES)
    );
    const comms = commsLoss(id, s, missing);
    hypotheses.push(comms.hypothesis);
    commsLossUncovered = comms.uncovered;
  }
  const backwards = outcomes.filter(([, outcome]) => outcome === "backwards").map(([device]) => device);
  if (backwards.length > 0) {
    found(
      "meter_backwards",
      capList(backwards.map((device) => cite(id, "meter_outcomes", device)), cite(id, "meter_outcomes"), FINDING_MAX_CITES)
    );
    hypotheses.push(counterReset(id, s, backwards));
  }

  if (items.timestamps.c === "fact" && items.timestamps.dropped > 0) {
    found("unreadable_timestamps", [cite(id, "timestamps")]);
  }

  // A source that limits the answer: the grid meter or the battery, on a day
  // with a gap, since a gap's cause rests on them (§ 5). Any other
  // unreadable source stays in the snapshot only.
  // Any stored range item counts, an `unavailable` one included: a snapshot
  // stores a range item as unavailable only on a day whose computed ranges
  // hold a gap (evidence § 4, item keys; `buildSiteDaySnapshot`), so one
  // means a gap though its ranges are not stored. unreadable-source.test.ts
  // checks this on a month of captured days. If the builder starts storing an
  // unavailable range item on a day with no gap, this overcounts: revisit.
  const hasGap = RANGE_KEYS.some((key) => items[key] !== undefined);
  const sources = hasGap
    ? (["src_battery", "src_grid"] as const).filter((key) => items[key].c === "unavailable")
    : [];
  const inputs = RANGE_KEYS.filter((key) => items[key]?.c === "unavailable");
  const limiting = [...sources, ...(sources.length > 0 ? inputs : [])];
  if (limiting.length > 0) {
    found("source_unreadable", itemOrder(limiting).map((key) => cite(id, key)));
    unavailable.push(...itemOrder(limiting).map((key) => cite(id, key)));
  }

  // Tenant meters with no usable identifiers: the evening total is incomplete.
  const unreadable = (["m_unreadable", "m_id_not_storable"] as const).filter((key) => items[key] !== undefined);
  if (unreadable.length > 0) {
    found("meter_unreadable", unreadable.map((key) => cite(id, key)));
    unavailable.push(...unreadable.map((key) => cite(id, key)));
  }

  return { findings, hypotheses, unavailable, commsLossUncovered, noDataMin: items.summary.noDataMin, refusalReasons: [] };
}

/** Item keys in the order a snapshot holds them (evidence § 4): sources, then the range items. */
const ITEM_ORDER: readonly string[] = ["src_battery", "src_grid", ...RANGE_KEYS];
const itemOrder = <K extends string>(keys: readonly K[]): K[] =>
  [...keys].sort((a, b) => ITEM_ORDER.indexOf(a) - ITEM_ORDER.indexOf(b));
