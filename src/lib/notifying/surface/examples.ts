import "server-only";

/**
 * Fixtures for Notifying's view and watcher (NTF 3, #470), so every GUI can
 * be tested against them and gui-surface.test.ts checks them as a loader's
 * answer. Built at import the way the loader and the watcher build them,
 * with a fixed clock and the same pure models. Synthetic: no real
 * organization, person or address, and topics no producer registers yet.
 */
import type { ActionRef, ModelOf } from "@/lib/gui/contract";
import { createFmt } from "@/lib/gui/fmt";
import type { ActionLink, LoadedModel, SignalOut } from "@/lib/gui/surface";
import { NOTIFYING_DISABLED_MESSAGE } from "../errors";
import { buildDeliverySignals } from "./delivery-signals-model";
import { SEND_TEST_ACTION, SUBSCRIBE_ACTION, SUBSCRIPTIONS_VIEW, UNSUBSCRIBE_ACTION } from "./names";
import { buildSubscriptionsModel, type TopicSummary } from "./subscriptions-model";

const fmt = createFmt({ locale: "en-GB" });
const ORG = { id: "0e700000-0000-4000-8000-000000000001", name: "Example Energy" };
const NOW = new Date("2026-12-09T09:00:00Z");

const TOPICS: readonly TopicSummary[] = [
  { id: "monitoring.incident", title: "Site incidents", producerOn: true },
  { id: "monitoring.digest", title: "Daily digest", producerOn: false },
];

const TITLES: Readonly<Record<string, string>> = {
  [SUBSCRIBE_ACTION.id]: SUBSCRIBE_ACTION.title,
  [UNSUBSCRIBE_ACTION.id]: UNSUBSCRIBE_ACTION.title,
  [SEND_TEST_ACTION.id]: SEND_TEST_ACTION.title,
};

/** The models as the loader returns them, before the host fills its fields. */
export const SUBSCRIPTIONS_LOADED_EXAMPLES: readonly LoadedModel<"collection">[] = [
  // Subscribed to site incidents from warnings; a digest subscription whose producer is off, paused.
  buildSubscriptionsModel({
    organizationId: ORG.id,
    topics: TOPICS,
    channels: ["email"],
    subscriptions: [
      { topic: "monitoring.incident", channel: "email", minimum_severity: "warn", created_at: "2026-12-08T10:00:00Z", updated_at: "2026-12-08T10:00:00Z" },
      { topic: "monitoring.digest", channel: "email", minimum_severity: "info", created_at: "2026-12-08T10:00:00Z", updated_at: "2026-12-08T10:00:00Z" },
    ],
    fmt,
  }),
  // A topic nobody here subscribes to yet.
  buildSubscriptionsModel({ organizationId: ORG.id, topics: TOPICS, channels: ["email"], subscriptions: [], fmt }),
  // No topic registered yet: the empty state, which keeps the test send.
  buildSubscriptionsModel({ organizationId: ORG.id, topics: [], channels: ["email"], subscriptions: [], fmt }),
];

/** A loader's action link as the host resolves it for a person: labelled, enabled unless the plugin is off. */
const resolveLink =
  (disabled: boolean) =>
  (link: ActionLink): ActionRef => ({
    ...link,
    label: link.label ?? TITLES[link.action],
    ...(disabled ? { enabled: false, reason: NOTIFYING_DISABLED_MESSAGE } : { enabled: true }),
  });

/** A loaded model with the fields the host fills, as a GUI receives it; `disabled` as while Notifying is off. */
function asReceived(loaded: LoadedModel<"collection">, disabled = false): ModelOf<"collection"> {
  const ref = resolveLink(disabled);
  const { empty } = loaded.body;
  return {
    ...loaded,
    type: "view",
    view: SUBSCRIPTIONS_VIEW,
    kind: "collection",
    org: ORG.id,
    trail: [{ label: ORG.name, href: `/organizations/${ORG.id}` }],
    links: loaded.links ?? [],
    attached: [],
    // The host fills the entity from the path when a loader gives none.
    entity: { kind: "organization", id: ORG.id, label: ORG.name },
    // The gate's notice, as shownNotice in src/lib/gui/host/server/view.ts puts it while the plugin is off.
    ...(disabled ? { notice: { tone: "warning" as const, text: NOTIFYING_DISABLED_MESSAGE } } : {}),
    actions: loaded.actions.map(ref),
    body: {
      ...loaded.body,
      rows: loaded.body.rows.map((row) => ({ ...row, actions: row.actions.map(ref) })),
      empty: { title: empty.title, ...(empty.text ? { text: empty.text } : {}), ...(empty.action ? { action: ref(empty.action) } : {}) },
    },
  };
}

export const SUBSCRIPTIONS_EXAMPLES: readonly ModelOf<"collection">[] = [
  asReceived(SUBSCRIPTIONS_LOADED_EXAMPLES[0]),
  asReceived(SUBSCRIPTIONS_LOADED_EXAMPLES[1]),
  asReceived(SUBSCRIPTIONS_LOADED_EXAMPLES[2]),
  // While Notifying is off: the subscriptions are still listed, and every action is disabled.
  asReceived(SUBSCRIPTIONS_LOADED_EXAMPLES[0], true),
];

/** Each of the watcher's three signals: deliveries waiting too long, failures, and a topic nobody subscribes to. */
export const DELIVERY_EXAMPLES: readonly SignalOut[] = buildDeliverySignals({
  organizationId: ORG.id,
  topics: TOPICS,
  health: [
    {
      topic: "monitoring.incident",
      subscribers: 0,
      pending: 3,
      oldest_pending_at: "2026-12-09T08:30:00Z",
      failed_last_7_days: 2,
      last_sent_at: "2026-12-08T18:00:00Z",
    },
  ],
  now: NOW,
  fmt,
});
