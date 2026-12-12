/**
 * The body of Monitoring's one write action, `monitoring.set-rule` (MON 6,
 * #473; RFC #454 § 4.4, § 7.1). The route, PUT
 * /api/microgrids/[id]/monitoring/rules, parses with SetRuleBody
 * (parseJsonBody), and MONITORING_SURFACE's action (./surface.ts) takes its
 * input from it, so the catalog's schema and the route's parse are one
 * definition: gui-surface.test.ts check 2 holds the two together. A change
 * to its JSON Schema is a new input version: bump SET_RULE_BODY_VERSION
 * (__tests__/schemas.test.ts pins its shape).
 *
 * Flat, one field per setting, because the kit's form draws flat fields only
 * (fieldsOf in src/lib/gui/kit/action-form.tsx): a rule's settings differ by
 * detector, and a nested `params` object would leave the action with no form.
 * So the grid outage's two levels are optional fields, which `ruleInputOf`
 * requires for that detector and refuses for the other. The capability
 * (setRule) and the database (fn_monitoring_rule_params_error) judge the
 * settings again, in the detector's own words; this holds the shape and the
 * ranges, which come from the detectors (../params.ts, GRID_OUTAGE_FIELDS).
 *
 * The detectors are those the database accepts a rule for
 * (SET_RULE_DETECTORS; __tests__/sql-mirror.test.ts holds it to the SQL
 * lists), which are the two whose rules suit any site: MON 7 (#474) adds the
 * battery detectors with their own fields.
 *
 * Client-safe: its runtime imports are zod and the pure detector modules.
 * If either gains a server-only or side-effecting runtime import, revisit.
 */
import { z } from "zod";
import { GRID_OUTAGE_FIELDS } from "./detectors/grid-outage";
import { COMMON_FIELDS } from "./params";

/** The detectors a rule may be set for: the database's list (20261209110000 header item 2). */
export const SET_RULE_DETECTORS = ["gateway-offline", "grid-outage"] as const;
export type SetRuleDetector = (typeof SET_RULE_DETECTORS)[number];

/**
 * A grid outage's restore level above this many volts gets a caution: about
 * the top of a 230 V supply's normal range, so a site's supply may never
 * reach it, and an outage whose restore level is never reached would not end
 * on its own. The level was chosen in the review of #490. The restore_v
 * field's description below says it, and the rules page warns from it
 * (./surface/rules-model.ts). MGM stores no supply voltage; if it comes to,
 * warn against the site's own instead.
 */
export const RESTORE_V_WARN_ABOVE = 250;

const bodyError = (issue: { code: string; keys?: string[] }) =>
  issue.code === "unrecognized_keys" ? `Unknown field: ${(issue.keys ?? []).join(", ")}` : "Request body must be an object";

const whole = (range: { min: number; max: number }, title: string, description: string) =>
  z
    .number({ error: `${title} must be a whole number from ${range.min} to ${range.max}.` })
    .int({ error: `${title} must be a whole number from ${range.min} to ${range.max}.` })
    .min(range.min, { error: `${title} must be a whole number from ${range.min} to ${range.max}.` })
    .max(range.max, { error: `${title} must be a whole number from ${range.min} to ${range.max}.` })
    .meta({ title, description });

const volts = (range: { min: number; max: number }, title: string, description: string) =>
  z
    .number({ error: `${title} must be a number of volts from ${range.min} to ${range.max}.` })
    .min(range.min, { error: `${title} must be a number of volts from ${range.min} to ${range.max}.` })
    .max(range.max, { error: `${title} must be a number of volts from ${range.min} to ${range.max}.` })
    .meta({ title, description })
    .optional();

/**
 * PUT /api/microgrids/[id]/monitoring/rules: set one detector's rule for the
 * microgrid in the path. The same body again changes nothing (20261209150000).
 */
