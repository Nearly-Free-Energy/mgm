/**
 * The signals of the `notifying.delivery` watcher (NTF 3, #470; RFC #454
 * § 6): whether Notifying is working for an organization, from stored rows
 * only (fn_notifying_health, counts and times, read with the person's own
 * client).
 *
 *   - `behind`: the oldest pending delivery is more than ten minutes old,
 *     which means the notifying-deliver job has stopped or fallen behind.
 *     Critical: someone must act, or nobody is told of anything.
 *   - `failed:<topic>`: deliveries of a topic failed for good in the last
 *     seven days. Warn: notices are being lost, while others still arrive.
 *   - `unsubscribed:<topic>`: a topic whose producer is on and that nobody
 *     who would still receive it subscribes to. Info, and the person's move:
 *     subscribing resolves it.
 *
 * Each leads to the subscriptions page, the one page Notifying owns. Fixed
 * copy: a topic's title and counts, never a person, an address or a
 * channel's error. The severities follow the ladder signals and notices
 * share (RFC § 4.6).
 *
 * Pure: no server-only import, no I/O; the clock is passed in.
 */
import { MAX_SIGNALS_PER_SOURCE, type Fmt, type SignalOut } from "@/lib/gui/surface";
import type { NotifyingHealthRow } from "@/lib/types/domain";
import { subscriptionsHref } from "./names";

/** A pending delivery older than this means the delivery job has stopped or fallen behind (RFC § 6). */
export const PENDING_TOO_LONG_MS = 10 * 60_000;

export type WatchedTopic = { id: string; title: string; producerOn: boolean };

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

export function buildDeliverySignals({
  organizationId,
  topics,
  health,
  now,
  fmt,
}: {
  organizationId: string;
  /** Every registered topic, with whether its producer is on for the organization. */
  topics: readonly WatchedTopic[];
  /** fn_notifying_health's rows for the organization: one per topic with a subscription or a delivery. */
  health: readonly NotifyingHealthRow[];
  now: Date;
  fmt: Fmt;
}): SignalOut[] {
  const href = subscriptionsHref(organizationId);
  const titleOf = new Map(topics.map((t) => [t.id, t.title]));
  const title = (topic: string) => titleOf.get(topic) ?? topic;
  const byTopic = new Map(health.map((h) => [h.topic, h]));
  const signals: SignalOut[] = [];

  const oldest = health
    .map((h) => h.oldest_pending_at)
    .filter((at): at is string => typeof at === "string")
    .sort()[0];
  if (oldest && now.getTime() - Date.parse(oldest) > PENDING_TOO_LONG_MS) {
    const pending = health.reduce((n, h) => n + h.pending, 0);
    signals.push({
      id: "behind",
      kind: "alarm",
      severity: "critical",
      title: `Notices are not being sent: ${plural(pending, "delivery is", "deliveries are")} waiting`,
      facts: [fmt.datetime(oldest, "UTC")],
      href,
      at: oldest,
    });
  }

  for (const h of [...health].sort((a, b) => title(a.topic).localeCompare(title(b.topic)))) {
    if (h.failed_last_7_days > 0) {
      signals.push({
        id: `failed:${h.topic}`,
        kind: "alarm",
        severity: "warn",
        title: `${title(h.topic)}: ${plural(h.failed_last_7_days, "notice", "notices")} could not be delivered in the last 7 days`,
        href,
        at: now.toISOString(),
      });
    }
  }

  for (const t of [...topics].filter((x) => x.producerOn).sort((a, b) => a.title.localeCompare(b.title))) {
    if ((byTopic.get(t.id)?.subscribers ?? 0) === 0) {
      signals.push({
        id: `unsubscribed:${t.id}`,
        kind: "your-move",
        severity: "info",
        title: `Nobody is subscribed to ${t.title}`,
        href,
        at: now.toISOString(),
      });
    }
  }

  return signals.slice(0, MAX_SIGNALS_PER_SOURCE);
}
