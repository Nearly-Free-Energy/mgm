import "server-only";

/**
 * A view and an organization's signals for an agent client (RFC #259 D1;
 * ADR-007 decisions 5 to 7): what GET /api/gui/view and GET /api/gui/signals
 * answer the person's own assistant. Each read:
 *
 * 1. takes the organization from the request's `org`, which an agent client
 *    must give: 400 `gui_bad_request` without one, 404 `gui_not_found` for
 *    one the person cannot see, both before any gate is asked;
 * 2. asks the assistant plugin's gate for it, as a write (assistantGate in
 *    ./agent.ts), and is refused while the plugin is off there;
 * 3. reads through the assistant read interface (readForAssistant in
 *    ./assistant-read.ts), tied to that organization, which serves only the
 *    views and watchers on ASSISTANT_READS whose entry sets `agentClient`,
 *    withholds attached and embedded views it may not read with a note,
 *    applies each entry's withheld ext paths and links, refuses a model
 *    carrying a tenant, billing-period or payment reference (or a link to a
 *    tenant view or a refused plugin's page), leaves out, as unchecked, a
 *    watcher any of whose signals carries one (assistantSignals in
 *    ./signals.ts runs the same findRefusedReference), and bounds the answer;
 * 4. parses the answer with its strict schema (./agent-schema.ts) before it
 *    is sent.
 *
 * A person whose rows are all tenant rows reaches no organization (RFC
 * mgm#197): a view is a page that does not exist and signals a 403, as the
 * read interface answers them; a tenant's own assistant is #259 D2's.
 *
 * Only an agent client's context comes here; anything else throws, since a
 * person's own session reads the views and signals as a page does.
 */
import { rolesIncludeStaff } from "@/lib/auth/access";
import { codePrefix } from "@/lib/runtime/gate";
import { ASSISTANT_PLUGIN_NAME } from "@/lib/plugins/bundled";
import { requireIssued, type HostContext } from "./access";
import { assistantGate, isAgentCaller } from "./agent";
import { assistantSignalsSchema, assistantViewSchema } from "./agent-schema";
import { readForAssistant, type AssistantSignals, type AssistantView } from "./assistant-read";
import { organizationHint, selectOrganization } from "./organization";
import { parseOrFail } from "./parse";
import type { HostFailure, HostOutcome } from "./view";

const fail = (status: number, code: string, message: string): HostFailure => ({ ok: false, status, code, message });
const BAD_ORG = fail(400, "gui_bad_request", "An assistant names the organization with org.");
const NOT_ORG = fail(404, "gui_not_found", "This organization could not be found.");
const NOT_FOUND = fail(404, "gui_not_found", "This page could not be found.");
const NO_ORGANIZATION = fail(403, "gui_no_access", "Your account has no organization yet.");
const UNAVAILABLE = fail(503, "gui_unavailable", "This could not be read right now.");
const GATE_UNAVAILABLE = fail(503, `${codePrefix(ASSISTANT_PLUGIN_NAME)}_gate_unavailable`, "Could not check whether the assistant is turned on.");
const OUTPUT_INVALID = fail(500, "gui_output_invalid", "This could not be given to an assistant.");

/**
 * The organization `org` names, once the person can see it and the
 * assistant plugin's gate lets the assistant take a step there; else the
 * refusal. `none` is the answer for a person who reaches no organization.
 */
async function admitted(ctx: HostContext, org: string | null, none: HostFailure): Promise<{ ok: true; org: string } | HostFailure> {
  requireIssued(ctx);
  if (!isAgentCaller(ctx)) throw new Error("GUI host: agent-read serves only an agent client");
  if (!rolesIncludeStaff(ctx.access.roles)) return none;
  const id = organizationHint(org);
  if (id === null) return BAD_ORG;
  let selected: string | null;
  try {
    selected = (await selectOrganization(ctx, { requested: id })).organizationId;
  } catch {
    return UNAVAILABLE;
  }
  // selectOrganization falls back to the person's first organization, so
  // anything but the one asked for is refused here, before the gate.
  if (selected !== id) return NOT_ORG;
  let refused: HostFailure | null;
  try {
    refused = await assistantGate(ctx, id);
  } catch {
    return GATE_UNAVAILABLE;
  }
  return refused ?? { ok: true, org: id };
}

/** `href`'s view for an agent client, read for an assistant in `org`. */
export async function agentView(ctx: HostContext, href: string, org: string | null): Promise<HostOutcome<AssistantView>> {
  const admit = await admitted(ctx, org, NOT_FOUND);
  if (!admit.ok) return admit;
  const out = await readForAssistant(ctx, { type: "view", href, org: admit.org });
  if (!out.ok) return out;
  const parsed = parseOrFail(assistantViewSchema, out.value, `assistant view ${out.value.view}`);
  return parsed.ok ? { ok: true, value: parsed.value as AssistantView } : OUTPUT_INVALID;
}

/** `org`'s signals for an agent client, from the watchers it may read. */
export async function agentSignals(ctx: HostContext, org: string | null): Promise<HostOutcome<AssistantSignals>> {
  const admit = await admitted(ctx, org, NO_ORGANIZATION);
  if (!admit.ok) return admit;
  const out = await readForAssistant(ctx, { type: "signals", org: admit.org });
  if (!out.ok) return out;
  const parsed = parseOrFail(assistantSignalsSchema, out.value, "assistant signals");
  return parsed.ok ? { ok: true, value: parsed.value } : OUTPUT_INVALID;
}
