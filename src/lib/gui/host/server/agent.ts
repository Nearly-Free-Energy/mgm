import "server-only";

/**
 * What the GUI host gives an agent client (RFC #259 § 2 and D1; ADR-007
 * decisions 1 and 4 to 7; ADR-008 decision 6): the person's own assistant,
 * reading MGM through the assistant bridge as the signed-in person. Middleware
 * lets one reach only the routes of AGENT_ROUTES (@/lib/runtime/agent-routes),
 * and the host's other routes refuse it again (openHostRequest in ./http.ts).
 * On those four:
 *
 * - the catalog gives it an organization's catalog only, never one for
 *   `entity=` (buildActionCatalog in ./catalog.ts), so it is never told
 *   about a tenant, a bill, a payment or a person by id, and no action's
 *   available() is asked, whose copy can name amounts;
 * - the view route and the signals route answer it only through the
 *   assistant read interface (./agent-read.ts, which calls readForAssistant
 *   in ./assistant-read.ts): only views and watchers marked `agent: "read"`
 *   and listed with `agentClient` on ASSISTANT_READS, attached and embedded
 *   views it may not read withheld with a note, each entry's withheld ext
 *   paths and links applied, and a model with a refused reference refused.
 *   dispatchView (./view.ts) refuses an agent client any view it is asked
 *   for outside that interface;
 * - the agent listing (./agent-places.ts) lists the organizations where the
 *   assistant plugin is on, with their places and the views and watchers it
 *   may read there, and no email or user id;
 * - each of them asks the assistant plugin's gate for the organization, as a
 *   write, before any other gate, available(), loader or watcher
 *   (assistantGate below); the listing asks it for each organization and
 *   leaves out those where it refuses.
 *
 * prepareAction (./prepare.ts) refuses an agent client too, so no proposal
 * an assistant makes is prepared in its own session.
 *
 * The switch holds at MGM's routes, not at the database: an agent token
 * reads through the database API what mgm_agent is granted whatever the
 * plugin's state, which is no more than the person could read (ADR-007
 * decision 5, ADR-008 Consequences).
 */
import { ASSISTANT_PLUGIN_NAME } from "@/lib/plugins/bundled";
import { requireIssued, type HostContext } from "./access";
import { pluginGate } from "./gate-state";
import type { HostFailure } from "./view";

/** The assistant plugin's catalog name (ADR-007 decision 5). */
export const ASSISTANT_PLUGIN: string = ASSISTANT_PLUGIN_NAME;

/** The host's refusal of an agent client where it may not go. */
export const AGENT_REFUSED: HostFailure = Object.freeze({
  ok: false,
  status: 403,
  code: "gui_agent_refused",
  message: "An assistant cannot use this.",
});

/** The refusal of anyone but an agent client on a route only an assistant uses (the agent listing). */
export const AGENT_ONLY: HostFailure = Object.freeze({
  ok: false,
  status: 403,
  code: "gui_agent_only",
  message: "Only an assistant uses this.",
});

/** True when `ctx` is an agent client's. */
export function isAgentCaller(ctx: HostContext): boolean {
  return ctx.caller.kind === "agent";
}

/**
 * Null when the assistant may take a step in `organizationId`, else the
 * refusal. ADR-007 decision 5: every assistant step, one that only reads
 * included, asks the assistant plugin's gate with `access: "write"` and is
 * refused while the plugin is off for the organization (409
 * `assistant_disabled`, or 503 `assistant_gate_unavailable` when its state
 * cannot be read); pluginGate (./gate-state.ts) asks every plugin as a write.
 * The route does not know who is calling, so the host asks this from the
 * context the resolver gave it, once the organization is known and checked:
 * pluginGate throws for an organization the caller cannot reach.
 */
export async function assistantGate(ctx: HostContext, organizationId: string): Promise<HostFailure | null> {
  requireIssued(ctx);
  const decision = await pluginGate(ctx, organizationId)(ASSISTANT_PLUGIN_NAME);
  return decision.ok ? null : { ok: false, status: decision.status, code: decision.code, message: decision.message };
}
