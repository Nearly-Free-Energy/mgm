/**
 * Whether usage typed by hand looks far above what is usual for the tenant
 * or the tariff, so the answer can ask the person to check the readings: a
 * decimal slip (1234567 for 1234.567) bills a tenant thousands of times
 * over. It refuses nothing and changes no bill; the bill-from-readings route
 * adds a sentence to its message (#287). A real meter can exceed it, after
 * a long period or a new appliance, so it is a prompt to look, not a limit.
 *
 * Usage is far above usual when it is more than FAR_ABOVE_FACTOR times a
 * mark: the tenant's largest earlier bill when there is one above zero, and
 * otherwise where the tariff's top tier starts. The tenant's own history
 * comes first, so a tenant who always uses far more than the top tier's
 * start (a shop on a residential tariff) is not warned on every bill, which
 * would teach people to skip the sentence (Hillary on #351). With no mark,
 * nothing is flagged.
 */
export const FAR_ABOVE_FACTOR = 10;

export const FAR_ABOVE_USUAL_COPY =
  "This is far above usual for this tenant or tariff: check the readings, and regenerate the bill if they are wrong.";

type TierBounds = { min_kwh: unknown; max_kwh: unknown };

/** A tier bound as a number above zero, whether stored as a number or a numeric string; else null. */
const positive = (v: unknown): number | null => {
  const n = typeof v === "number" ? v : typeof v === "string" && v.trim() !== "" ? Number(v) : Number.NaN;
  return Number.isFinite(n) && n > 0 ? n : null;
};

/**
 * Where the top tier starts: the largest min_kwh, or else the largest finite
 * max_kwh, whatever order the tiers are stored in. Null when no bound is
 * above zero.
 */
export function topTierStart(tiers: readonly TierBounds[]): number | null {
  const starts = tiers.map((t) => positive(t.min_kwh)).filter((n): n is number => n !== null);
  if (starts.length > 0) return Math.max(...starts);
  const ceilings = tiers.map((t) => positive(t.max_kwh)).filter((n): n is number => n !== null);
  return ceilings.length > 0 ? Math.max(...ceilings) : null;
}

export function farAboveUsual(usageKwh: number, tiers: readonly TierBounds[], largestEarlierKwh: number | null): boolean {
  if (!Number.isFinite(usageKwh)) return false;
  const mark = positive(largestEarlierKwh) ?? topTierStart(tiers);
  return mark !== null && usageKwh > FAR_ABOVE_FACTOR * mark;
}
