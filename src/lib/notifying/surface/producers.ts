import "server-only";

/**
 * Which registered topics' producers are on for an organization (RFC #454
 * § 4.5, § 6, § 7.2): the subscriptions page lists those topics, and the
 * notifying.delivery watcher reports one with no subscriber only while its
 * producer is on. Each producer is asked once, through
 * mgm_plugin_enabled_for_org with the person's own client, as the plugin
 * gate reads plugin state; a state that cannot be read throws, so the
 * loader answers 503 and the watcher is listed unchecked rather than either
 * showing a guess.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import type { MgmPluginName } from "@/lib/plugins/bundled";
import { isPluginEnabledForOrg } from "@/lib/plugins/state";
import type { RegisteredTopic } from "../registered";

export async function withProducerState(
  supabase: SupabaseClient,
  organizationId: string,
  topics: readonly RegisteredTopic[],
): Promise<(RegisteredTopic & { producerOn: boolean })[]> {
  const plugins = [...new Set(topics.map((t) => t.plugin))];
  const states = new Map<MgmPluginName, boolean>();
  for (const plugin of plugins) states.set(plugin, await isPluginEnabledForOrg(supabase, organizationId, plugin));
  return topics.map((t) => ({ ...t, producerOn: states.get(t.plugin) === true }));
}
