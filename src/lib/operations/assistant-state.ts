/**
 * Whether the assistant plugin is on for an organization, for the surface that
 * offers a choice only while it is (#133 A3-8): the investigation view's Ask
 * the assistant, and the action's `available()`.
 *
 * It reads the plugin's state the way the plugin gate does for a plugin that
 * is not core and an organization already known (`MgmGate.check`,
 * src/lib/runtime/gate.ts: `isPluginEnabledForOrg` on the caller's own
 * client), and imports neither the gate nor the runtime root: the surface is
 * contributed to that root, and a loader or `available()` that imported the
 * gate would make the root and the surface import each other (the cycle broke
 * assist-gate.test.ts's mocks of both). The routes and the step ask the real
 * gate (`assist-gate.ts`), with its codes and its 503; this answer only
 * decides what a page offers, and an answer that cannot be read is "no". If the
 * gate gains a rule beyond the plugin's state for the organization, repeat it
 * here or let the page offer an action the route refuses.
 */
import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import { ASSISTANT_PLUGIN_NAME } from "@/lib/plugins/bundled";
import { isPluginEnabledForOrg } from "@/lib/plugins/state";

/** The words for an action that cannot be offered because the assistant is off or could not be checked. */
export const ASSISTANT_OFF_REASON =
  "The assistant is turned off for this organization. An organization manager turns it on in Settings → Plugins.";
export const ASSISTANT_UNKNOWN_REASON = "Could not verify whether the assistant is turned on. Retry in a moment.";

export type AssistantState = "on" | "off" | "unknown";

export async function assistantState(supabase: SupabaseClient, organizationId: string): Promise<AssistantState> {
  try {
    return (await isPluginEnabledForOrg(supabase, organizationId, ASSISTANT_PLUGIN_NAME)) ? "on" : "off";
  } catch {
    return "unknown";
  }
}
