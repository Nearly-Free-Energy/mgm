/**
 * Body schemas for the site checks plugin's write actions (RFC #525). The
 * routes under /api/checks parse with these (parseJsonBody), and
 * SITE_CHECKS_SURFACE's actions (./surface.ts) take their input from them,
 * so the catalog's schema and the route's parse are one definition:
 * gui-surface.test.ts check 2 holds the two together. A change to a
 * schema's JSON Schema is a new input version: bump its constant
 * (__tests__/schemas.test.ts pins each version's shape).
 *
 * Shape and size only. Whether a version, a status or a reading may be
 * recorded is the database's to decide (fn_site_checks_start_run,
 * fn_site_checks_record, 20261221100000), answered by its own codes
 * (./refusals.ts).
 *
 * Client-safe: its only runtime imports are zod and the status list.
 */
import { z } from "zod";
import { RESULT_STATUSES } from "./names";

const bodyError = (issue: { code: string; keys?: string[] }) =>
  issue.code === "unrecognized_keys" ? `Unknown field: ${(issue.keys ?? []).join(", ")}` : "Request body must be an object";

/**
 * POST /api/checks/organizations/[id]/checklists: import one checklist
 * version. The checklist is the file (CHECKLIST_FILE, ./files.ts beside
 * it); an action that takes a file has no other field to enter, so the
 * input is the empty strict object, as the invoice logo's is.
 */
export const ImportChecklistBody = z.strictObject({}, { error: bodyError });
export const IMPORT_CHECKLIST_BODY_VERSION = 1;

/** POST /api/checks/microgrids/[id]/runs: start a run of a checklist version at the microgrid. */
export const StartRunBody = z.strictObject(
  {
    version_id: z.uuid({ error: "version_id must be a checklist version's id." }).meta({
      title: "Checklist",
      description: "The checklist version the run uses; it is frozen once the run starts.",
    }),
    title: z
      .string({ error: "title must be text." })
      .max(200, { error: "title is at most 200 characters." })
      .optional()
      .meta({ title: "Title", description: "Optional, such as First visit or Retest after fixes." }),
  },
  { error: bodyError },
);
export const START_RUN_BODY_VERSION = 1;

/**
 * PUT /api/checks/results/[resultId]: record one line. The whole result is
 * sent each time (status, reading and comment), so the page saves a line by
 * sending what it shows, and a second identical send changes nothing.
 */
export const RecordResultBody = z.strictObject(
  {
    status: z.enum(RESULT_STATUSES, { error: `status is one of ${RESULT_STATUSES.join(", ")}.` }).meta({
      title: "Status",
    }),
    reading: z
      .number({ error: "reading must be a number." })
      .refine(Number.isFinite, { error: "reading must be a number." })
      .nullable()
      .meta({ title: "Reading", description: "In the line's unit; empty for none." }),
    comment: z
      .string({ error: "comment must be text." })
      .max(4000, { error: "comment is at most 4,000 characters." })
      .nullable()
      .meta({ title: "Comment" }),
    revision: z
      .number({ error: "revision must be a whole number." })
      .int({ error: "revision must be a whole number." })
      .min(0, { error: "revision must be a whole number." })
      .optional()
      .meta({
        title: "Revision",
        description:
          "The line's revision this change is based on. When given, a change to a line changed since is refused (409 site_checks_result_changed); sending values the line already holds is never refused.",
      }),
  },
  { error: bodyError },
);
export const RECORD_RESULT_BODY_VERSION = 1;

/** POST /api/checks/results/[resultId]/photos: the photo is the file; nothing else is entered. */
export const AddPhotoBody = z.strictObject({}, { error: bodyError });
export const ADD_PHOTO_BODY_VERSION = 1;

/** POST /api/checks/runs/[runId]/submit: nothing to enter; the database checks that no line is open. */
export const SubmitRunBody = z.strictObject({}, { error: bodyError });
export const SUBMIT_RUN_BODY_VERSION = 1;
