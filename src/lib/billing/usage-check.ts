/**
 * Whether usage typed by hand looks far above what is usual for the tenant
 * or the tariff, so the answer can ask the person to check the readings: a
 * decimal slip (1234567 for 1234.567) bills a tenant thousands of times
 * over. It refuses nothing and changes no bill; the bill-from-readings route
 * adds a sentence to its message (#287). A real meter can exceed it, after
 * a long period or a new appliance, so it is a prompt to look, not a limit.
 *
 * Usage is far above usual when it is more than FAR_ABOVE_FACTOR times the
 * smaller of two marks, each used only when there is one and it is above
 * zero: where the tariff's top tier starts, and the tenant's largest earlier
 * bill. With neither, nothing is flagged.
 */
import type { TierConfig } from "@/lib/types/domain";

export const FAR_ABOVE_FACTOR = 10;

export const FAR_ABOVE_USUAL_COPY =
  "This is far above usual for this tenant or tariff: check the readings, and regenerate the bill if they are wrong.";

/** Where the top tier starts: its min_kwh, or else the last finite max_kwh. Null when neither is above zero. */
export function topTierStart(tiers: readonly Pick<TierConfig, "min_kwh" | "max_kwh">[]): number | null {
  const last = tiers.at(-1);
  if (last && Number.isFinite(last.min_kwh) && last.min_kwh > 0) return last.min_kwh;
  const ceilings = tiers.map((t) => t.max_kwh).filter((m): m is number => typeof m === "number" && Number.isFinite(m) && m > 0);
  return ceilings.length > 0 ? ceilings[ceilings.length - 1] : null;
}

export function farAboveUsual(usageKwh: number, tiers: readonly Pick<TierConfig, "min_kwh" | "max_kwh">[], largestEarlierKwh: number | null): boolean {
  const marks = [topTierStart(tiers), largestEarlierKwh].filter((m): m is number => typeof m === "number" && Number.isFinite(m) && m > 0);
  if (marks.length === 0 || !Number.isFinite(usageKwh)) return false;
  return usageKwh > FAR_ABOVE_FACTOR * Math.min(...marks);
}
