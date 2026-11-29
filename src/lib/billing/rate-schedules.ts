/**
 * Whether a rate schedule sent to POST /api/rate-schedules or PUT
 * /api/rate-schedules/[id] is the microgrid's newest version already, so
 * the route stores nothing (#310). That is what makes a second identical
 * send of `billing.create-rate-schedule` or `billing.revise-rate-schedule`
 * write nothing, the repeat "safe" those actions declare
 * (../billing/surface.ts).
 *
 * "Newest" is the version with the latest created_at, the latest id among
 * equal ones (`created_at DESC, id DESC`): the one the Rates page loads into
 * TierEditor and the one a new billing period pins
 * (fn_pin_billing_period_rate_schedule, fn_guard_period_tariff). The routes
 * order the same way. If any of them comes to choose another way, choose
 * the same way here.
 *
 * Client-safe: no imports.
 */

/** A rate_schedules row's figures, as read: JSONB tiers, and numeric columns as PostgREST answers them. */
export type StoredSchedule = { tiers: unknown; service_charge: unknown; tax_rate: unknown; service_charge_description?: unknown };

/** What the routes parsed (CreateRateScheduleBody or ReviseRateScheduleBody in ./schemas.ts). */
export type SentSchedule = {
  tiers: readonly { label?: string; min_kwh: number; max_kwh: number | null; rate_per_kwh: number }[];
  service_charge: number;
  tax_rate: number;
};

/**
 * Two tiers are the same when they have the same keys with the same values.
 * A stored tier with another key, which version 1 of the bodies kept, is not
 * the same as one sent without it, so saving it again stores a clean
 * version.
 */
function sameTier(stored: unknown, sent: SentSchedule["tiers"][number]): boolean {
  if (stored === null || typeof stored !== "object" || Array.isArray(stored)) return false;
  const row = stored as Record<string, unknown>;
  const keys = Object.keys(row);
  const sentKeys = Object.keys(sent) as (keyof typeof sent)[];
  return keys.length === sentKeys.length && sentKeys.every((key) => Object.hasOwn(row, key) && row[key] === sent[key]);
}

/**
 * Whether `sent` is exactly `stored`: the same tiers in the same order,
 * service charge and tax rate, and no service charge description, which
 * the routes never set, so a version they store has none.
 */
export function sameSchedule(stored: StoredSchedule, sent: SentSchedule): boolean {
  if ((stored.service_charge_description ?? null) !== null) return false;
  if (Number(stored.service_charge) !== sent.service_charge || Number(stored.tax_rate) !== sent.tax_rate) return false;
  if (!Array.isArray(stored.tiers) || stored.tiers.length !== sent.tiers.length) return false;
  return sent.tiers.every((tier, i) => sameTier((stored.tiers as unknown[])[i], tier));
}