export const SetRuleBody = z.strictObject(
  {
    detector: z
      .enum(SET_RULE_DETECTORS, { error: "detector must be gateway-offline or grid-outage." })
      .meta({ title: "Condition", description: "gateway-offline: a gateway or the metering backend stops reporting; grid-outage: the grid is lost" }),
    enabled: z
      .boolean({ error: "enabled must be true or false." })
      .meta({ title: "Checked", description: "Whether Monitoring checks this condition on this microgrid" }),
    confirmations: whole(
      COMMON_FIELDS.confirmations,
      "Checks in a row",
      "How many checks in a row confirm that the condition began, or ended",
    ),
    quiet_minutes: whole(
      COMMON_FIELDS.quietMinutes,
      "Quiet minutes",
      "After an incident ends, how long before the same condition may open another",
    ),
    floor_v: volts(
      GRID_OUTAGE_FIELDS.floorV,
      "Outage below (V)",
      "Grid outage only: the grid is lost when every phase is below this voltage",
    ),
    restore_v: volts(
      GRID_OUTAGE_FIELDS.restoreV,
      "Back at (V)",
      `Grid outage only: the grid is back when any phase is at or above this voltage, which is above the outage level; above ${RESTORE_V_WARN_ABOVE} V, a site's supply may never reach it`,
    ),
  },
  { error: bodyError },
);
export const SET_RULE_BODY_VERSION = 1;

export type SetRuleInput = z.infer<typeof SetRuleBody>;

/** What the capability's setRule takes: the detector, whether it is on, and its params in the detector's own names. */
export type RuleInput = { detector: SetRuleDetector; enabled: boolean; params: Record<string, number> };

/** A body field the route refuses, with fixed copy. */
export type RuleFieldProblem = { field: "floor_v" | "restore_v"; message: string };

/**
 * The capability's input for a parsed body, or the field that does not fit
 * its detector: the grid outage takes both levels, and the gateway check
 * takes neither.
 */
export function ruleInputOf(body: SetRuleInput): { ok: true; input: RuleInput } | { ok: false; problem: RuleFieldProblem } {
  const common = { confirmations: body.confirmations, quietMinutes: body.quiet_minutes };
  if (body.detector === "grid-outage") {
    if (body.floor_v === undefined) return { ok: false, problem: { field: "floor_v", message: "A grid outage rule needs the voltage the outage is below." } };
    if (body.restore_v === undefined) return { ok: false, problem: { field: "restore_v", message: "A grid outage rule needs the voltage the grid is back at." } };
    return { ok: true, input: { detector: body.detector, enabled: body.enabled, params: { ...common, floorV: body.floor_v, restoreV: body.restore_v } } };
  }
  for (const field of ["floor_v", "restore_v"] as const) {
    if (body[field] !== undefined) return { ok: false, problem: { field, message: "Only a grid outage rule takes voltages." } };
  }
  return { ok: true, input: { detector: body.detector, enabled: body.enabled, params: common } };
}

/**
 * The body field a capability refusal names (`params.floorV` and the like,
 * the detector's own names), so the form marks the field the person filled
 * in. A field this does not know is passed on as given.
 */
const BODY_FIELDS: Readonly<Record<string, string>> = {
  "params.confirmations": "confirmations",
  "params.quietMinutes": "quiet_minutes",
  "params.floorV": "floor_v",
  "params.restoreV": "restore_v",
};
export const bodyFieldOf = (field: string): string => BODY_FIELDS[field] ?? field;

/** A stored rule's params as the body's fields: the starting values of its form. */
export function bodyFieldsOf(params: Readonly<Record<string, unknown>>): Partial<Pick<SetRuleInput, "confirmations" | "quiet_minutes" | "floor_v" | "restore_v">> {
  const out: Partial<Pick<SetRuleInput, "confirmations" | "quiet_minutes" | "floor_v" | "restore_v">> = {};
  const n = (key: string) => (typeof params[key] === "number" && Number.isFinite(params[key]) ? (params[key] as number) : undefined);
  if (n("confirmations") !== undefined) out.confirmations = n("confirmations");
  if (n("quietMinutes") !== undefined) out.quiet_minutes = n("quietMinutes");
  if (n("floorV") !== undefined) out.floor_v = n("floorV");
  if (n("restoreV") !== undefined) out.restore_v = n("restoreV");
  return out;
}
