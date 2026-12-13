/**
 * The zone a site day is read in: one resolver for the site reads
 * (`openSiteQuery` in capability.ts) and for the operations capability's
 * creation step (src/lib/operations/capability.ts), so the two cannot drift.
 * The database re-checks the pair on creation (`fn_operation_create`,
 * 20261126190000, header item 8): it accepts a `microgrid` pair only for the
 * stored zone, and a `fallback` pair only for UTC.
 *
 * Pure: no clock, no database, no server-only import.
 */
import { validateTimezone } from "@/lib/validation/timezone";
import type { SiteDayZone } from "./site-day-evidence";

/**
 * The microgrid's stored zone when `validateTimezone` accepts it
 * (`microgrid`), else UTC (`fallback`). `stored` is the column as stored:
 * null when the microgrid has none. A failed read of the column is not a
 * missing zone: the caller refuses it before asking (`getMicrogridTimezone`
 * throws), as `openSiteQuery` does.
 *
 * If this stops falling back to UTC, or stops using `validateTimezone`,
 * change fn_operation_create's zone rule in a new migration with it.
 */
export function resolveSiteZone(stored: string | null): { timezone: string; zone: SiteDayZone["zone"] } {
  const valid = stored && !validateTimezone(stored) ? stored : null;
  return { timezone: valid ?? "UTC", zone: valid ? "microgrid" : "fallback" };
}
