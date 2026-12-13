import "server-only";

/**
 * The agent listing (RFC #259 D1, recorded on #259 by Aaron, 29 November):
 * GET /api/gui/agent/places, a route only an agent client calls. It tells
 * the person's own assistant where it may read:
 *
 * - only the organizations the person reaches where the assistant plugin is
 *   on (assistantGate in ./agent.ts, asked for each): sending an
 *   organization's data to a model is that organization's choice (ADR-007
 *   decision 5), so an organization where it is off is left out, unnamed;
 * - for each, its communities, their microgrids and their edges, by id and
 *   name (ADR-007 decision 6 lets place names reach a model);
 * - the ids and path patterns of the views, and the ids of the watchers, on
 *   ASSISTANT_READS that an agent client may read there: marked, listed with
 *   `agentClient` (readableView and readableWatcher in ./assistant-read.ts)
 *   and with their plugin on for that organization;
 * - for an agent client signed in as a tenant (RFC #259 § 5, ADR-007
 *   decision 10), each of the person's own units, by its tenant id alone,
 *   with the ids and path patterns of the tenant views on ASSISTANT_READS it
 *   may read there, only where the assistant plugin and the tenant app are
 *   both on for the unit's organization (tenantAgentGate in ./agent.ts,
 *   about the organization `fn_tenant_home` names for the unit). A unit
 *   whose organization has either off is left out, unnamed. The units are
 *   the person's tenant rows (readTenantUnits in ./units.ts), so another
 *   tenant's unit is never listed, and a staff member who rents nothing is
 *   listed none and shown no tenant view: an organization lists only its
 *   organization views. The unit's label and the tenant's name are left
 *   out: ADR-007 decision 6 lets them reach a model only inside a tenant
 *   view read by that tenant.
 *
 * It carries no email, no user id and no signal, and no other column of
 * these tables. Every read runs on the agent's own client, as the database
 * role mgm_agent, which migration 20261129100000 grants exactly the columns
 * read here (and 20261130100000 fn_tenant_home, which the units are read
 * with); row-level security limits the rows to the person's own, and
 * its RESTRICTIVE policies TO mgm_agent to the organizations where the
 * assistant plugin is on, as the filter below does. The
 * rows are also grouped by the parents read here, so a row whose parent is
 * not listed is dropped. If a column is added to a read, grant it in a new
 * migration first, after deciding it is inside ADR-007 decision 6.
 *
 * At most MAX_AGENT_PLACES rows of each kind are read across the
 * organizations listed. Each read also asks for its exact count, and when a
 * kind has more rows than were read, every organization says
 * `truncated: true`, since the listing cannot tell which lost rows. The
 * count is what tells: the database API returns at most its own row cap
 * (`max_rows` in supabase/config.toml, and the hosted project's setting),
 * which may be lower than the limit asked for, so the number of rows
 * returned cannot show a cut on its own.
 */
import { rolesIncludeStaff } from "@/lib/auth/access";
import type { Id } from "../../contract";
import { requireIssued, type HostContext } from "./access";
import { AGENT_ONLY, assistantGate, isAgentCaller, tenantAgentGate } from "./agent";
import { agentPlacesSchema } from "./agent-schema";
import { readableView, readableWatcher } from "./assistant-read";
import { pluginGate } from "./gate-state";
import { visibleOrganizations, type VisibleOrganization } from "./organization";
import { parseOrFail } from "./parse";
import { surfaceSnapshot } from "./snapshot";
import { readTenantUnits } from "./units";
import type { SurfaceSnapshot } from "./surface-registry";
import type { HostFailure, HostOutcome } from "./view";

/** The most rows of each kind (community, microgrid, edge) one listing reads. */
export const MAX_AGENT_PLACES = 1000;

type Place = { id: string; name: string };

export type AgentPlaces = {
  type: "agent-places";
  organizations: {
    id: string;
    name: string;
    communities: (Place & { microgrids: (Place & { edges: Place[] })[] })[];
    views: { id: Id; path: string }[];
    watchers: Id[];
    truncated: boolean;
  }[];
  /** The person's own units, by tenant id, where the tenant app and the assistant are on, with the tenant views it may read. */
  units: { id: string; views: { id: Id; path: string }[] }[];
};

