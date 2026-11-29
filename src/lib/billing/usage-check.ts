/**
 * Whether usage typed by hand looks far above what is usual for the tenant
 * or the tariff, so the person checks the readings before the bill is
 * written: a decimal slip (1234567 for 1234.567) bills a tenant thousands of
 * times over. A real meter can exceed it, after a long period or a new
 * appliance, so it is a prompt to look, not a limit: billing.bill-from-readings'
 * confirmation asks for FAR_ABOVE_ACKNOWLEDGEMENT, and its route refuses
 * far-above usage without it (FAR_ABOVE_UNACKNOWLEDGED_CODE), which the GUI
 * host answers by preparing the action again (#287). The acknowledgement
 * counts only with the digest of the readings it was given for
 * (usageDigest).
 *
 * Usage is far above usual when it is more than FAR_ABOVE_FACTOR times a
 * mark: the tenant's largest bill in another period when there is one above
 * zero, and otherwise where the tariff's top tier starts. The tenant's own
 * history comes first, so a tenant who always uses far more than the top
 * tier's start (a shop on a residential tariff) is not warned on every bill,
 * which would teach people to tick the box without looking (Hillary on
 * #351). An earlier slip that was billed becomes the mark and can hide the
 * next one; regenerating the wrong bill removes it. With no mark, nothing is
 * flagged.
 */
import { createHash } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";

export const FAR_ABOVE_FACTOR = 10;

/** The acknowledgement's id, which the route looks for in `confirmation.acknowledged`. */
export const FAR_ABOVE_ACKNOWLEDGEMENT = "usage_far_above_usual";

export const FAR_ABOVE_USUAL_COPY =
  "This usage is far above usual for this tenant or tariff. Check the readings: a misplaced decimal point bills the tenant many times over.";

export const FAR_ABOVE_ACKNOWLEDGEMENT_LABEL = "I have checked the readings, and the usage is right.";

/** The route's 409 code for far-above usage sent without the acknowledgement; the action lists it in prepareAgainOn. */
export const FAR_ABOVE_UNACKNOWLEDGED_CODE = "billing_usage_unacknowledged";

export const FAR_ABOVE_UNACKNOWLEDGED_COPY =
  "This usage is far above usual for this tenant or tariff. Check the readings, and confirm that the usage is right to bill it.";

/**
 * The digest that binds the acknowledgement to the readings it was given
 * for: the period, the tenant and the usage to the engine's 3 decimal
 * places, hashed. Prepare puts it in the step's ceremony, the host sends it
 * back as `confirmation.digest`, and the route takes the acknowledgement only
 * with the digest of the readings it is sent, so a tick for one set of
 * readings is not taken for another (Hillary on #360). It binds, it does not
 * authenticate: anyone may compute it, as anyone may tick the box.
 */
export function usageDigest(ids: { periodId: string; tenantId: string }, usageKwh: number): string {
  const text = `${ids.periodId}|${ids.tenantId}|${usageKwh.toFixed(3)}`;
  return `v1:${createHash("sha256").update(text).digest("hex")}`;
}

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

export type UsualMarks = { tiers: TierBounds[]; largestEarlierKwh: number | null };

const tiersOf = (value: unknown): TierBounds[] =>
  Array.isArray(value) ? value.filter((t): t is TierBounds => t !== null && typeof t === "object") : [];

/**
 * What a first bill for `tenantId` in `periodId` is measured against, read
 * before the bill is written, through the caller's own client: the tenant's
 * largest bill in any other period, and, only when that is not above zero,
 * the tiers of the tariff the bill would be priced with. Null when a read
 * fails.
 *
 * That tariff is the period's pin once it has a bill, and otherwise the
 * microgrid's newest rate schedule, which is what
 * fn_pin_billing_period_rate_schedule (migration 20260929070611) pins to an
 * empty draft; if that function comes to choose differently, revisit.
 */
export async function readUsualMarks(
  supabase: SupabaseClient,
  ids: { periodId: string; tenantId: string },
): Promise<UsualMarks | null> {
  const earlier = await supabase
    .from("billing_line_items")
    .select("usage_kwh")
    .eq("tenant_id", ids.tenantId)
    .neq("billing_period_id", ids.periodId)
    .order("usage_kwh", { ascending: false, nullsFirst: false })
    .limit(1)
    .maybeSingle<{ usage_kwh: number | string | null }>();
  if (earlier.error) return null;
  const largestEarlierKwh = earlier.data?.usage_kwh == null ? null : Number(earlier.data.usage_kwh);
  if (positive(largestEarlierKwh) !== null) return { tiers: [], largestEarlierKwh };

  const period = await supabase
    .from("billing_periods")
    .select("microgrid_id, rate_schedule_id")
    .eq("id", ids.periodId)
    .maybeSingle<{ microgrid_id: string; rate_schedule_id: string | null }>();
  if (period.error) return null;
  if (!period.data) return { tiers: [], largestEarlierKwh };
  const billed = await supabase.from("billing_line_items").select("id").eq("billing_period_id", ids.periodId).limit(1);
  if (billed.error) return null;
  const pinned = (billed.data ?? []).length > 0 ? period.data.rate_schedule_id : null;
  const schedule = pinned
    ? await supabase.from("rate_schedules").select("tiers").eq("id", pinned).maybeSingle<{ tiers: unknown }>()
    : await supabase
        .from("rate_schedules")
        .select("tiers")
        .eq("microgrid_id", period.data.microgrid_id)
        .order("created_at", { ascending: false })
        .order("id", { ascending: false })
        .limit(1)
        .maybeSingle<{ tiers: unknown }>();
  if (schedule.error) return null;
  return { tiers: tiersOf(schedule.data?.tiers), largestEarlierKwh };
}
