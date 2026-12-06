import "server-only";

/**
 * The host's reader for the assistant harness (#133 A3-6; ADR-009 decisions
 * 3 and 6, ADR-007 decisions 5 to 7): `ReadPort` (src/lib/assistant/harness/
 * ports.ts) implemented in process over the assistant read interface
 * (readForAssistant, ./assistant-read.ts), in the operator's own session.
 * The harness imports no host module (its import-boundary test holds that),
 * so every read an investigation makes arrives here, after the checks below.
 *
 * What one read does, in this order (harness-read.test.ts pins the order):
 *
 * 1. refuses a person whose rows are all tenant rows, and an organization the
 *    person's roles do not reach, as `no_access`, before anything is asked or
 *    read: a tenant reaches no organization (RFC mgm#197). The roles are those
 *    frozen when the context was issued (hostContext), so a role removed
 *    mid-run is seen by the next run's context, not this one; the gate and the
 *    database's own checks in the person's session still apply to every read;
 * 2. asks the assistant plugin's gate for the organization the port was made
 *    for, as a write (assistantGate, ./agent.ts), BEFORE anything is read
 *    from the surface or the database: the precondition readForAssistant
 *    states and gui-boundary.test.ts (rule 13) cannot check, since it sees
 *    imports and not call order. The gate is asked again on every read, with
 *    a new memo, so a plugin switched off between two reads stops the next;
 * 3. checks the organization is one the person's session still sees
 *    (selectOrganization), as agent-read.ts does;
 * 4. finds the target's view on the surface and fills its path from the
 *    target's parameters, which must be exactly the path's own segments, and
 *    refuses (`not_listed`) when the filled path fits another view's path
 *    better, so the read never reaches a sibling's loader;
 * 5. calls readForAssistant with that organization, which serves only a view
 *    that is marked `agent: "read"` and on the code-owned list, loads it only
 *    in that organization, strips every action, withholds what the entry
 *    withholds, refuses a refused reference and an answer over its size cap;
 * 6. refuses an answer that is not the target's view (`not_listed`), then
 *    parses it with the strict schema agent-read.ts uses
 *    (assistantViewSchema), so a model the schema does not know is refused
 *    here as it is for an agent client, and copies it through JSON so that
 *    what leaves is plain data that shares nothing with the host.
 *
 * It is generic over the target: it names no view. Which view a run reads is
 * the harness's tool registry (a view-read tool's view and path parameters
 * are fixed in its definition and filled from the run's scope, never from a
 * model) and the code-owned list; this module trusts neither's absence, since
 * readForAssistant refuses an unlisted view whatever asks. If a `ReadPort`
 * caller ever passes a target a model chose, the guarantee written in
 * `ports.ts` stops holding; revisit this module with it.
 *
 * Only a person's own session reads here: a context whose caller is an agent
 * client throws (an external assistant is read through agent-read.ts, with
 * the narrower `agentClient` list), as does one hostContext did not issue
 * (requireIssued). Both throw when the port is made, not on a read, so a
 * misuse is a bug found at once and never a refusal a run would swallow.
 *
 * Refusals. Every refusal the host gives is mapped to a closed code
 * (`readRefusalFor`) by its status and code, never by its message, and
 * neither its message nor any value in it reaches the harness: the harness
 * records only the code (trace.ts). A failure the host cannot describe more
 * closely is `read_failed`. A thrown error is not caught except where a
 * gate or an organization read fails (those are `gate_unavailable` and
 * `read_failed`): anything else is the adapter's failure, which the runner
 * ends as `adapter_failed`.
 *
 * What is returned. A `ReadAnswer`'s rows are plain JSON, structured: the
 * runner hands them to a calculation as they are, and to the model adapter
 * as an observation, so the untrusted-data block ADR-009 decision 7 asks for
 * (the bridge's, packages/mgm-cli/src/mcp.ts: a fixed preamble and a marker
 * the data cannot contain) is the model adapter's to write, around the text it
 * builds from an observation: `renderToolResult` (src/lib/assistant/model/context.ts,
 * A3-12). It is not written here: a block of
 * text in a row would reach the calculation too, and a second wrap would
 * nest. If the runner (runner.ts) or the port starts handing the model text
 * it built from a row without a wrapper of its own, wrap there and not
 * here, and change this paragraph.
 *
 * By default there is one row, the view exactly as readForAssistant returned
 * it (the host's own `org` and entity ids included, which every view model
 * carries), and no evidence ids. A caller that knows the ext's shape passes `project`, a pure
 * function of that answer, to cut it into rows and name the evidence ids the
 * rows carry (A3-7 does this for the investigation view, whose ext is
 * records of rows under an evidence id); the projection sees only what
 * readForAssistant returned, so it cannot add a record, a tenant id or any
 * value the read withheld. The runner checks the projection's output as it
 * checks every answer (a row that is not a plain record, an evidence id that
 * is not an id or a pointer, is `adapter_failed`).
 *
 * Not here, by design. There is no per-person limit on harness reads:
 * client-limits.ts counts no browser session, and a read made here runs in
 * the operator's browser session or an operator client's. It is bounded by
 * the run's own tool-call budget (ADR-009 decision 6, 8 tool calls shared with
 * `investigate_stored`), by one run per
 * investigation and by the organization's 24-hour cap on assisted runs, both
 * counted in the database (operation_agent_runs, #133 A3-9), which the assist
 * route reserves before the first call (A3-8). ADR-009 names no per-person limit
 * (its other limits are on the run: model calls, wall clock, tokens and cost),
 * and A3-8 added none. If those bounds prove too loose, a limit per person goes
 * in client-limits.ts and the assist route, not here; if a read is ever made
 * in a loop outside a run's budget, this module has no limit of its own.
 *
 * It opens no Cordis scope, provides no service and never uses the service
 * role. If the read interface gains a signal or another way to cancel, pass
 * the port's signal on; today a read is not cancelled, and the runner stops
 * waiting for it when the signal fires.
 */
