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
 * Flat, one field per setting, because the kit's form draws flat fields and
 * lists of rows only (fieldsOf in src/lib/gui/kit/action-form.tsx): a rule's
 * settings differ by detector, and a nested `params` object would leave the
 * action with no form. So each detector's own settings are optional fields,
 * which `ruleInputOf` requires for that detector and refuses for the others
 * (DETECTOR_FIELDS). Battery charge's warn levels are rows of one field
 * (`warn_levels: [{ level_pct }]`), the one list a rule holds, since the kit
 * draws a list of objects as rows and has no form for a list of numbers.
 * The capability (setRule) and the database (fn_monitoring_rule_params_error)
 * judge the settings again, in the detector's own words; this holds the
 * shape and the ranges, which come from the detectors (../params.ts,
 * GRID_OUTAGE_FIELDS, BATTERY_CHARGE_FIELDS, BATTERY_VOLTAGE_FIELDS,
 * METER_VOLTAGE_FIELDS). Two detectors share a field where it means the
 * same thing for both: battery voltage and meter voltage take `warn_v` and
 * `critical_v`, grid outage and meter voltage `restore_v`; the field's range
 * is then the widest of the two, and each detector's check (and the
 * database's) narrows it.
 *
 * The detectors are those the database accepts a rule for
 * (SET_RULE_DETECTORS; __tests__/sql-mirror.test.ts holds it to the SQL
 * lists).
 *
 * Client-safe: its runtime imports are zod and the pure detector modules.
 * If either gains a server-only or side-effecting runtime import, revisit.
 */
import { z } from "zod";
import { BATTERY_CHARGE_FIELDS, BATTERY_CHARGE_LISTS } from "./detectors/battery-charge";
import { BATTERY_VOLTAGE_FIELDS } from "./detectors/battery-voltage";
import { GRID_OUTAGE_FIELDS } from "./detectors/grid-outage";
import { METER_VOLTAGE_FIELDS } from "./detectors/meter-voltage";
import { COMMON_FIELDS } from "./params";

/** The detectors a rule may be set for: the database's list (20261209110000 header item 2). */
export const SET_RULE_DETECTORS = ["gateway-offline", "grid-outage", "battery-charge", "battery-voltage", "meter-voltage"] as const;
export type SetRuleDetector = (typeof SET_RULE_DETECTORS)[number];

/**
 * A grid outage's or a meter voltage rule's restore level above this many
 * volts gets a caution: about the top of a 230 V supply's normal range, so a
 * site's supply may never reach it, and an incident whose restore level is
 * never reached would not end on its own. The level was chosen in the review of #490. The restore_v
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

const percent = (range: { min: number; max: number }, title: string, description: string) =>
  z
    .number({ error: `${title} must be a whole percentage from ${range.min} to ${range.max}.` })
    .int({ error: `${title} must be a whole percentage from ${range.min} to ${range.max}.` })
    .min(range.min, { error: `${title} must be a whole percentage from ${range.min} to ${range.max}.` })
    .max(range.max, { error: `${title} must be a whole percentage from ${range.min} to ${range.max}.` })
    .meta({ title, description });

const LEVELS = BATTERY_CHARGE_LISTS.levelsPct;

/** The widest of two detectors' ranges for a field they share. */
const either = (a: { min: number; max: number }, b: { min: number; max: number }) => ({
  min: Math.min(a.min, b.min),
  max: Math.max(a.max, b.max),
});

const volts = (range: { min: number; max: number }, title: string, description: string) =>
  z
    .number({ error: `${title} must be a number of volts from ${range.min} to ${range.max}.` })
    .min(range.min, { error: `${title} must be a number of volts from ${range.min} to ${range.max}.` })
    .max(range.max, { error: `${title} must be a number of volts from ${range.min} to ${range.max}.` })
    .meta({ title, description })
    .optional();

/**
 * PUT /api/microgrids/[id]/monitoring/rules: set one detector's rule for the
 * microgrid in the path. The same body again changes nothing (20261212180000).
 */