const fail = (status: number, code: string, message: string): HostFailure => ({ ok: false, status, code, message });
const UNAVAILABLE = fail(503, "gui_unavailable", "Your places could not be listed right now.");
const OUTPUT_INVALID = fail(500, "gui_output_invalid", "Your places could not be listed.");

const asString = (v: unknown): string | null => (typeof v === "string" ? v : null);

/**
 * The organizations where the assistant is on, in `organizations`' order.
 * Throws when the gate's state cannot be read for one of them: the listing
 * does not guess whether an organization chose to have an assistant.
 */
async function assistantOn(ctx: HostContext, organizations: readonly VisibleOrganization[]): Promise<VisibleOrganization[]> {
  const refusals = await Promise.all(organizations.map((org) => assistantGate(ctx, org.id)));
  return organizations.filter((_org, i) => {
    const refused = refusals[i];
    if (refused && refused.status !== 409) throw new Error("GUI host: the assistant's state could not be read");
    return refused === null;
  });
}

/** The views and watchers an agent client may read in `org`: listed for it, and with their plugin on there. */
async function readable(ctx: HostContext, snapshot: SurfaceSnapshot, org: string): Promise<{ views: { id: Id; path: string }[]; watchers: Id[] }> {
  const gate = pluginGate(ctx, org);
  // An organization's views only: a tenant view is listed under its unit.
  const views = snapshot.views.filter((v) => (v.def.scope ?? "organization") === "organization" && readableView(ctx, v));
  const watchers = snapshot.signals.filter((s) => readableWatcher(ctx, s));
  const [viewOn, watcherOn] = await Promise.all([
    Promise.all(views.map(async (v) => (await gate(v.plugin)).ok)),
    Promise.all(
      watchers.map(async (s) => {
        const decision = await gate(s.plugin);
        return decision.ok || (s.whilePluginOff === "checked" && decision.status === 409);
      }),
    ),
  ]);
  return {
    views: views
      .filter((_v, i) => viewOn[i])
      .map((v) => ({ id: v.def.id, path: v.def.path }))
      .sort((a, b) => a.id.localeCompare(b.id)),
    watchers: watchers
      .filter((_s, i) => watcherOn[i])
      .map((s) => s.id)
      .sort(),
  };
}

/** The communities, microgrids and edges of `orgs`, each grouped under its listed parent. */
async function readPlaces(ctx: HostContext, orgs: readonly string[]) {
  const supabase = await ctx.newClient();
  const [communities, microgrids, edges] = await Promise.all([
    supabase.from("communities").select("id, name, org_id", { count: "exact" }).in("org_id", orgs).order("name").limit(MAX_AGENT_PLACES),
    supabase
      .from("microgrids")
      .select("id, name, community_id, communities!inner(org_id)", { count: "exact" })
      .in("communities.org_id", orgs)
      .order("name")
      .limit(MAX_AGENT_PLACES),
    supabase
      .from("edges")
      .select("id, name, microgrid_id, microgrids!inner(community_id, communities!inner(org_id))", { count: "exact" })
      .in("microgrids.communities.org_id", orgs)
      .order("name")
      .limit(MAX_AGENT_PLACES),
  ]);
  if (communities.error || microgrids.error || edges.error) throw new Error("GUI host: places could not be read");
  const rows = (r: { data: unknown }) => (Array.isArray(r.data) ? (r.data as Record<string, unknown>[]).slice(0, MAX_AGENT_PLACES) : []);
  const [c, m, e] = [rows(communities), rows(microgrids), rows(edges)];
  // A read is cut when the database holds more rows than came back, whether
  // our limit or the API's row cap cut it; with no count, a full page is
  // taken as cut rather than as complete.
  const cut = (read: { data: unknown; count: number | null }, kept: unknown[]) =>
    typeof read.count === "number" ? read.count > kept.length : Array.isArray(read.data) && read.data.length >= MAX_AGENT_PLACES;
  const truncated = cut(communities, c) || cut(microgrids, m) || cut(edges, e);

  const edgesOf = new Map<string, Place[]>();
  for (const row of e) {
    const [id, name, parent] = [asString(row.id), asString(row.name), asString(row.microgrid_id)];
    if (id && name !== null && parent) edgesOf.set(parent, [...(edgesOf.get(parent) ?? []), { id, name }]);
  }
  const microgridsOf = new Map<string, (Place & { edges: Place[] })[]>();
  for (const row of m) {
    const [id, name, parent] = [asString(row.id), asString(row.name), asString(row.community_id)];
    if (id && name !== null && parent) {
      microgridsOf.set(parent, [...(microgridsOf.get(parent) ?? []), { id, name, edges: edgesOf.get(id) ?? [] }]);
    }
  }
  const communitiesOf = new Map<string, AgentPlaces["organizations"][number]["communities"]>();
  for (const row of c) {
    const [id, name, parent] = [asString(row.id), asString(row.name), asString(row.org_id)];
    if (id && name !== null && parent) {
      communitiesOf.set(parent, [...(communitiesOf.get(parent) ?? []), { id, name, microgrids: microgridsOf.get(id) ?? [] }]);
    }
  }
  return { communitiesOf, truncated };
}