import { rolesCanAccessOrg, rolesIncludeStaff } from "@/lib/auth/access";
import type { ReadAnswer, ReadPort, ReadRefusal, ReadRefusalCode, ReadRow, ReadTarget } from "@/lib/assistant/harness/ports";
import { requireIssued, type HostContext } from "./access";
import { assistantGate, isAgentCaller } from "./agent";
import { assistantViewSchema } from "./agent-schema";
import { readForAssistant, type AssistantView } from "./assistant-read";
import { matchView } from "./match-view";
import { organizationHint, selectOrganization } from "./organization";
import { parseOrFail } from "./parse";
import { surfaceSnapshot } from "./snapshot";
import type { HostFailure } from "./view";

/** What a projection returns: the rows of one read and the evidence ids they carry. */
export type ProjectedRead = { readonly rows: readonly ReadRow[]; readonly evidenceIds: readonly string[] };

/**
 * A pure function of the answer readForAssistant gave, already parsed and
 * copied through JSON. It runs after every check, and sees nothing else.
 */
export type ViewProjection = (view: AssistantView) => ProjectedRead;

/** The default projection: the view, whole and unchanged, as one row, with no evidence ids. */
export const wholeViewProjection: ViewProjection = (view) => ({ rows: [view as unknown as ReadRow], evidenceIds: [] });

/**
 * The closed code for a host refusal, from its status and code and never its
 * message. The assistant's own refusals come first, since the not-listed one
 * is a 403. A 409 `assistant_disabled` is the assistant's own plugin, asked
 * first; any other `<plugin>_disabled` is a plugin the view needs and is
 * `plugin_disabled`, so a trace never says the assistant is off when it is
 * the operations plugin that is (a trace names no plugin). A 503 from a gate
 * is `gate_unavailable`.
 * If a host refusal needs its own code, add it to READ_REFUSALS
 * (src/lib/assistant/harness/ports.ts) and here.
 */
export function readRefusalFor(failure: Pick<HostFailure, "status" | "code">): ReadRefusalCode {
  if (failure.code === "assistant_not_listed") return "not_listed";
  if (failure.code === "assistant_reference_refused") return "refused_reference";
  if (failure.code === "assistant_output_too_large") return "output_too_large";
  if (failure.status === 409 && failure.code === "assistant_disabled") return "assistant_disabled";
  // A plugin the view needs is off (`<plugin>_disabled`): not the assistant's own, which the line above names.
  if (failure.status === 409 && failure.code.endsWith("_disabled")) return "plugin_disabled";
  if (failure.status === 503 && failure.code.endsWith("_gate_unavailable")) return "gate_unavailable";
  if (failure.status === 401 || failure.status === 403) return "no_access";
  // A path that names no view, or a view of another organization, as the host answers a page that does not exist.
  if (failure.status === 404) return "not_listed";
  return "read_failed";
}

const refuse = (code: ReadRefusalCode): ReadRefusal => ({ ok: false, code });

const SEGMENT_RE = /\[([A-Za-z][A-Za-z0-9]*)\]/g;
/** A path parameter's value: no dot, slash, query or percent sign, so it is one plain path segment. */
const PARAM_VALUE_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;

