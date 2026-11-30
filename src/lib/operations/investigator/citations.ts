/**
 * Citations as the investigator writes them: an evidence id and an RFC 6901
 * pointer into the snapshot's items (docs/investigation-evidence.md § 5).
 * Pure.
 */

/** A citation of `<evidence id>#/items/<tokens>`. Every token is a key or index of the snapshot itself. */
export function cite(evidenceId: string, ...tokens: (string | number)[]): string {
  return `${evidenceId}#/items/${tokens.join("/")}`;
}

/** A finding's list holds at most 20 citations (§ 5). */
export const FINDING_MAX_CITES = 20;

/**
 * A hypothesis's `supports` or `against` holds at most 10. § 5 allows 20 a
 * list and 120 a result; with 10 here and 20 in a finding, the most a result
 * can hold (two meter findings of 20 and three lists of 10, the other
 * findings and the `unavailable` entries) is about 100, so a result never
 * meets the cap. If § 5's caps or the number of lists change, revisit.
 */
export const HYPOTHESIS_MAX_CITES = 10;

/**
 * `entries` as they are while they fit in `max`; else the first `max - 1` and
 * `whole`, the citation of the whole item they point into, so everything in
 * it stays reachable (§ 5: "the first 19 in device-id order and the whole
 * `meter_outcomes` item, 20 in all").
 */
export function capList(entries: readonly string[], whole: string, max: number): string[] {
  return entries.length <= max ? [...entries] : [...entries.slice(0, max - 1), whole];
}

/** Device ids in the order the snapshot's builder writes them: by id. */
export function byDevice<T>(entries: readonly [string, T][]): [string, T][] {
  return [...entries].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
}