export const SetRuleBody = z.strictObject(
  {
    detector: z
      .enum(SET_RULE_DETECTORS, { error: "detector must be gateway-offline, grid-outage, battery-charge, battery-voltage or meter-voltage." })
      .meta({
        title: "Condition",
        description:
          "gateway-offline: a gateway or the metering backend stops reporting; grid-outage: the grid is lost; battery-charge: the battery's charge is low; battery-voltage: the battery pack's voltage is low while it is not charging; meter-voltage: the supply voltage at the tenants' meters is low",
      }),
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
      either(GRID_OUTAGE_FIELDS.restoreV, METER_VOLTAGE_FIELDS.restoreV),
      "Back at (V)",
      `Grid outage and meter voltage only: the grid is back when any phase is at or above this voltage, which is above the outage level; a meter is back when it reads at or above it, which is above the warn level; above ${RESTORE_V_WARN_ABOVE} V, a site's supply may never reach it`,
    ),
    warn_levels: z
      .array(
        z.strictObject(
          { level_pct: percent(LEVELS, "Warn at (%)", "A charge at or under this warns") },
          { error: bodyError },
        ),
        { error: `Warn levels must be a list of at most ${LEVELS.maxLength} levels.` },
      )
      .max(LEVELS.maxLength, { error: `Warn levels must be a list of at most ${LEVELS.maxLength} levels.` })
      .meta({
        title: "Warn levels",
        description: `Battery charge only: up to ${LEVELS.maxLength} levels, highest first, each above the reserve; with none, only the reserve is checked`,
      })
      .optional(),
    reserve_pct: percent(
      BATTERY_CHARGE_FIELDS.reservePct,
      "Reserve (%)",
      "Battery charge only: a charge at or under this is critical; above the inverter's cut-off",
    ).optional(),
    cutoff_pct: percent(
      BATTERY_CHARGE_FIELDS.cutoffPct,
      "Inverter cut-off (%)",
      "Battery charge only: the charge at which the inverter shuts the site down",
    ).optional(),
    margin_pct: percent(
      BATTERY_CHARGE_FIELDS.marginPct,
      "Margin (%)",
      "Battery charge only: an incident ends once the charge is this far above the highest level",
    ).optional(),
    warn_v: volts(
      either(BATTERY_VOLTAGE_FIELDS.warnV, METER_VOLTAGE_FIELDS.warnV),
      "Warn below (V)",
      "Battery voltage and meter voltage only: a pack voltage below this while the battery is not charging warns; a meter voltage below this warns",
    ),
    critical_v: volts(
      either(BATTERY_VOLTAGE_FIELDS.criticalV, METER_VOLTAGE_FIELDS.criticalV),
      "Critical below (V)",
      "Battery voltage and meter voltage only: a pack voltage below this while the battery is not charging is critical, below the warn level and above the cut-off; a meter voltage below this is critical, below the warn level and above 20 V",
    ),
    cutoff_v: volts(
      BATTERY_VOLTAGE_FIELDS.cutoffV,
      "Inverter cut-off (V)",
      "Battery voltage only: the pack voltage at which the inverter shuts the site down; a reading under half of it, or over twice the warn level, counts as no reading",
    ),
  },
  { error: bodyError },
);
export const SET_RULE_BODY_VERSION = 3;

export type SetRuleInput = z.infer<typeof SetRuleBody>;

/** What the capability's setRule takes: the detector, whether it is on, and its params in the detector's own names. */
export type RuleInput = { detector: SetRuleDetector; enabled: boolean; params: Record<string, number | number[]> };

/** A body field only some detectors take. */
type OwnField = "floor_v" | "restore_v" | "warn_levels" | "reserve_pct" | "cutoff_pct" | "margin_pct" | "warn_v" | "critical_v" | "cutoff_v";

/** A body field the route refuses, with fixed copy. */
export type RuleFieldProblem = { field: OwnField; message: string };

/**
 * Each detector's own body fields, in the order a missing one is named, and
 * the copy for each: what is missing, and whose field it is when another
 * detector's body holds it. `warn_levels` is never missing: a battery charge
 * rule with none checks the reserve alone (BATTERY_CHARGE_LISTS allows an
 * empty list).
 */
const DETECTOR_FIELDS: Readonly<Record<SetRuleDetector, readonly OwnField[]>> = {
  "gateway-offline": [],
  "grid-outage": ["floor_v", "restore_v"],
  "battery-charge": ["reserve_pct", "cutoff_pct", "margin_pct", "warn_levels"],
  "battery-voltage": ["warn_v", "critical_v", "cutoff_v"],
  "meter-voltage": ["warn_v", "critical_v", "restore_v"],
};
const MISSING: Readonly<Record<OwnField, string>> = {
  floor_v: "A grid outage rule needs the voltage the outage is below.",
  restore_v: "A grid outage rule needs the voltage the grid is back at.",
  warn_levels: "",
  reserve_pct: "A battery charge rule needs its reserve level.",
  cutoff_pct: "A battery charge rule needs the inverter's cut-off.",
  margin_pct: "A battery charge rule needs the margin above its highest level at which an incident ends.",
  warn_v: "A battery voltage rule needs the voltage it warns below.",
  critical_v: "A battery voltage rule needs the voltage that is critical below.",
  cutoff_v: "A battery voltage rule needs the inverter's cut-off voltage.",
};
/** What a meter voltage rule is missing, where its words differ from MISSING's. */
const MISSING_METER: Readonly<Partial<Record<OwnField, string>>> = {
  warn_v: "A meter voltage rule needs the voltage it warns below.",
  critical_v: "A meter voltage rule needs the voltage that is critical below.",
  restore_v: "A meter voltage rule needs the voltage a meter is back at.",
};
const OWNER: Readonly<Record<OwnField, string>> = {
  floor_v: "Only a grid outage rule takes voltages.",
  restore_v: "Only a grid outage or meter voltage rule takes the voltage a condition ends at.",
  warn_levels: "Only a battery charge rule takes warn levels.",
  reserve_pct: "Only a battery charge rule takes charge levels.",
  cutoff_pct: "Only a battery charge rule takes charge levels.",
  margin_pct: "Only a battery charge rule takes charge levels.",
  warn_v: "Only a battery voltage or meter voltage rule takes a warn voltage.",
  critical_v: "Only a battery voltage or meter voltage rule takes a critical voltage.",
  cutoff_v: "Only a battery voltage rule takes pack voltages.",
};
const OWN_FIELDS = Object.keys(OWNER) as OwnField[];

