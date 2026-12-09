/**
 * Supabase implementation of `NotifyingRepository` (../repository.ts): the
 * one place in the Notifying capability that touches a Supabase client or
 * plugin state. It is handed the caller's own client by composeNotifying;
 * nothing here builds a service-role client.
 */
import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import { isPluginEnabledForOrg } from "@/lib/plugins/state";
import { NOTIFYING_PLUGIN_NAME } from "@/lib/plugins/bundled";
import type { NotifyingSubscription } from "@/lib/types/domain";
import type { NotifyingDatabaseError } from "../errors";
import type { NotifyingOutcome, NotifyingRepository } from "../repository";

function outcome<T>(answer: {
  data: T | null;
  error: { code?: string; details?: string | null; message?: string } | null;
}): NotifyingOutcome<T> {
  if (answer.error) {
    const error: NotifyingDatabaseError = {
      code: answer.error.code,
      details: answer.error.details ?? null,
      message: answer.error.message ?? "Unknown database error",
    };
    return { data: null, error };
  }
  if (answer.data === null || answer.data === undefined) {
    return { data: null, error: { message: "The database returned no value" } };
  }
  return { data: answer.data, error: null };
}

const SUBSCRIPTION_COLUMNS = "id, user_id, org_id, topic, channel, minimum_severity, created_at, updated_at";

export function createSupabaseNotifyingRepository(supabase: SupabaseClient): NotifyingRepository {
  return {
    isPluginEnabled: (organizationId) => isPluginEnabledForOrg(supabase, organizationId, NOTIFYING_PLUGIN_NAME),

    async listOwnSubscriptions(organizationId) {
      // The policy returns the caller's own rows only; the filter narrows
      // them to this organization.
      const answer = await supabase
        .from("notifying_subscriptions")
        .select(SUBSCRIPTION_COLUMNS)
        .eq("org_id", organizationId)
        .order("topic")
        .order("channel")
        .returns<NotifyingSubscription[]>();
      return outcome(answer);
    },

    async subscribe(organizationId, key, minimumSeverity) {
      return outcome<NotifyingSubscription>(
        await supabase.rpc("fn_notifying_subscribe", {
          _org_id: organizationId,
          _topic: key.topic,
          _channel: key.channel,
          _minimum_severity: minimumSeverity,
        })
      );
    },

    async unsubscribe(organizationId, key) {
      return outcome<boolean>(
        await supabase.rpc("fn_notifying_unsubscribe", {
          _org_id: organizationId,
          _topic: key.topic,
          _channel: key.channel,
        })
      );
    },

    async health(organizationId) {
      return outcome(await supabase.rpc("fn_notifying_health", { _org_id: organizationId }));
    },

    async sourceCounts(organizationId, topic, sourceId) {
      return outcome(
        await supabase.rpc("fn_notifying_source_counts", {
          _org_id: organizationId,
          _topic: topic,
          _source_id: sourceId,
        })
      );
    },

    async claimTestSend(organizationId) {
      return outcome(await supabase.rpc("fn_notifying_test_send", { _org_id: organizationId }));
    },
  };
}
