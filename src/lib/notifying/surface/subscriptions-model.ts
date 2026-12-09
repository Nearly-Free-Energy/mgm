/**
 * subscriptions-model.ts — a person's own subscriptions in one organization,
 * by topic, as a `collection` view model (`notifying.subscriptions`, NTF 3,
 * #470; RFC #454 § 4.5, § 7.2).
 *
 * Pure: no server-only import, no clock, no I/O. A row is one topic on one
 * channel: the topics whose producing plugin is on for the organization,
 * each on every registered channel, and any topic the person still holds a
 * subscription to whose producer is off (shown paused, with Unsubscribe, so
 * nobody is left with a subscription they cannot see). The person's own
 * rows only: nobody's subscription, and no address, is shown to anyone
 * else (RFC § 4.5). The view's one action is the test send; each row offers
 * Subscribe (from warnings, which the person can change in the form),
 * Change and Unsubscribe as fits.
 */
import type { Fmt, LoadedModel } from "@/lib/gui/surface";
import type { OwnSubscription } from "../capability";
import type { NoticeSeverity } from "../topics";
import { SEND_TEST_ACTION, SUBSCRIBE_ACTION, UNSUBSCRIBE_ACTION } from "./names";

/** Every cell key the view emits. */
export const SUBSCRIPTIONS_KEYS = ["topic", "channel", "subscription", "from"] as const;

export const SUBSCRIPTIONS_TITLE = "Notifications";

/** Where a new subscription starts: warnings and critical notices (the site is coping, or someone must act). */
export const DEFAULT_MINIMUM_SEVERITY: NoticeSeverity = "warn";

/** A registered topic, as the page needs it. */
export type TopicSummary = { id: string; title: string; producerOn: boolean };

type Row = LoadedModel<"collection">["body"]["rows"][number];

const CHANNEL_TITLES: Readonly<Record<string, string>> = { email: "Email" };
const channelTitle = (channel: string) => CHANNEL_TITLES[channel] ?? channel;

export function buildSubscriptionsModel({
  organizationId,
  topics,
  channels,
  subscriptions,
  fmt,
}: {
  organizationId: string;
  /** Every registered topic, each with whether its producer is on for the organization. */
  topics: readonly TopicSummary[];
  /** The registered channels' ids. */
  channels: readonly string[];
  /** The caller's own subscriptions in the organization. */
  subscriptions: readonly OwnSubscription[];
  fmt: Fmt;
}): LoadedModel<"collection"> {
  const params = { id: organizationId };
  const sendTest = { action: SEND_TEST_ACTION.id, params };
  const held = new Map(subscriptions.map((s) => [`${s.topic}:${s.channel}`, s]));
  const byId = new Map(topics.map((t) => [t.id, t]));

  // The topics whose producer is on, on every channel, then any other topic the person holds.
  const pairs: { topic: string; channel: string }[] = [];
  for (const topic of [...topics].filter((t) => t.producerOn).sort((a, b) => a.title.localeCompare(b.title) || a.id.localeCompare(b.id))) {
    for (const channel of [...channels].sort()) pairs.push({ topic: topic.id, channel });
  }
  const listed = new Set(pairs.map((p) => `${p.topic}:${p.channel}`));
  for (const s of [...subscriptions].sort((a, b) => a.topic.localeCompare(b.topic) || a.channel.localeCompare(b.channel))) {
    if (!listed.has(`${s.topic}:${s.channel}`)) pairs.push({ topic: s.topic, channel: s.channel });
  }

  const rows: Row[] = pairs.map(({ topic, channel }) => {
    const subscription = held.get(`${topic}:${channel}`);
    const registered = byId.get(topic);
    const producerOn = registered?.producerOn ?? false;
    const key = { topic, channel };
    const state = !subscription ? "not_subscribed" : producerOn ? "subscribed" : "paused";
    const actions = !subscription
      ? [{ action: SUBSCRIBE_ACTION.id, params, prefill: { ...key, minimum_severity: DEFAULT_MINIMUM_SEVERITY } }]
      : producerOn
        ? [
            { action: SUBSCRIBE_ACTION.id, params, prefill: { ...key, minimum_severity: subscription.minimum_severity }, label: "Change" },
            { action: UNSUBSCRIBE_ACTION.id, params, prefill: key },
          ]
        : [{ action: UNSUBSCRIBE_ACTION.id, params, prefill: key }];
    return {
      id: `${topic}:${channel}`,
      cells: {
        topic: fmt.text(registered?.title ?? topic),
        channel: fmt.text(channelTitle(channel)),
        subscription: fmt.status("noticeSubscription", state),
        from: subscription ? fmt.status("noticeSeverity", subscription.minimum_severity) : fmt.empty(),
      },
      actions,
    };
  });

  return {
    title: SUBSCRIPTIONS_TITLE,
    subtitle: "Your own subscriptions in this organization. Nobody else sees them or your address.",
    actions: [sendTest],
    body: {
      columns: [
        { key: "topic", label: "Topic", type: "text", priority: 1 },
        { key: "subscription", label: "Subscription", type: "status", priority: 1 },
        { key: "from", label: "From", type: "status", priority: 1 },
        { key: "channel", label: "Channel", type: "text", priority: 2 },
      ],
      rows,
      empty: {
        title: "Nothing to subscribe to yet",
        text: "Notifying sends the notices other plugins hand over, such as a site's incidents. None of the plugins turned on for this organization offers one yet. You can still send yourself a test notice to check that MGM reaches you.",
        action: sendTest,
      },
    },
  };
}
