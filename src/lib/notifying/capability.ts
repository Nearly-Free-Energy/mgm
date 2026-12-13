/**
 * The Notifying capability for one organization-scoped request (#468; RFC
 * #454 § 4.5, § 4.7, § 4.8, § 6). What a signed-in staff member does with
 * Notifying: read, make and remove their own subscriptions, claim a test
 * send, and read an organization's delivery health and one source's notice
 * counts. The actions and the page that call it are NTF 3 (#470): the
 * routes under /api/organizations/[id]/notifying and the surface in
 * ./surface.ts, which reads through composeNotifyingReader; Monitoring's incident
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
  NotifyingTestSendRow,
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
  /**
   * Claims one of the caller's test sends for today and answers their own
   * address on each channel to send it through (fn_notifying_test_send). A
   * write: it counts the send, so it asks the plugin first and is not one of
   * the reads a surface module may call (LOADER_READS in
   * src/lib/gui/__tests__/gui-surface.test.ts).
   */
  claimTestSend(): Promise<NotifyingResult<TestSendClaim>>;
}

/** What a claimed test send answers: where to send it, and today's count against the limit. */
export type TestSendClaim = {
  recipients: { channel: string; address: string }[];
  sendsToday: number;
  sendsPerDay: number;
};

/**
 * The capability's reads that ask no plugin, the only members
 * composeNotifyingReader (./compose.ts) hands out: the subscriptions page and
 * the notifying.delivery watcher read through it, so a person still sees
 * their subscriptions while Notifying is off. If a write is ever added
 * here, revisit composeNotifyingReader, which asks no gate.
 */
export type NotifyingReaderContract = Pick<NotifyingCapabilityContract, "listOwnSubscriptions" | "health">;

function own(row: NotifyingSubscription): OwnSubscription {
  return {
    topic: row.topic,
    channel: row.channel,
    minimum_severity: row.minimum_severity,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

/**
 * The function answers one row per channel, each with the same counts; the
 * counts are read from the first. No row (no channel to reach the caller on)
 * answers no recipient.
 */
function claimOf(rows: NotifyingTestSendRow[]): TestSendClaim {
  return {
    recipients: rows.map((r) => ({ channel: r.channel, address: r.address })),
    sendsToday: rows[0]?.sends_today ?? 0,
    sendsPerDay: rows[0]?.sends_per_day ?? 0,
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

  async claimTestSend(): Promise<NotifyingResult<TestSendClaim>> {
    if (!this.isActive()) return inactive();
    const gated = await this.requirePlugin();
    if (gated) return gated;
    const answer = await this.repo.claimTestSend(this.scope.organizationId);
    if (answer.error) return notifyingRefusal(answer.error);
    return { ok: true, data: claimOf(answer.data) };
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
