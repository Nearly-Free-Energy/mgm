/**
 * What Monitoring's route answers (MON 6, #473), as plain JSON and a status,
 * so a test reads them without a request (the route wraps them in
 * NextResponse.json). The shapes are the GUI host's: a success carries a
 * `message` (invoke in src/lib/gui/host/client/invoke.ts) and a refusal
 * `error`, `code` and `field` where there is one, in the body's own field
 * names (./schemas.ts), so a form marks the field the person filled in.
 *
 * The text is fixed here or in the capability's own refusal copy
 * (./errors.ts): never a database's message.
 *
 * Pure: no clock, no database, no server-only import.
 */
import type { MonitoringRule } from "@/lib/types/domain";
import type { MonitoringFailure } from "./errors";
import { bodyFieldOf, type RuleFieldProblem } from "./schemas";
import { detectorTitle } from "./surface/copy";

export type RouteAnswer = { status: number; body: Record<string, unknown> };

export const INVALID_MICROGRID: RouteAnswer = {
  status: 400,
  body: { error: "Invalid microgrid id — expected UUID.", code: "monitoring_invalid_microgrid_id", field: "microgrid_id" },
};

export const UNAUTHENTICATED: RouteAnswer = { status: 401, body: { error: "Authentication required.", code: "monitoring_unauthenticated" } };

export const MICROGRID_UNAVAILABLE: RouteAnswer = {
  status: 503,
  body: { error: "The microgrid could not be read right now. Try again shortly.", code: "monitoring_unavailable" },
};

export const MICROGRID_NOT_FOUND: RouteAnswer = {
  status: 404,
  body: { error: "Microgrid not found.", code: "monitoring_microgrid_not_found" },
};

export function failureAnswer(failure: MonitoringFailure): RouteAnswer {
  return {
    status: failure.status,
    body: { error: failure.message, code: failure.code, ...(failure.field ? { field: bodyFieldOf(failure.field) } : {}) },
  };
}

/** A body whose voltages do not fit its detector (ruleInputOf in ./schemas.ts). */
export function fieldAnswer(problem: RuleFieldProblem): RouteAnswer {
  return { status: 400, body: { error: problem.message, code: "monitoring_params_invalid", field: problem.field } };
}

const NO_SOURCE_SENTENCE =
  " This microgrid has no battery device MGM can read, so the rule cannot open an incident until one is set up in Setup › Edges.";
const WARNS_SENTENCE: Readonly<Record<string, string>> = {
  "battery-charge": " The rules page warns if the site gives no usable charge reading.",
  "battery-voltage": " The rules page warns if the site gives no usable pack voltage.",
  "meter-voltage": " The rules page warns if no meter it reads gives a usable voltage.",
};

/**
 * The answer to a rule saved. For a battery rule saved on, it says at once
 * when the microgrid has no battery device the check can read
 * (`batterySource` false; the capability's hasBatterySource), and otherwise
 * that the rules page warns once the check finds no usable reading
 * (./surface/rules-model.ts). It never refuses: the rule is saved either
 * way (#456 review note 2). `batterySource` null (not asked, or not read)
 * adds the second sentence only.
 */
export function ruleSetAnswer(rule: MonitoringRule, batterySource: boolean | null = null): RouteAnswer {
  const title = detectorTitle(rule.detector);
  const battery = rule.enabled ? WARNS_SENTENCE[rule.detector] : undefined;
  const more = battery === undefined ? "" : batterySource === false ? NO_SOURCE_SENTENCE : battery;
  return {
    status: 200,
    body: {
      detector: rule.detector,
      enabled: rule.enabled,
      updated_at: rule.updated_at,
      message: rule.enabled
        ? `Saved: Monitoring checks for ${title.toLowerCase()} with these settings.${more}`
        : `Saved: Monitoring does not check for ${title.toLowerCase()} on this microgrid.`,
    },
  };
}
