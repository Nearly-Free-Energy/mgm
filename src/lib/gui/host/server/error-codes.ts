import "server-only";

/**
 * The error codes of the described API (RFC #259 § 3), in one place, with
 * what each means and the HTTP statuses it comes with. Each comes in a
 * refusal's `code`, which is stable, beside text to show a person: `error`
 * from the host, the gate and parseJsonBody, and `message` where billing's
 * composer or capability refuses. The OpenAPI document (./openapi.ts) lists
 * these under `x-mgm-error-codes`, and names on each operation the ones its
 * route answers.
 *
 * - ASSISTANT_CODES: the assistant read interface's refusals, which the
 *   view and signals routes answer an assistant's client with.
 * - HOST_CODES: what the GUI host's routes (src/app/api/gui/) refuse with,
 *   in a HostFailureBody (../../contract.ts), and the reasons the action
 *   catalog gives for an action it cannot offer. error-codes.test.ts fails
 *   while a `gui_` code written in the host's server modules or routes is
 *   missing here, one here is written nowhere but here and in ./openapi.ts,
 *   or one is written beside a status not listed for it.
 * - GATE_CODES: the plugin gate's two refusals (src/lib/runtime/gate.ts),
 *   one code of each per non-core plugin, which a gated action route and the
 *   host answer with, and the catalog gives as reasons.
 * - BODY_CODES: the refusal of parseJsonBody (src/lib/validation/parse-body.ts),
 *   which every action's route that takes JSON parses its body with
 *   (gui-surface.test.ts, check 2), and of a route whose action takes a
 *   file, for the file (the same check).
 * - MIDDLEWARE_CODES: middleware's refusal of a write sent without a bearer
 *   token from a page that is not one of MGM's own (src/middleware.ts),
 *   before any route runs, which the document names on every write route.
 * - PREPARE_AGAIN: what each code an action lists in `prepareAgainOn`
 *   (ActionDef in ../../surface.ts) means. Those codes are its route's own,
 *   and listedCodes takes them from the actions the document describes.
 *
 * An action route's other refusals are its own too, such as
 * `billing_period_not_found`, and not all alike: some carry `code`, many a
 * `reason` instead, some only `error` (ActionRefusal in ./openapi.ts). They
 * are not listed here: an action declares only the codes its route answers
 * when it must be prepared again, and no field names the rest. If ActionDef
 * comes to declare them, list them from there as `prepareAgainOn` is.
 *
 * Codes the kit makes on the client for an interface (`cancelled`,
 * `gui_bad_action`, `gui_bad_href`, and the file checks of
 * ../shared/file-input.ts: `gui_file_missing`, `gui_file_type`,
 * `gui_file_too_large`) are never an HTTP answer, so they are not here. Middleware's other refusals, a 401 with no code for a request with no
 * session and a plain-text 404 for a path not released, come before any
 * route and carry no code (src/middleware.ts); the document describes them
 * as responses.
 */
import type { MgmPluginName } from "@/lib/plugins/bundled";
import { codePrefix } from "@/lib/runtime/gate";
import { CROSS_SITE_REFUSAL } from "@/lib/security/cross-site";
import type { AvailabilityCheck } from "../../contract";
import { TENANT_UNIT_PARAM } from "../shared/tenant-units";
import { REFUSAL_STATUSES } from "./prepare";
import { LOADER_STATUSES } from "./view";

export type CodeEntry = {
  /** The HTTP statuses a refusal with this code comes with; empty when it is only ever a catalog reason. */
  status: readonly number[];
  /** The checks the action catalog gives it as a reason for (CatalogAvailability in ../../contract.ts). */
  reasons?: readonly AvailabilityCheck[];
  meaning: string;
};

/**
 * The statuses a contribution's own refusal is passed on with, under its
 * `gui_…_refused` code: those its host module accepts, but 404, which both
 * answer `gui_not_found` (prepare.ts and view.ts map it so). If either
 * stops mapping 404 so, revisit.
 */
const passedOn = (accepted: ReadonlySet<number>): number[] => [...accepted].filter((s) => s !== 404).sort((a, b) => a - b);

