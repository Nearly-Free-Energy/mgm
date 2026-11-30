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

const AFTER_CREATION = " The investigation was started and is still running; open it to cancel it.";
const WAITING =
  "The day had only just ended, so nothing was read yet. The investigation is running; cancel it and start another a little later.";

function summary(investigation: Investigation) {
  return {
    investigation_id: investigation.id,
    status: investigation.status,
    failure_code: investigation.failureCode,
  };
}

/** A start's success: the investigation exists, finished, ended or waiting. */
export function startedAnswer(started: StartedInvestigation): RouteAnswer {
  const { investigation, outcome } = started;
  const message =
    outcome === "completed"
      ? "Investigation finished."
      : outcome === "waiting"
        ? WAITING
        : wordsFor(FAILURE_WORDS, investigation.failureCode ?? "", UNKNOWN_FAILURE_WORDS);
  return {
    status: 201,
    body: {
      ...summary(investigation),
      outcome,
      message,
      href: investigationHref(investigation.microgridId, investigation.id),
    },
  };
}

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
 * A refusal. When it came after the investigation was created, the answer
 * names it and says it is still running, so the person can open and cancel
 * it; the text stays the capability's.
 */
export function failureAnswer(
  failure: OperationsFailure,
  created: { investigationId: string; microgridId: string } | null = null
): RouteAnswer {
  const { status, code, message, field, reason } = failure;
  return {
    status,
    body: {
      error: created ? `${message}${AFTER_CREATION}` : message,
      code,
      ...(field !== undefined ? { field } : {}),
      ...(reason !== undefined ? { reason } : {}),
      ...(created
        ? { investigation_id: created.investigationId, href: investigationHref(created.microgridId, created.investigationId) }
        : {}),
    },
  };
}
