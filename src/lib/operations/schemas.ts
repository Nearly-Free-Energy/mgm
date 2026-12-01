/**
 * Body schemas for the operations plugin's write actions. The routes parse
 * with these (parseJsonBody), and OPERATIONS_SURFACE's actions
 * (./surface.ts) take their input from them, so the catalog's schema and
 * the route's parse are one definition: gui-surface.test.ts check 2 holds
 * the two together. A change to a schema's JSON Schema is a new input
 * version: bump its constant (__tests__/schemas.test.ts pins each version's
 * shape).
 *
 * Shape only. That the day has ended in the microgrid's zone, that it is not
 * before 2000, and that the microgrid has room for another running
 * investigation are rules of the capability and the database, answered by
 * their own codes (422 `window_not_closed`, `window_too_early`, 409
 * `operation_running_limit`).
 *
 * Client-safe: its runtime imports are zod and day-key.ts, which imports
 * nothing. If either gains a server-only or side-effecting runtime import,
 * revisit.
 */
import { z } from "zod";
import { isCalendarDateKey } from "@/lib/timezone/day-key";

const BODY = "Request body must be an object";
const bodyError = (issue: { code: string; keys?: string[] }) =>
  issue.code === "unrecognized_keys" ? `Unknown field: ${(issue.keys ?? []).join(", ")}` : BODY;

const DAY = "date must be a calendar day as YYYY-MM-DD.";

/**
 * POST /api/microgrids/[id]/investigations: investigate one finished local
 * day of the microgrid. The microgrid comes from the path. The day is read
 * in the microgrid's own time zone, which the person does not choose.
 *
 * `assist` (version 2, #133 A3-8): ask the assistant instead of the
 * deterministic investigator. The day is read and kept and the
 * investigation stays running, with no result written; the person then asks
 * the assistant on the investigation's page (`AssistInvestigationBody`).
 * Absent or false is what a start has always done. It is refused while the
 * assistant plugin is off for the organization (409 `assistant_disabled`),
 * before anything is created. A form draws every field of an action's input
 * and cannot hide one while a plugin is off, so the field is there either
 * way and the route is what refuses it. If the host's form comes to show a
 * field only while a plugin is on, use that and drop this sentence.
 */
export const StartInvestigationBody = z.strictObject(
  {
    // z.iso.date() also accepts the years 0000 to 0099, which isCalendarDateKey
    // refuses; the refine keeps the two in step.
    date: z.iso
      .date({ error: DAY })
      .refine(isCalendarDateKey, { error: DAY })
      .meta({ title: "Day", description: "A finished day in the microgrid's time zone, as YYYY-MM-DD" }),
    assist: z
      .boolean()
      .optional()
      .meta({
        title: "Ask the assistant",
        description:
          "Read and keep the day, then ask the assistant on the investigation's page instead of storing the standard result at once. Needs the assistant to be turned on for this organization.",
      }),
  },
  { error: bodyError }
);
export const START_INVESTIGATION_BODY_VERSION = 2;

/**
 * POST /api/microgrids/[id]/investigations/[operationId]/cancel: end a
 * running investigation. Both ids come from the path; the body is empty.
 */
export const CancelInvestigationBody = z.strictObject({}, { error: bodyError });
export const CANCEL_INVESTIGATION_BODY_VERSION = 1;

/**
 * POST /api/microgrids/[id]/investigations/[operationId]/continue: pick a
 * running investigation up where it stopped (#133 A2-15). Both ids come from
 * the path; the body is empty.
 */
export const ContinueInvestigationBody = z.strictObject({}, { error: bodyError });
export const CONTINUE_INVESTIGATION_BODY_VERSION = 1;

/**
 * POST /api/microgrids/[id]/investigations/[operationId]/assist: one assisted
 * run of a running investigation (#133 A3-8). Both ids come from the path;
 * the body is empty. The assistant has one run per investigation (ADR-009
 * decision 6).
 */
export const AssistInvestigationBody = z.strictObject({}, { error: bodyError });
export const ASSIST_INVESTIGATION_BODY_VERSION = 1;
