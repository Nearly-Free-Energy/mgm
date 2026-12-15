/**
 * The signals of the `erpnext.attention` watcher (RFC #494 § 6.3): what
 * about an organization's ERPNext postings needs a person, from stored rows
 * only.
 *
 *   - `attention`: postings blocked or failed, and invoices held for a
 *     customer that is (`customer_blocked`, ADR-012 D36; the postings
 *     page's filter, POSTING_FILTERS), of the kinds that are on
 *     (attentionOn, D38). Critical: nothing records them until a person
 *     retries them or fixes the books, and the books and MGM disagree
 *     meanwhile. One of a kind that is off is left out, as `waiting`
 *     leaves it out: no one can retry it until its kind is on again
 *     (erpnext_retry_mode_off), so it would be a critical signal nobody
 *     can clear. The filter still lists it.
 *   - `waiting`: postings of a kind that is on, pending or held for more
 *     than a day, that wait for the job (fn_erpnext_waiting_count: not an
 *     invoice before the cut-over, which is skipped, nor one held for its
 *     customer). Warn: the job has not got to them, or the mapping holds
 *     them. A kind that is off is left out, so turning it off does not warn
 *     forever.
 *   - `untested`: a kind is on and the connection, as it stands, has not
 *     passed its test, so the job takes nothing. Warn.
 *   - `stopped`: a kind is on and the last run stopped for the books or the
 *     mapping. Warn. A run cut off by time or a change (`incomplete`,
 *     `stale`) is not a problem a person must look at.
 *
 * Each leads to a page the plugin owns: the postings (by filter) or the
 * setup page. Fixed copy and counts, never a name or the books' words.
 *
 * Pure: no server-only import, no I/O; the clock is passed in.
 */
import { MAX_SIGNALS_PER_SOURCE, type SignalOut } from "@/lib/gui/surface";
import type { ErpnextSetup } from "../capability";
import { attentionOn, type PostingCounts } from "../repository";
import type { SyncStateCode } from "../sync-codes";
import { postingsHref, setupHref } from "./names";
import { QUIET_SYNC_CODES, SYNC_STOP_MESSAGES } from "./posting-copy";

/** How long a posting may wait before the watcher says so. */
export const WAITING_WARN_AFTER_MS = 24 * 60 * 60 * 1000;

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

export function buildAttentionSignals({
  organizationId,
  setup,
  counts,
  now,
}: {
  organizationId: string;
  setup: ErpnextSetup;
  /** With `waitingBefore` counted for the kinds that are on, WAITING_WARN_AFTER_MS before now. */
  counts: PostingCounts;
  now: Date;
}): SignalOut[] {
  const at = now.toISOString();
  const signals: SignalOut[] = [];
  const c = setup.connection;
  const on = c !== null && (c.customers_mode !== "off" || c.invoices_mode !== "off");

  const attention = attentionOn(counts, c);
  if (attention > 0) {
    signals.push({
      id: "attention",
      kind: "your-move",
      severity: "critical",
      title: `ERPNext: ${plural(attention, "posting needs", "postings need")} attention`,
      href: postingsHref(organizationId, { show: "attention" }),
      at,
    });
  }
  if (on && !c.verified) {
    signals.push({
      id: "untested",
      kind: "your-move",
      severity: "warn",
      title: "ERPNext: the connection has not passed its test, so nothing is recorded",
      href: setupHref(organizationId),
      at,
    });
  }
  const last = setup.sync?.last_code as SyncStateCode | null | undefined;
  if (on && c.verified && last && !QUIET_SYNC_CODES.has(last)) {
    signals.push({
      id: "stopped",
      kind: "alarm",
      severity: "warn",
      title: `ERPNext: the last run stopped. ${SYNC_STOP_MESSAGES[last] ?? ""}`.trim(),
      href: setupHref(organizationId),
      at: setup.sync?.last_attempt_at ?? at,
    });
  }
  if (on && (counts.waitingBefore ?? 0) > 0) {
    signals.push({
      id: "waiting",
      kind: "alarm",
      severity: "warn",
      title: `ERPNext: ${plural(counts.waitingBefore ?? 0, "posting has", "postings have")} waited more than a day`,
      href: postingsHref(organizationId, { show: "waiting" }),
      at,
    });
  }
  return signals.slice(0, MAX_SIGNALS_PER_SOURCE);
}