/**
 * `path` with each bracketed segment filled from `params`, or null unless
 * `params` names exactly the path's segments, each once, with a plain value.
 * A parameter that does not fit is a harness bug (a tool definition that
 * disagrees with the view's path), refused rather than guessed at.
 */
function fillPath(path: string, params: unknown): string | null {
  if (typeof params !== "object" || params === null || Array.isArray(params)) return null;
  const names = [...path.matchAll(SEGMENT_RE)].map((m) => m[1]);
  const given = Object.keys(params);
  if (new Set(names).size !== names.length || names.length !== given.length || !given.every((k) => names.includes(k))) return null;
  const values = params as Record<string, unknown>;
  if (!names.every((name) => typeof values[name] === "string" && PARAM_VALUE_RE.test(values[name] as string))) return null;
  const filled = path.replace(SEGMENT_RE, (_all, name: string) => values[name] as string);
  // A segment this fill does not know (a catch-all) is not filled by a value the harness chose.
  return filled.includes("[") || filled.includes("]") ? null : filled;
}

/**
 * The port for `organizationId`'s reads in `ctx`'s session. `ctx` must be an
 * issued context of a browser session or an operator client (anything else
 * throws), and `organizationId` the organization of the investigation the
 * run is about, which the server chose.
 */
export function hostReadPort(ctx: HostContext, organizationId: string, options: { project?: ViewProjection } = {}): ReadPort {
  requireIssued(ctx);
  if (isAgentCaller(ctx)) throw new Error("GUI host: the harness reader serves only the person's own session");
  const org = organizationHint(organizationId);
  if (org === null) throw new TypeError("GUI host: the harness reader needs an organization id");
  const project = options.project ?? wholeViewProjection;

  return {
    async read(target: ReadTarget, signal: AbortSignal): Promise<ReadAnswer | ReadRefusal> {
      signal.throwIfAborted();

      // 1. No I/O: who the person is and what their roles reach.
      const roles = [...ctx.access.roles];
      if (!rolesIncludeStaff(roles) || !rolesCanAccessOrg(roles, org)) return refuse("no_access");

      // 2. The assistant plugin's gate, as a write, before anything is read.
      let refused: HostFailure | null;
      try {
        refused = await assistantGate(ctx, org);
      } catch {
        return refuse("gate_unavailable");
      }
      if (refused) return refuse(readRefusalFor(refused));

      // 3. The organization is one the session still sees.
      try {
        if ((await selectOrganization(ctx, { requested: org })).organizationId !== org) return refuse("no_access");
      } catch {
        return refuse("read_failed");
      }
      signal.throwIfAborted();

      // 4. The target's view and path, from the surface.
      let href: string | null = null;
      let found = false;
      let named = false;
      try {
        const { views } = await surfaceSnapshot();
        const path = views.find((v) => v.def.id === target?.view)?.def.path;
        found = path !== undefined;
        href = path === undefined ? null : fillPath(path, target.params);
        // The path the read interface resolves must be this view's own: matchView
        // prefers a fixed segment to a bracketed one, so a filled value (any word,
        // such as "new") can fit a sibling view's path instead. Refused before any
        // loader runs, so a sibling's loader is never paid for. If matchView's
        // ranking stops being what readForAssistant resolves with, revisit.
        named = href !== null && matchView(views, href)?.view.def.id === target.view;
      } catch {
        return refuse("read_failed");
      }
      if (!found) return refuse("not_listed");
      if (href === null) return refuse("read_failed");
      if (!named) return refuse("not_listed");

      // 5. The assistant read interface, in the organization the gate was asked for. The signal is
      // checked before the read, so a run stopped while the surface was looked up pays for no loader,
      // and after it, so a stopped run is never handed an answer.
      signal.throwIfAborted();
      const out = await readForAssistant(ctx, { type: "view", href, org });
      signal.throwIfAborted();
      if (!out.ok) return refuse(readRefusalFor(out));
      // The answer is the target's view and no other, whatever the read interface resolved
      // the href to: the harness's tool guarantee is that `target.view` names the one view read.
      if (out.value.view !== target.view) return refuse("not_listed");

      // 6. The strict parse, then plain data.
      const parsed = parseOrFail(assistantViewSchema, out.value, `assistant view ${out.value.view}`);
      if (!parsed.ok) return refuse("read_failed");
      const view = JSON.parse(JSON.stringify(parsed.value)) as AssistantView;
      const { rows, evidenceIds } = project(view);
      return { ok: true, rows, evidenceIds };
    },
  };
}