/** The GUI host's own codes. A new one goes here in the change that first answers it. */
export const HOST_CODES = {
  gui_action_refused: {
    status: passedOn(REFUSAL_STATUSES),
    meaning:
      "The action's own prepare refused it, for a reason other than not finding its record. The status and the message are the action's.",
  },
  gui_action_unavailable: {
    status: [409],
    reasons: ["state"],
    meaning: "The action's own available() said no for this record; the message says why.",
  },
  gui_agent_only: {
    status: [403],
    meaning: "The route is only for an assistant (an agent client), and the caller is not one.",
  },
  gui_agent_refused: {
    status: [403],
    meaning:
      "The caller is an assistant (an agent client), and this host route or step is closed to it: an assistant reads only the routes and views ADR-008 decision 6 and ADR-007 allow it, and writes nothing.",
  },
  gui_availability_unchecked: {
    status: [],
    reasons: ["healthy"],
    meaning:
      "The action's available() was late, threw or gave no usable answer, so whether it can be sent for this record was not decided.",
  },
  gui_bad_request: {
    status: [400],
    meaning:
      "The query or the body breaks the route's rules: a parameter it does not take, one given twice or of the wrong form, or a body that is not JSON or not the request's shape.",
  },
  gui_body_too_large: {
    status: [413],
    meaning: "The request body is larger than the route reads.",
  },
  gui_human_only: {
    status: [403],
    meaning: "The action is human-only, and it was asked for as a proposal (with `provenance`).",
  },
  gui_manifest_failed: {
    status: [500],
    meaning: "The manifest could not be built, also when MGM_GUI names no interface this build serves.",
  },
  gui_no_access: {
    status: [403],
    meaning: "The person holds no role, or reaches no organization the answer needs.",
  },
  gui_not_found: {
    status: [404],
    meaning:
      "Nothing the person can see answers the request: an unknown view or action, or a record they cannot see. It does not say whether such a record exists.",
  },
  gui_not_released: {
    status: [404],
    reasons: ["installed"],
    meaning:
      "The page, or the action's route, is not part of the MGM release installed here. A tenant view is answered so while the tenant app is off for the unit's organization.",
  },
  gui_output_invalid: {
    status: [500],
    meaning: "What the host built, or what a contribution returned, broke the contract's schema, so none of it is sent.",
  },
  gui_prepare_failed: {
    status: [500],
    meaning: "The action's own prepare threw.",
  },
  gui_rate_limited: {
    status: [429],
    meaning:
      "The caller is an app, not a browser (the CLI or an assistant), and has loaded views that call an outside system too often for this person and app. Nothing was read; the Retry-After header says how many seconds to wait.",
  },
  gui_unauthenticated: {
    status: [401],
    meaning: "No signed-in person: Supabase Auth does not accept the session.",
  },
  gui_unavailable: {
    status: [503],
    meaning: "Something the answer needs could not be read right now. Nothing was written; try again.",
  },
  gui_unit_required: {
    status: [400],
    meaning: `A tenant view was asked for by a person with several units, naming none. Ask again with \`${TENANT_UNIT_PARAM}=<tenant id>\` in the page's query.`,
  },
  gui_view_failed: {
    status: [500],
    meaning: "The view's loader threw, or the view could not be completed.",
  },
  gui_view_refused: {
    status: passedOn(LOADER_STATUSES),
    meaning:
      "The view's loader refused, for a reason other than not finding its record. The status and the message are the loader's.",
  },
} as const satisfies Record<`gui_${string}`, CodeEntry>;

export type HostCode = keyof typeof HOST_CODES;

/**
 * The assistant read interface's own refusals (./assistant-read.ts and
 * NOT_LISTED in ./view.ts). The view route and the signals route answer an
 * agent client with them (./agent-read.ts), all but `assistant_not_listed`,
 * which only an assistant in the person's own session gets: an agent client
 * gets `gui_not_found` for a view it may not read. The assistant plugin's gate
 * answers with GATE_CODES as every plugin's does (`assistant_disabled`,
 * `assistant_gate_unavailable`). error-codes.test.ts fails while an
 * `assistant_` code written in the host's server modules, other than the
 * gate's, is missing here, or one here is written nowhere.
 */
export const ASSISTANT_CODES = {
  assistant_not_listed: {
    status: [403],
    meaning:
      "The view is not one an assistant may read: it is not marked for an assistant, or not on MGM's code-owned list of views an assistant's client may read.",
  },
  assistant_output_too_large: {
    status: [500],
    meaning: "The answer is larger than MGM gives an assistant in one read.",
  },
  assistant_reference_refused: {
    status: [500],
    meaning:
      "What the view or watcher emitted names a record an assistant may never read, such as a tenant, a billing period or a payment, so none of it is sent.",
  },
} as const satisfies Record<`assistant_${string}`, CodeEntry>;

export type AssistantCode = keyof typeof ASSISTANT_CODES;

/**
 * The plugin gate's refusals of a write (and of a view that calls an outside
 * system), as `<plugin><suffix>`, the plugin's name with hyphens as
 * underscores (codePrefix in src/lib/runtime/gate.ts). error-codes.test.ts
 * asks the gate for both, so a change to the gate's codes fails there.
 */
