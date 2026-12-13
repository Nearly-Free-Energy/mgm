/**
 * The gate an assisted step asks before every model call (#133 A3-7, ADR-009
 * decision 6, ADR-007 decision 5).
 *
 * A request's own context froze the person's access and each plugin's state
 * when it began, so a loop that kept it would not notice a role removed or a
 * plugin turned off partway (`HostContext` does the same,
 * src/lib/gui/host/server/access.ts). Each call here asks again, on the
 * person's own client: `authorizeOrganization` asks Supabase Auth about the
 * session and reads the roles anew, and `checkGate` asks the assistant
 * plugin's and the operations plugin's state as writes (`access: "write"`),
 * with the gate's own refusal codes. The answer is allow only when all of
 * them say so; a read that fails denies, since the step cannot show it may
 * go on.
 *
 * It never remembers an answer between calls. If a source here starts caching
 * (a memoised gate), the next model call stops seeing a revocation; revisit.
 */
import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import type { GateCheck } from "@/lib/assistant/harness/ports";
import { ASSISTANT_PLUGIN_NAME } from "@/lib/plugins/bundled";
import { checkGate, type GateDecision } from "@/lib/runtime/gate";
import { authorizeOrganization } from "@/lib/runtime/scope";
import { OPERATIONS_PLUGIN_NAME } from "./compose";

/** The gate's decision for the assistant plugin in `organizationId`, asked as a write. */
export function assistantGateDecision(supabase: SupabaseClient, organizationId: string): Promise<GateDecision> {
  return checkGate(supabase, {
    plugin: ASSISTANT_PLUGIN_NAME,
    target: { kind: "organization", id: organizationId },
    method: "GET",
    access: "write",
  });
}

export function assistantStepGate(supabase: SupabaseClient, organizationId: string): GateCheck {
  return async () => {
    const access = await authorizeOrganization(supabase, organizationId);
    if (!access.ok) return "deny";
    if (!(await assistantGateDecision(supabase, organizationId)).ok) return "deny";
    const operations = await checkGate(supabase, {
      plugin: OPERATIONS_PLUGIN_NAME,
      target: { kind: "organization", id: organizationId },
      method: "GET",
      access: "write",
    });
    return operations.ok ? "allow" : "deny";
  };
}
