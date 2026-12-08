/**
 * Citation support, the grounding measure of docs/agent-evaluation.md § 5:
 * whether each finding and hypothesis an arm reports cites the evidence the
 * deterministic investigator cites for the same category or code. The
 * database already refuses a citation that does not resolve in the
 * operation's own evidence (20261126210000_operation_result.sql, header item
 * 4); this asks whether it cites the right item.
 *
 * The reference is the deterministic investigator's result on the same case:
 * the same pinned microgrid and day, captured from the same fixture seed, so
 * the same evidence items under another evidence id. A citation is compared
 * by its pointer, the part after `#` (`/items/no_data/ruledOut/0`), never by
 * the evidence id, which differs between operations.
 *
 * A claim is supported when every pointer the reference cites for it is
 * matched by a pointer the claim cites that is the same, inside it or around
 * it (`/items/no_data` matches `/items/no_data/ranges/0` either way round),
 * so citing an item more or less finely is not held against an arm, but
 * citing another meter's outcome is. One limit on coarser: where the
 * reference names one member of a device-keyed item
 * (`/items/meter_outcomes/<device>`), the claim must name that member or
 * something inside it, since citing the whole item cites every meter and
 * would let a claim that cites them all pass (C15). And a citation names at
 * least one item (`/items/<item>`): `#` or `#/items` cites nothing in
 * particular and covers no reference pointer. The result schema
 * (`RESULT_CITATION_RE`) and `fn_operation_result` already refuse such a
 * citation, so no stored result holds one; the check keeps this measure
 * sound for a result that was never parsed. A finding's citations are its `cites`; a
 * hypothesis's are its `supports` and `against` together. `unavailable` holds
 * no claim, so it is not compared. A claim the reference does not make has
 * nothing to compare with: it is counted apart, as unreferenced, and is
 * already an extra member of the findings or hypotheses set (§ 5), so it is
 * not counted as unsupported too.
 *
 * Pure: no file, clock, network or model.
 */
import type { SiteDayResult } from "../site-day-result";

export type CitationSupport = {
  /** Findings and hypotheses the result reports. */
  claims: number;
  /** Claims the reference also makes, whose citations miss an item the reference cites. */
  unsupported: number;
  /** Claims the reference does not make, so nothing is compared. */
  unreferenced: number;
};

/** The pointer of a citation inside its evidence (`/items/…`), without the evidence id. */
const pointerOf = (citation: string): string => citation.slice(citation.indexOf("#") + 1);

/**
 * The evidence items whose other keys are device ids: `DEVICE_KEYED` in
 * src/lib/metering/site-day-evidence.ts, written here because this library
 * imports only pure modules (purity.test.ts). citation-support.test.ts fails
 * while the two differ, so a new device-keyed item is added to both.
 */
export const CITED_DEVICE_KEYED: ReadonlySet<string> = new Set(["meter_readings", "meter_outcomes"]);

/** `/items/<item>/<device>` when `pointer` names one member of a device-keyed item, else null. */
function memberOf(pointer: string): string | null {
  const [, items, item, key] = pointer.split("/");
  if (items !== "items" || !CITED_DEVICE_KEYED.has(item) || key === undefined || key === "c" || key === "k") return null;
  return `/items/${item}/${key}`;
}

/** A pointer that names at least one item: `/items/<item>`, or something inside it. */
const ITEM_POINTER = /^\/items\/[^/]+(?:\/|$)/;

/** `have` cites `want`: the same item, or one inside the other, but never the whole of a device-keyed item for one member, and never less than one item. */
function related(have: string, want: string): boolean {
  if (!ITEM_POINTER.test(have)) return false;
  if (have === want || have.startsWith(`${want}/`)) return true;
  if (!want.startsWith(`${have}/`)) return false;
  const member = memberOf(want);
  return member === null || have === member || have.startsWith(`${member}/`);
}

/** True when every pointer of `reference` is matched by one of `cited`. */
function covers(cited: readonly string[], reference: readonly string[]): boolean {
  const pointers = cited.map(pointerOf);
  return reference.map(pointerOf).every((want) => pointers.some((have) => related(have, want)));
}

/** `result`'s claims checked against `reference`, the deterministic investigator's result on the same case. */
export function citationSupport(result: SiteDayResult, reference: SiteDayResult): CitationSupport {
  let unsupported = 0;
  let unreferenced = 0;
  for (const finding of result.findings) {
    const ref = reference.findings.find((f) => f.cat === finding.cat);
    if (!ref) unreferenced += 1;
    else if (!covers(finding.cites, ref.cites)) unsupported += 1;
  }
  for (const hypothesis of result.hypotheses) {
    const ref = reference.hypotheses.find((h) => h.code === hypothesis.code);
    if (!ref) unreferenced += 1;
    else if (!covers([...hypothesis.supports, ...hypothesis.against], [...ref.supports, ...ref.against])) unsupported += 1;
  }
  return { claims: result.findings.length + result.hypotheses.length, unsupported, unreferenced };
}
