/**
 * The notifying.delivery watcher's signals (NTF 3, #470; RFC #454 § 6).
 */
import { describe, expect, it } from "vitest";
import { createFmt } from "@/lib/gui/fmt";
import type { NotifyingHealthRow } from "@/lib/types/domain";
import { buildDeliverySignals } from "../delivery-signals-model";

const fmt = createFmt({ locale: "en-GB" });
const ORG = "0e700000-0000-4000-8000-000000000001";
const NOW = new Date("2026-12-09T09:00:00Z");
const HREF = `/organizations/${ORG}/notifications`;
const TOPICS = [
  { id: "monitoring.incident", title: "Site incidents", producerOn: true },
  { id: "monitoring.digest", title: "Daily digest", producerOn: false },
];
// The generated type says string for every column a function returns; the function answers NULL for a time it has not got.
const NONE = null as unknown as string;
const health = (over: Partial<NotifyingHealthRow> = {}): NotifyingHealthRow => ({
  topic: "monitoring.incident",
  subscribers: 1,
  pending: 0,
  oldest_pending_at: NONE,
  failed_last_7_days: 0,
  last_sent_at: NONE,
  ...over,
});
const build = (rows: NotifyingHealthRow[]) => buildDeliverySignals({ organizationId: ORG, topics: TOPICS, health: rows, now: NOW, fmt });

describe("buildDeliverySignals", () => {
  it("says nothing while every topic whose producer is on has a subscriber and nothing is stuck or failed", () => {
    expect(build([health()])).toEqual([]);
  });

  it("reports a topic whose producer is on and nobody subscribes to, and none whose producer is off", () => {
    expect(build([])).toEqual([
      {
        id: "unsubscribed:monitoring.incident",
        kind: "your-move",
        severity: "info",
        title: "Nobody is subscribed to Site incidents",
        href: HREF,
        at: NOW.toISOString(),
      },
    ]);
    expect(build([health({ subscribers: 0 })]).map((s) => s.id)).toEqual(["unsubscribed:monitoring.incident"]);
  });

  it("reports deliveries failed for good in the last seven days", () => {
    expect(build([health({ failed_last_7_days: 1 })])).toEqual([
      {
        id: "failed:monitoring.incident",
        kind: "alarm",
        severity: "warn",
        title: "Site incidents: 1 notice could not be delivered in the last 7 days",
        href: HREF,
        at: NOW.toISOString(),
      },
    ]);
  });

  // fn_notifying_health answers oldest_pending_at only for a delivery due for more than ten minutes
  // (20261209130000 item 12; notifying_deliver.test.ts pins that rule), so the model reads no clock.
  it("reports deliveries as stuck, critical, exactly when health names an overdue one, and not for pending deliveries none of which is overdue", () => {
    const old = new Date(NOW.getTime() - 3 * 3_600_000).toISOString();
    // Pending, waiting out a backoff or not due yet: health gives no time.
    expect(build([health({ pending: 2 })])).toEqual([]);
    const [behind] = build([health({ pending: 2, oldest_pending_at: old })]);
    expect(behind).toMatchObject({
      id: "behind",
      kind: "alarm",
      severity: "critical",
      title: "Notices are not being sent: 2 deliveries are waiting",
      href: HREF,
      at: old,
    });
    expect(behind.facts?.[0]).toMatchObject({ t: "datetime", v: old });
  });

  it("orders what is stuck before what failed before what nobody receives", () => {
    const old = new Date(NOW.getTime() - 20 * 60_000).toISOString();
    expect(build([health({ subscribers: 0, pending: 1, oldest_pending_at: old, failed_last_7_days: 3 })]).map((s) => s.id)).toEqual([
      "behind",
      "failed:monitoring.incident",
      "unsubscribed:monitoring.incident",
    ]);
  });
});
