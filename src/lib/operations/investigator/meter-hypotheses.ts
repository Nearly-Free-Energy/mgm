/**
 * The two meter hypotheses (docs/investigation-evidence.md § 5, § 7):
 * `meter_comms_loss` for a meter with no reading near its start or end, and
 * `meter_counter_reset_or_replaced` for a counter that went backwards. Pure.
 */
import type { MeterOutcome, MeterReading, SiteDayEvidenceRead } from "@/lib/metering/site-day-evidence";
import { meterEntries } from "@/lib/metering/site-day-evidence";
import type { HypothesisDraft } from "./analysis";
import { byDevice, capList, cite, HYPOTHESIS_MAX_CITES } from "./citations";

type Side = "start" | "end";
type Missing = { device: string; side: Side };
type GapItemKey = "no_data" | "dark_cut" | "dark_lowbat" | "dark_after_lowbat";

/** The gap items, in the order an `against` list is written. */
const GAP_ITEM_KEYS: readonly GapItemKey[] = ["no_data", "dark_cut", "dark_lowbat", "dark_after_lowbat"];

/** The missing side of each `no_start` or `no_end` meter, by device id. */
export function missingSides(outcomes: readonly [string, MeterOutcome][]): Missing[] {
  return outcomes.flatMap(([device, outcome]): Missing[] =>
    outcome === "no_start" ? [{ device, side: "start" }] : outcome === "no_end" ? [{ device, side: "end" }] : []
  );
}

/**
 * The bins a meter's missing side was searched in (evidence § 4
 * `meter_window`): the start window as stored; the end window from the later
 * of its stored start and the bin after the meter's own start reading, which
 * is how the read narrows it. Null when the read searched nothing.
 */
function searched(s: SiteDayEvidenceRead, reading: MeterReading | undefined, side: Side): [number, number] | null {
  const window = s.items.meter_window[side];
  if (window === null) return null;
  const after = side === "end" && reading?.start ? reading.start[0] + 1 : window[0];
  return [Math.max(window[0], after), window[1]];
}

/**
 * The gap ranges that cover the whole of `[first, last]` (inclusive bins),
 * as citations of the ranges that touch it; empty unless every bin of it
 * lies in a gap. A gap, a no-data range or a dark one, points away from the
 * meter: the whole site was silent or dark (§ 5, "Contradictory evidence").
 * A partly covered window does not: the meter was silent where the site was
 * not.
 *
 * A bin is covered when one range holds it whole, so each range covers the
 * bins from the first it starts at or before to the last it ends at or
 * after; the window is covered when those spans leave no bin out. The work
 * is in the number of ranges, never in the window's width: the stored
 * window and ranges are only bounded as numbers (evidence § 4), so a loop
 * over bins would run as long as a stored width says. If the stored window
 * is ever bounded by the day's bins, a loop would do; this stays correct.
 */
function coveringGaps(id: string, s: SiteDayEvidenceRead, [first, last]: [number, number]): string[] {
  const res = s.window.res;
  const gaps = GAP_ITEM_KEYS.flatMap((key) => {
    const item = s.items[key];
    return item?.c === "calculated" ? item.ranges.map((range, index) => ({ key, index, range })) : [];
  });
  if (last < first) return [];
  const spans = gaps
    .map(({ range }) => [Math.ceil(range[0] / res), Math.floor(range[1] / res) - 1] as const)
    .filter(([from, to]) => from <= to)
    .sort((a, b) => a[0] - b[0]);
  let next = first;
  for (const [from, to] of spans) {
    if (from > next) break;
    if (to >= next) next = to + 1;
    if (next > last) break;
  }
  if (next <= last) return [];
  const touching = gaps.filter(({ range }) => range[0] < (last + 1) * res && first * res < range[1]);
  return touching.map(({ key, index }) => cite(id, key, "ranges", index));
}

/**
 * A citation of a meter's own readings, `side` of it when given; where the
 * read holds no entry for the device (its outcome names one the readings do
 * not, which the schema and the database check allow), the citation of its
 * outcome, which exists, so a result never cites what is not there. If a
 * snapshot is ever required to hold a reading entry for every outcome, this
 * is the simple form again.
 */
function meterCite(id: string, s: SiteDayEvidenceRead, device: string, side?: Side): string {
  const held = meterEntries<MeterReading>(s.items.meter_readings).some(([key]) => key === device);
  if (!held) return cite(id, "meter_outcomes", device);
  return side ? cite(id, "meter_readings", device, side) : cite(id, "meter_readings", device);
}

/**
 * `meter_comms_loss`. It is supported by the other meters' readings of the
 * same side (the site was reporting, so the gateway was up and this meter
 * was not). Where no other meter has one, it is supported by the missing
 * readings themselves, the facts it explains: a supports list is never empty
 * (§ 5), and a hypothesis rests on at least what it explains. It is
 * contradicted, so contested, by a gap that covers a meter's whole search
 * window.
 */
export function commsLoss(id: string, s: SiteDayEvidenceRead, missing: readonly Missing[]): HypothesisDraft {
  const readings = byDevice(meterEntries<MeterReading>(s.items.meter_readings));
  const readingOf = new Map(readings);
  const sides = (["start", "end"] as const).filter((side) => missing.some((m) => m.side === side));

  const others = sides.flatMap((side) =>
    readings
      .filter(([device, reading]) => reading[side] !== null && !missing.some((m) => m.device === device && m.side === side))
      .map(([device]) => cite(id, "meter_readings", device, side))
  );
  const own = missing.map(({ device, side }) => meterCite(id, s, device, side));
  const supports = others.length > 0 ? others : own;

  const against = new Set<string>();
  for (const { device, side } of missing) {
    const window = searched(s, readingOf.get(device), side);
    if (window) for (const pointer of coveringGaps(id, s, window)) against.add(pointer);
  }

  const whole = cite(id, "meter_readings");
  return {
    code: "meter_comms_loss",
    supports: capList(supports, whole, HYPOTHESIS_MAX_CITES),
    // A covered window lies inside one maximal gap, so a meter side adds one
    // range and this list holds at most two; the slice only states the bound.
    against: [...against].slice(0, HYPOTHESIS_MAX_CITES),
    confirmBy: "field_check",
  };
}

/** `meter_counter_reset_or_replaced`, supported by each such meter's readings; nothing in a snapshot contradicts it (evidence Q3). */
export function counterReset(id: string, s: SiteDayEvidenceRead, backwards: readonly string[]): HypothesisDraft {
  return {
    code: "meter_counter_reset_or_replaced",
    supports: capList(
      backwards.map((device) => meterCite(id, s, device)),
      cite(id, "meter_readings"),
      HYPOTHESIS_MAX_CITES
    ),
    against: [],
    confirmBy: "field_check",
  };
}