export const GATE_CODES = {
  disabled: {
    suffix: "_disabled",
    status: [409],
    reasons: ["enabled"],
    meaning:
      "The plugin is off for the organization the request targets. Its records are kept, and it is turned on in Settings → Plugins.",
  },
  unavailable: {
    suffix: "_gate_unavailable",
    status: [503],
    reasons: ["healthy"],
    meaning: "Whether the plugin is on could not be read, so nothing was done. Try again.",
  },
} as const satisfies Record<string, CodeEntry & { suffix: string }>;

export type GateRefusal = keyof typeof GATE_CODES;

/** The code the gate refuses `plugin` with. */
export function gateCode(plugin: MgmPluginName, refusal: GateRefusal): string {
  return `${codePrefix(plugin)}${GATE_CODES[refusal].suffix}`;
}

/** parseJsonBody's refusal, which every action's route answers a body its input refuses with, and a file route a file it refuses. */
export const BODY_CODES = {
  invalid_body: {
    status: [400],
    meaning:
      "The body is not JSON, or the action's input refuses it; for an action that takes a file, the form data cannot be read, or the file is missing, too large or not of a type the route takes, judged by its bytes. `error` describes the first problem, and `field` names the top-level field it is in (the file's field, for a file), when there is one.",
  },
} as const satisfies Record<string, CodeEntry>;

/**
 * Middleware's refusal of a write under /api that carries no bearer token
 * and that the browser says came from a page of another site or origin
 * (ownPagesOnlyRefusal in src/lib/security/cross-site.ts), as
 * `{ error, code }`. The code and status are that module's, so the two
 * cannot differ. The webhook and worker routes it exempts are not
 * described here; if an action's route is ever exempted, the document's
 * 403 for it must leave the code out (writeRefusal in ./openapi.ts).
 */
export const MIDDLEWARE_CODES = {
  [CROSS_SITE_REFUSAL.code]: {
    status: [CROSS_SITE_REFUSAL.status],
    meaning:
      "A write sent with a browser's session, or with no credential, that the browser marks as sent from a page that is not one of MGM's own (Sec-Fetch-Site, or Origin where it sends no Sec-Fetch-Site). Middleware answers it before the route runs, and nothing is read or written. Send it from MGM's pages, or as an app with a bearer token, which this check does not apply to.",
  },
} as const satisfies Record<string, CodeEntry>;

/**
 * A code an action lists in `prepareAgainOn` (ActionDef in ../../surface.ts):
 * its route's own refusal when what the person confirmed has changed since
 * prepare. The host prepares the action again on such a code only at 409
 * (../client/action-host.tsx), so that is its status. If the host comes to
 * prepare again at another status, revisit it.
 */
export const PREPARE_AGAIN = {
  status: [409],
  meaning:
    "The route's own: what the person confirmed changed after prepare. Prepare the action again and confirm the new step; the route never takes the old one.",
} as const satisfies CodeEntry;

/** One code as the document lists it. */
export type ListedCode = CodeEntry & { code: string };

/**
 * Every host, assistant, body and middleware code above, the gate's code for each plugin and
 * refusal in `gates`, and each code in `prepareAgain`, each once, sorted by
 * code: the list the OpenAPI document publishes, given the gate refusals its
 * routes answer and its actions' `prepareAgainOn` codes. Throws if a
 * `prepareAgain` code is also one of the others, which would list one code
 * with two meanings.
 */
export function listedCodes(gates: Iterable<readonly [MgmPluginName, GateRefusal]>, prepareAgain: Iterable<string>): ListedCode[] {
  const entry = (code: string, e: CodeEntry): ListedCode => ({
    code,
    status: [...e.status],
    ...(e.reasons ? { reasons: [...e.reasons] } : {}),
    meaning: e.meaning,
  });
  const gate = new Map([...gates].map(([plugin, refusal]) => [gateCode(plugin, refusal), entry(gateCode(plugin, refusal), GATE_CODES[refusal])]));
  const others = [
    ...Object.entries(HOST_CODES).map(([code, e]) => entry(code, e)),
    ...Object.entries(ASSISTANT_CODES).map(([code, e]) => entry(code, e)),
    ...gate.values(),
    ...Object.entries(BODY_CODES).map(([code, e]) => entry(code, e)),
    ...Object.entries(MIDDLEWARE_CODES).map(([code, e]) => entry(code, e)),
  ];
  const taken = new Set(others.map((c) => c.code));
  const again = [...new Set(prepareAgain)].map((code) => {
    if (taken.has(code)) throw new Error(`listedCodes: ${code} is an action's prepareAgainOn code and also the host's, the gate's, parseJsonBody's or middleware's`);
    return entry(code, PREPARE_AGAIN);
  });
  return [...others, ...again].sort((a, b) => (a.code < b.code ? -1 : a.code > b.code ? 1 : 0));
}
