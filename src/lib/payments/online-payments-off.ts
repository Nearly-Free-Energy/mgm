import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import { isPluginEnabledForOrg } from "@/lib/plugins/state";
import { PAYMENTS_PLUGIN_NAME, PESAPAL_PLUGIN_NAME } from "@/lib/plugins/bundled";

/**
 * The plugins new online payments need that are off for an organization, by
 * the names Settings → Plugins shows, for the Payment accounts page's
 * notice: an empty list when both are on, null when their state cannot be
 * read (the page then shows its general notice). Reads with the caller's own
 * client: mgm_plugin_enabled_for_org answers any signed-in caller.
 */
export async function onlinePaymentPluginsOff(
  supabase: SupabaseClient,
  orgId: string
): Promise<string[] | null> {
  try {
    const [payments, pesapal] = await Promise.all([
      isPluginEnabledForOrg(supabase, orgId, PAYMENTS_PLUGIN_NAME),
      isPluginEnabledForOrg(supabase, orgId, PESAPAL_PLUGIN_NAME),
    ]);
    return [
      ...(payments ? [] : ["Payments"]),
      ...(pesapal ? [] : ["Pesapal"]),
    ];
  } catch {
    return null;
  }
}
