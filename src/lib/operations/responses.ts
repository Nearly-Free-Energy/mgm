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
import type { AssistedStepResult } from "./assisted-step";
import { FAILURE_WORDS, STOP_WORDS, UNKNOWN_FAILURE_WORDS, UNKNOWN_STOP_WORDS, wordsFor } from "./copy";
import type { OperationsFailure } from "./repository";
import type { CapturedInvestigation, StartedInvestigation } from "./start";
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

const CAPTURED =
  "The day was read and kept. The investigation is running, with no result yet: ask the assistant on its page, continue it to store the standard result, or cancel it.";

function outcomeAnswer(status: number, { investigation, outcome }: StartedInvestigation | CapturedInvestigation): RouteAnswer {
  const message =
    outcome === "completed"
      ? "Investigation finished."
      : outcome === "captured"
        ? CAPTURED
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

/**
 * A start's success: the investigation exists, finished, ended or waiting, or,
 * for a start that asked for the assistant, `captured`: kept and running.
 */
export const startedAnswer = (started: StartedInvestigation | CapturedInvestigation): RouteAnswer => outcomeAnswer(201, started);

/** A continue's success, in the same words as a start's: nothing is created, so 200. */
export const continuedAnswer = (continued: StartedInvestigation): RouteAnswer => outcomeAnswer(200, continued);

const AFTER_STOP = " The investigation is still running: continue it to store the standard result, or cancel it.";
const ENDED_MEANWHILE = " The investigation was ended while the assistant worked, so nothing was stored.";
const COMPLETED_ASSISTED =
  "Investigation finished. An assisted run is recorded for it, and the result's form and citations were checked before it was stored.";

/**
 * An assisted step's success (#133 A3-8): the result stored (`completed`), the
 * capture ended it or found the day not over (`failed`, `waiting`, in the
 * words of a start), or the step stopped (`stopped`), which leaves the
 * investigation as it was, running, for the person to continue or cancel
 * (ADR-009 decision 1). Nothing is created, so 200. `stop_reason` is the
 * harness's closed reason and `refusal` the database's code when it refused
 * the proposal; `run_recorded` says whether the run's end reached the
 * database. The copy says "an assisted run is recorded" and "form and
 * citations checked", never "checked by the database" or "produced by the
 * assistant" (ADR-009 decision 6).
 */
export function assistedAnswer(data: Extract<AssistedStepResult, { ok: true }>["data"]): RouteAnswer {
  const { investigation } = data;
  const href = investigationHref(investigation.microgridId, investigation.id);
  if (data.outcome === "completed") {
    return {
      status: 200,
      body: { ...summary(investigation), outcome: "completed", message: COMPLETED_ASSISTED, run_recorded: data.run.recorded, href },
    };
  }
  if (data.outcome !== "stopped") return outcomeAnswer(200, { investigation, outcome: data.outcome });
  const why = `The assistant stopped: ${wordsFor(STOP_WORDS, data.reason, UNKNOWN_STOP_WORDS)}.`;
  return {
    status: 200,
    body: {
      ...summary(investigation),
      outcome: "stopped",
      stop_reason: data.reason,
      refusal: data.refusal,
      message: investigation.status === "running" ? `${why}${AFTER_STOP}` : `${why}${ENDED_MEANWHILE}`,
      run_recorded: data.run.recorded,
      href,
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
