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
 */
export const StartInvestigationBody = z.strictObject(
  {
    // z.iso.date() also accepts the years 0000 to 0099, which isCalendarDateKey
    // refuses; the refine keeps the two in step.
    date: z.iso
      .date({ error: DAY })
      .refine(isCalendarDateKey, { error: DAY })
      .meta({ title: "Day", description: "A finished day in the microgrid's time zone, as YYYY-MM-DD" }),
  },
  { error: bodyError }
);
export const START_INVESTIGATION_BODY_VERSION = 1;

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