/**
 * Whether the body gives a field. An empty list of warn levels gives none:
 * the kit's form draws every field of the one set-rule action, warn levels
 * included, and sends a list with no rows as `[]` whatever the detector
 * (collect in src/lib/gui/kit/action-form.tsx), so another detector's form
 * saved unchanged holds one. If the form comes to leave an empty list out,
 * this still reads it the same.
 */
const gives = (body: SetRuleInput, field: OwnField): boolean =>
  field === "warn_levels" ? (body.warn_levels?.length ?? 0) > 0 : body[field] !== undefined;

/**
 * The capability's input for a parsed body, or the field that does not fit
 * its detector: each detector takes its own fields (DETECTOR_FIELDS), all of
 * them but battery charge's warn levels required, and no other detector's
 * (an empty list of warn levels is no field; see `gives`).
 */
export function ruleInputOf(body: SetRuleInput): { ok: true; input: RuleInput } | { ok: false; problem: RuleFieldProblem } {
  const own = DETECTOR_FIELDS[body.detector];
  for (const field of OWN_FIELDS) {
    if (!own.includes(field) && gives(body, field)) return { ok: false, problem: { field, message: OWNER[field] } };
  }
  for (const field of own) {
    if (field !== "warn_levels" && body[field] === undefined) {
      const message = (body.detector === "meter-voltage" ? MISSING_METER[field] : undefined) ?? MISSING[field];
      return { ok: false, problem: { field, message } };
    }
  }
  const params: Record<string, number | number[]> = { confirmations: body.confirmations, quietMinutes: body.quiet_minutes };
  if (body.detector === "grid-outage") Object.assign(params, { floorV: body.floor_v, restoreV: body.restore_v });
  if (body.detector === "battery-charge") {
    Object.assign(params, {
      levelsPct: (body.warn_levels ?? []).map((row) => row.level_pct),
      reservePct: body.reserve_pct,
      cutoffPct: body.cutoff_pct,
      marginPct: body.margin_pct,
    });
  }
  if (body.detector === "battery-voltage") Object.assign(params, { warnV: body.warn_v, criticalV: body.critical_v, cutoffV: body.cutoff_v });
  if (body.detector === "meter-voltage") Object.assign(params, { warnV: body.warn_v, criticalV: body.critical_v, restoreV: body.restore_v });
  return { ok: true, input: { detector: body.detector, enabled: body.enabled, params } };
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
  "params.levelsPct": "warn_levels",
  "params.reservePct": "reserve_pct",
  "params.cutoffPct": "cutoff_pct",
  "params.marginPct": "margin_pct",
  "params.warnV": "warn_v",
  "params.criticalV": "critical_v",
  "params.cutoffV": "cutoff_v",
};
export const bodyFieldOf = (field: string): string => BODY_FIELDS[field] ?? field;

/** The body fields a stored rule's params give its form. */
export type RuleBodyFields = Partial<Omit<SetRuleInput, "detector" | "enabled">>;

/** A stored rule's params as the body's fields: the starting values of its form. */
export function bodyFieldsOf(params: Readonly<Record<string, unknown>>): RuleBodyFields {
  const out: RuleBodyFields = {};
  const n = (key: string) => (typeof params[key] === "number" && Number.isFinite(params[key]) ? (params[key] as number) : undefined);
  const set = <K extends keyof RuleBodyFields>(field: K, value: RuleBodyFields[K] | undefined) => {
    if (value !== undefined) out[field] = value;
  };
  set("confirmations", n("confirmations"));
  set("quiet_minutes", n("quietMinutes"));
  set("floor_v", n("floorV"));
  set("restore_v", n("restoreV"));
  const levels = params.levelsPct;
  if (Array.isArray(levels) && levels.every((level) => typeof level === "number" && Number.isFinite(level))) {
    out.warn_levels = (levels as number[]).map((level) => ({ level_pct: level }));
  }
  set("reserve_pct", n("reservePct"));
  set("cutoff_pct", n("cutoffPct"));
  set("margin_pct", n("marginPct"));
  set("warn_v", n("warnV"));
  set("critical_v", n("criticalV"));
  set("cutoff_v", n("cutoffV"));
  return out;
}
