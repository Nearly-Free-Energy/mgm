/**
 * The Notifying capability for one organization-scoped request (#468; RFC
 * #454 § 4.5, § 4.7, § 6). What a signed-in staff member does with
 * Notifying: read, make and remove their own subscriptions, and read an
 * organization's delivery health and one source's notice counts. The
 * actions and the page that call it are NTF 3 (#470); Monitoring's incident
 * page reads the counts with the person's own client by function name
 * (MON 6), not through this capability, so Monitoring imports nothing of it
 * (RFC § 3.3).
 *
 * Every call runs on the caller's own client through the repository; the
 * database functions decide the caller by auth.uid() and check
 * user_can_access_org and, for writes, the plugin themselves. The capability
 * re-reads the plugin state before each write, with the gate's codes and
 * copy, as the operations capability does, so a plugin turned off since
 * composition refuses exactly as the gate would.
 */
import {
  notifyingDisabled,
  notifyingFailure,
  notifyingGateUnavailable,
  notifyingRefusal,
  type NotifyingFailure,
  type NotifyingResult,
} from "./errors";
import type { NotifyingRepository, NotifyingScope, SubscriptionKey } from "./repository";
import { NOTICE_SEVERITIES, type NoticeSeverity } from "./topics";
import type {
  NotifyingHealthRow,
  NotifyingSourceCountsRow,
  NotifyingSubscription,
} from "@/lib/types/domain";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** A person's own subscription as the capability hands it out: no user id. */
export type OwnSubscription = Pick<
  NotifyingSubscription,
  "topic" | "channel" | "minimum_severity" | "created_at" | "updated_at"
>;

export interface NotifyingCapabilityContract {
  listOwnSubscriptions(): Promise<NotifyingResult<OwnSubscription[]>>;
  subscribe(input: unknown): Promise<NotifyingResult<OwnSubscription>>;
  unsubscribe(input: unknown): Promise<NotifyingResult<{ removed: boolean }>>;
  health(): Promise<NotifyingResult<NotifyingHealthRow[]>>;
  sourceCounts(topic: string, sourceId: string): Promise<NotifyingResult<NotifyingSourceCountsRow[]>>;
}

function own(row: NotifyingSubscription): OwnSubscription {
  return {
    topic: row.topic,
    channel: row.channel,
    minimum_severity: row.minimum_severity,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

function invalid(field: string, message: string): NotifyingFailure {
  return notifyingFailure({ status: 400, code: "notifying_invalid_request", message, field });
}

function inactive(): NotifyingFailure {
  return notifyingFailure({
    status: 500,
    code: "notifying_scope_disposed",
    message: "This request's Notifying capability has ended.",
  });
}

export class NotifyingCapability implements NotifyingCapabilityContract {
  constructor(
    private readonly repo: NotifyingRepository,
    private readonly scope: NotifyingScope,
    private readonly isActive: () => boolean
  ) {}

  private async requirePlugin(): Promise<NotifyingFailure | null> {
    let enabled: boolean;
    try {
      enabled = await this.repo.isPluginEnabled(this.scope.organizationId);
    } catch {
      return notifyingGateUnavailable();
    }
    return enabled ? null : notifyingDisabled();
  }

  private key(input: unknown): SubscriptionKey | NotifyingFailure {
    if (!input || typeof input !== "object" || Array.isArray(input)) {
      return invalid("topic", "Expected a topic and a channel.");
    }
    const { topic, channel } = input as Record<string, unknown>;
    if (typeof topic !== "string" || !topic) return invalid("topic", "Expected a topic.");
    if (typeof channel !== "string" || !channel) return invalid("channel", "Expected a channel.");
    return { topic, channel };
  }

  async listOwnSubscriptions(): Promise<NotifyingResult<OwnSubscription[]>> {
    if (!this.isActive()) return inactive();
    const answer = await this.repo.listOwnSubscriptions(this.scope.organizationId);
    if (answer.error) return notifyingRefusal(answer.error);
    return { ok: true, data: answer.data.map(own) };
  }

  async subscribe(input: unknown): Promise<NotifyingResult<OwnSubscription>> {
    if (!this.isActive()) return inactive();
    const gated = await this.requirePlugin();
    if (gated) return gated;
    const key = this.key(input);
    if ("ok" in key) return key;
    const minimum = (input as Record<string, unknown>).minimum_severity;
    if (typeof minimum !== "string" || !(NOTICE_SEVERITIES as readonly string[]).includes(minimum)) {
      return invalid("minimum_severity", "Expected a minimum severity of info, warn or critical.");
    }
    const answer = await this.repo.subscribe(this.scope.organizationId, key, minimum as NoticeSeverity);
    if (answer.error) return notifyingRefusal(answer.error);
    return { ok: true, data: own(answer.data) };
  }

  async unsubscribe(input: unknown): Promise<NotifyingResult<{ removed: boolean }>> {
    if (!this.isActive()) return inactive();
    const gated = await this.requirePlugin();
    if (gated) return gated;
    const key = this.key(input);
    if ("ok" in key) return key;
    const answer = await this.repo.unsubscribe(this.scope.organizationId, key);
    if (answer.error) return notifyingRefusal(answer.error);
    return { ok: true, data: { removed: answer.data } };
  }

  async health(): Promise<NotifyingResult<NotifyingHealthRow[]>> {
    if (!this.isActive()) return inactive();
    const answer = await this.repo.health(this.scope.organizationId);
    if (answer.error) return notifyingRefusal(answer.error);
    return { ok: true, data: answer.data };
  }

  async sourceCounts(topic: string, sourceId: string): Promise<NotifyingResult<NotifyingSourceCountsRow[]>> {
    if (!this.isActive()) return inactive();
    if (typeof topic !== "string" || !topic) return invalid("topic", "Expected a topic.");
    if (typeof sourceId !== "string" || !UUID_RE.test(sourceId)) return invalid("source_id", "Expected a source id.");
    const answer = await this.repo.sourceCounts(this.scope.organizationId, topic, sourceId);
    if (answer.error) return notifyingRefusal(answer.error);
    return { ok: true, data: answer.data };
  }
}
