/**
 * What the investigation routes answer, as plain JSON and a status, so a
 * test reads them without a request (the routes wrap them in
 * NextResponse.json). The shapes are the GUI host's: a success carries a
 * `message` and the `href` it opens (invoke in
 * src/lib/gui/host/client/invoke.ts), a refusal `error`, `code`, and
 * `field` or `reason` where the capability gives one.
 *
 * The text is fixed here or in ./copy.ts, or the capability's own fixed
 * refusal copy (./errors.ts): never a database or vendor message.
 */
import { FAILURE_WORDS, UNKNOWN_FAILURE_WORDS, wordsFor } from "./copy";
import type { OperationsFailure } from "./repository";
import type { StartedInvestigation } from "./start";
import { investigationHref } from "./surface/names";
import type { Investigation } from "./types";

export type RouteAnswer = { status: number; body: Record<string, unknown> };

const AFTER_CREATION = " The investigation was started and is still running; open it to continue or cancel it.";
const AFTER_CONTINUE = " The investigation is still running; open it to continue or cancel it.";
const WAITING =
  "The day had only just ended, so nothing was read yet. The investigation is running; continue it a little later, or cancel it.";

function summary(investigation: Investigation) {
  return {
    investigation_id: investigation.id,
    status: investigation.status,
    failure_code: investigation.failureCode,
  };
}

function outcomeAnswer(status: number, { investigation, outcome }: StartedInvestigation): RouteAnswer {
  const message =
    outcome === "completed"
      ? "Investigation finished."
      : outcome === "waiting"
        ? WAITING
        : wordsFor(FAILURE_WORDS, investigation.failureCode ?? "", UNKNOWN_FAILURE_WORDS);
  return {
    status,
    body: {
      ...summary(investigation),
      outcome,
      message,
      href: investigationHref(investigation.microgridId, investigation.id),
    },
  };
}

/** A start's success: the investigation exists, finished, ended or waiting. */
export const startedAnswer = (started: StartedInvestigation): RouteAnswer => outcomeAnswer(201, started);

/** A continue's success, in the same words as a start's: nothing is created, so 200. */
export const continuedAnswer = (continued: StartedInvestigation): RouteAnswer => outcomeAnswer(200, continued);

export function cancelledAnswer(investigation: Investigation): RouteAnswer {
  return {
    status: 200,
    body: {
      ...summary(investigation),
      message: "Investigation cancelled.",
      href: investigationHref(investigation.microgridId, investigation.id),
    },
  };
}

/**
 * A refusal. When it came after the investigation was created, or was read
 * as running by a continue (`continued`), the answer names it and says it is
 * still running, so the person can open, continue or cancel it; the text
 * stays the capability's.
 */
export function failureAnswer(
  failure: OperationsFailure,
  created: { investigationId: string; microgridId: string; continued?: boolean } | null = null
): RouteAnswer {
  const { status, code, message, field, reason } = failure;
  return {
    status,
    body: {
      error: created ? `${message}${created.continued ? AFTER_CONTINUE : AFTER_CREATION}` : message,
      code,
      ...(field !== undefined ? { field } : {}),
      ...(reason !== undefined ? { reason } : {}),
      ...(created
        ? { investigation_id: created.investigationId, href: investigationHref(created.microgridId, created.investigationId) }
        : {}),
    },
  };
}