/** The organizations where the assistant is on, with their places and what an agent client may read there. */
async function listOrganizations(ctx: HostContext, snapshot: () => Promise<SurfaceSnapshot>): Promise<AgentPlaces["organizations"]> {
  // A person whose rows are all tenant rows reaches no organization (RFC mgm#197).
  if (!rolesIncludeStaff(ctx.access.roles)) return [];
  const on = await assistantOn(ctx, await visibleOrganizations(ctx));
  if (on.length === 0) return [];
  const surface = await snapshot();
  const [{ communitiesOf, truncated }, reads] = await Promise.all([
    readPlaces(
      ctx,
      on.map((org) => org.id),
    ),
    Promise.all(on.map((org) => readable(ctx, surface, org.id))),
  ]);
  return on.map((org, i) => ({
    id: org.id,
    name: org.name,
    communities: communitiesOf.get(org.id) ?? [],
    views: reads[i].views,
    watchers: reads[i].watchers,
    truncated,
  }));
}

/**
 * The person's own units where the assistant and the tenant app are both
 * on, each with the tenant views an agent client may read there, by tenant
 * id. Throws when a gate's state cannot be read for one of them, as
 * assistantOn does: the listing does not guess whether an organization
 * chose to have an assistant.
 */
async function listUnits(ctx: HostContext, snapshot: () => Promise<SurfaceSnapshot>): Promise<AgentPlaces["units"]> {
  const units = await readTenantUnits(ctx);
  if (units.length === 0) return [];
  const refusals = await Promise.all(units.map((unit) => tenantAgentGate(ctx, unit)));
  const on = units.filter((_unit, i) => {
    const refused = refusals[i];
    if (refused && refused.status !== 409) throw new Error("GUI host: a unit's plugin state could not be read");
    return refused === null;
  });
  if (on.length === 0) return [];
  // Their plugin is the tenant app, whose gate was just asked for each unit.
  const views = (await snapshot()).views
    .filter((v) => v.def.scope === "tenant" && readableView(ctx, v))
    .map((v) => ({ id: v.def.id, path: v.def.path }))
    .sort((a, b) => a.id.localeCompare(b.id));
  return on.map((unit) => ({ id: unit.tenantId, views: views.map((v) => ({ ...v })) })).sort((a, b) => a.id.localeCompare(b.id));
}

/** What the agent listing answers `ctx`'s agent client. Anyone else is refused (AGENT_ONLY) before anything is read. */
export async function agentPlaces(ctx: HostContext): Promise<HostOutcome<AgentPlaces>> {
  requireIssued(ctx);
  if (!isAgentCaller(ctx)) return AGENT_ONLY;

  let listed: Omit<AgentPlaces, "type">;
  try {
    let surface: Promise<SurfaceSnapshot> | null = null;
    const snapshot = () => (surface ??= surfaceSnapshot());
    const [organizations, units] = await Promise.all([listOrganizations(ctx, snapshot), listUnits(ctx, snapshot)]);
    listed = { organizations, units };
  } catch {
    console.error("[gui] agent places: could not be listed");
    return UNAVAILABLE;
  }
  const parsed = parseOrFail(agentPlacesSchema, { type: "agent-places", ...listed }, "agent places");
  return parsed.ok ? { ok: true, value: parsed.value } : OUTPUT_INVALID;
}
