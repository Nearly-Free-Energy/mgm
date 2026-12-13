/**
 * The notice topic contract and its root registry, `noticeTopics` (RFC #454
 * § 4.6; ADR-011 decision 2).
 *
 * A producer (Monitoring's platform plugin, MON 5) registers a topic here:
 * its id, namespaced by the producer's alias (`monitoring.incident`); its
 * producing plugin; its audience; its events; the closed shape of its facts
 * (numbers and codes) and labels (the few display names it declares); and
 * its renderer, a pure function with fixed copy. Notifying renders a notice
 * at send time after parsing its facts and labels against the topic's shape
 * (NTF 2). This is the one Notifying module a producer imports (RFC § 3.3),
 * so it stays client-safe: no server import, no runtime, no database.
 *
 * The registry is mirrored in SQL by the topic CHECKs on
 * notifying_subscriptions and notifying_notices (20261208150000 header item
 * 2), and __tests__/registries.test.ts builds the runtime root and fails
 * while the ids registered here and the newest migration's lists differ. No
 * topic is registered yet.
 */
import type { z } from "zod";
import { getBundledPlugin, type MgmPluginName } from "@/lib/plugins/bundled";

/**
 * The one severity ladder signals and mail share (RFC § 4.6): critical (someone
 * must act), warn (the site is coping), info. Ordered lowest first. The
 * database writes the same three values in the CHECKs on
 * notifying_subscriptions.minimum_severity and notifying_notices.severity and
 * in fn_notifying_enqueue's fan-out; if the ladder changes, change them in a
 * new migration.
 */
export const NOTICE_SEVERITIES = ["info", "warn", "critical"] as const;
export type NoticeSeverity = (typeof NOTICE_SEVERITIES)[number];

/** Whether a notice of `severity` reaches a subscription from `minimum` on. */
export function severityMeets(severity: NoticeSeverity, minimum: NoticeSeverity): boolean {
  return NOTICE_SEVERITIES.indexOf(severity) >= NOTICE_SEVERITIES.indexOf(minimum);
}

/**
 * Who may receive a topic (RFC § 4.5). Only `staff` is built: org-wide
 * fan-out, the subscribe function's `user_can_access_org` check and the
 * claim's staff re-check are its rules. `tenant` is named so that the
 * registry can refuse it by name; it waits for its own RFC and consent
 * decision.
 */
export type NoticeAudience = "staff" | "tenant";
export const BUILT_NOTICE_AUDIENCES: readonly NoticeAudience[] = ["staff"];

/** A topic id: the producer's alias, a dot, and the topic's own name. */
export const NOTICE_TOPIC_ID_RE = /^[a-z][a-z0-9-]*\.[a-z][a-z0-9-]*$/;

/**
 * An event's name. The database holds a notice's event to the same shape
 * (notifying_notices_event_shape, fn_notifying_enqueue); change both together.
 */
export const NOTICE_EVENT_RE = /^[a-z][a-z_]{0,31}$/;

/** What a topic's renderer returns: fixed copy, and the path of the page it links to. */
export type RenderedNotice = {
  subject: string;
  body: string;
  /** A path under MGM's own origin, such as /microgrids/<id>/incidents/<id>. */
  linkPath: string;
};

export type NoticeRenderInput<F, L> = {
  event: string;
  severity: NoticeSeverity;
  facts: F;
  labels: L;
};

export interface NoticeTopic<F = unknown, L = unknown> {
  /** Namespaced by the producing plugin's alias, as `monitoring.incident`. */
  id: string;
  /**
   * What a person subscribes to, as the subscriptions page and the
   * notifying.delivery watcher name it (NTF 3, #470): a short noun phrase,
   * fixed copy, such as "Site incidents".
   */
  title: string;
  /** The plugin that produces it: its worker is the only one that may hand one over. */
  plugin: MgmPluginName;
  audience: NoticeAudience;
  /** The events a notice of this topic may carry, as `opened`, `escalated`, `resolved`. */
  events: readonly string[];
  /** The closed shape of a notice's facts: numbers and codes, no free text. */
  facts: z.ZodType<F>;
  /** The closed shape of a notice's labels: the few display names the topic declares. */
  labels: z.ZodType<L>;
  /** Pure: no clock, no database, no network. Notifying adds the footer. */
  render(input: NoticeRenderInput<F, L>): RenderedNotice;
}

/**
 * Root registry of notice topics. A root service, filled by producers'
 * platform plugins; it exists whatever any organization's switches say.
 * `register` throws for a topic it cannot carry, so a bad registration stops
 * the root build, as a refused surface contribution does.
 */
export class NoticeTopicRegistry {
  private readonly topics = new Map<string, NoticeTopic<never, never>>();

  register<F, L>(topic: NoticeTopic<F, L>): () => void {
    if (!NOTICE_TOPIC_ID_RE.test(topic.id)) {
      throw new Error(`Notice topic "${topic.id}" is not an alias, a dot and a name`);
    }
    const producer = getBundledPlugin(topic.plugin);
    if (!producer) throw new Error(`Notice topic "${topic.id}" names an unknown plugin "${topic.plugin}"`);
    const namespace = topic.id.split(".")[0];
    if (namespace !== producer.alias) {
      throw new Error(`Notice topic "${topic.id}" is not namespaced by its producer's alias "${producer.alias}"`);
    }
    if (!BUILT_NOTICE_AUDIENCES.includes(topic.audience)) {
      // RFC #454 § 4.5: a tenant audience needs its own recipient scope,
      // fan-out, re-check and consent decision, none of which is built.
      throw new Error(`Notice topic "${topic.id}" has audience "${topic.audience}", which Notifying does not build; only "staff" is built`);
    }
    if (!topic.title.trim() || topic.title.length > 60) {
      throw new Error(`Notice topic "${topic.id}" needs a title of 1 to 60 characters`);
    }
    if (topic.events.length === 0) throw new Error(`Notice topic "${topic.id}" declares no event`);
    for (const event of topic.events) {
      if (!NOTICE_EVENT_RE.test(event)) throw new Error(`Notice topic "${topic.id}" has an event of the wrong shape: "${event}"`);
    }
    if (new Set(topic.events).size !== topic.events.length) {
      throw new Error(`Notice topic "${topic.id}" declares an event twice`);
    }
    if (this.topics.has(topic.id)) throw new Error(`Notice topic "${topic.id}" is already registered`);
    const entry = topic as unknown as NoticeTopic<never, never>;
    this.topics.set(topic.id, entry);
    return () => {
      if (this.topics.get(topic.id) === entry) this.topics.delete(topic.id);
    };
  }

  get(id: string): NoticeTopic<unknown, unknown> | undefined {
    return this.topics.get(id) as NoticeTopic<unknown, unknown> | undefined;
  }

  has(id: string): boolean {
    return this.topics.has(id);
  }

  /** The registered topics' ids, sorted. */
  ids(): string[] {
    return [...this.topics.keys()].sort();
  }

  list(): NoticeTopic<unknown, unknown>[] {
    return [...this.topics.values()] as NoticeTopic<unknown, unknown>[];
  }
}
