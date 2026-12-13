/**
 * repository.ts — persistence boundary for the Notifying capability (#468).
 *
 * The capability consumes ONLY this interface; the Supabase implementation
 * lives in `infrastructure/`. Every call is made with the caller's own
 * client: the subscriptions are read under their own-rows policy, and every
 * write and count is one of the person-facing functions, which decide their
 * caller by auth.uid() and are granted to authenticated alone
 * (20261208150000 header item 5), so nothing here uses the service role.
 */
import type {
  NotifyingHealthRow,
  NotifyingSourceCountsRow,
  NotifyingSubscription,
  NotifyingTestSendRow,
  UserRoleRecord,
} from "@/lib/types/domain";
import type { NotifyingDatabaseError } from "./errors";
import type { NoticeSeverity } from "./topics";

export type NotifyingScope = {
  organizationId: string;
  userId: string;
  roles: UserRoleRecord[];
};

/** A function's answer: its value, or the refusal it raised. */
export type NotifyingOutcome<T> =
  | { data: T; error: null }
  | { data: null; error: NotifyingDatabaseError };

export type SubscriptionKey = { topic: string; channel: string };

export interface NotifyingRepository {
  /** Notifying's plugin state for the organization; throws when it cannot be read. */
  isPluginEnabled(organizationId: string): Promise<boolean>;
  /** The caller's own subscriptions in the organization (their own-rows policy). */
  listOwnSubscriptions(organizationId: string): Promise<NotifyingOutcome<NotifyingSubscription[]>>;
  subscribe(
    organizationId: string,
    key: SubscriptionKey,
    minimumSeverity: NoticeSeverity
  ): Promise<NotifyingOutcome<NotifyingSubscription>>;
  /** Whether a row was removed. */
  unsubscribe(organizationId: string, key: SubscriptionKey): Promise<NotifyingOutcome<boolean>>;
  health(organizationId: string): Promise<NotifyingOutcome<NotifyingHealthRow[]>>;
  sourceCounts(
    organizationId: string,
    topic: string,
    sourceId: string
  ): Promise<NotifyingOutcome<NotifyingSourceCountsRow[]>>;
  /**
   * Claims one of the caller's test sends for today (fn_notifying_test_send,
   * 20261209120000): their own address on each channel Notifying reaches
   * them on, or the refusal, notifying_test_limit among them.
   */
  claimTestSend(organizationId: string): Promise<NotifyingOutcome<NotifyingTestSendRow[]>>;
}
