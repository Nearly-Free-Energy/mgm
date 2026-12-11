import "server-only";

/**
 * Pausing and resuming a duty (#462; RFC #398 § 4.1), for the routes
 * POST /api/mgm/workers/pause and POST /api/mgm/workers/resume, through
 * fn_worker_pause and fn_worker_resume (migration 20261209100000) with the
 * caller's own client. The functions decide who may, by auth.uid(), and
 * write the worker row and its event in one transaction; nothing here
 * reaches the service role. A refusal is read by the function's DETAIL and
 * SQLSTATE, never by the HTTP status PostgREST put on it.
 *
 * Both name a duty by its job alone (no organization): an organization
 * worker's actions come with the first organization job.
 */
import { NextResponse } from "next/server";
import type { SupabaseClient } from "@supabase/supabase-js";

export type WorkerChange =
  | { outcome: "paused" | "already_paused"; pausedUntil: string }
  | { outcome: "resumed" | "not_paused" }
  | { outcome: "refused"; code: "forbidden" | "worker_not_found" | "worker_ended" | "worker_plugin_disabled" | "worker_pause_hours" };

type DbError = { code?: string; details?: string | null };

/** A refusal the function raised, by its DETAIL and then its SQLSTATE; null for anything else. */
function refusal(error: DbError): WorkerChange | null {
  switch (error.details) {
    case "worker_not_found":
    case "worker_ended":
    case "worker_plugin_disabled":
    case "worker_pause_hours":
      return { outcome: "refused", code: error.details };
  }
  return error.code === "42501" ? { outcome: "refused", code: "forbidden" } : null;
}

/** Pauses the job's duty for `hours`. Throws when the database could not be asked. */
export async function pauseDuty(supabase: SupabaseClient, job: string, hours: number): Promise<WorkerChange> {
  const { data, error } = await supabase.rpc("fn_worker_pause", { _job: job, _hours: hours });
  if (error) {
    const refused = refusal(error);
    if (refused) return refused;
    throw new Error("fn_worker_pause failed");
  }
  const row = (data as { outcome: string; paused_until: string }[] | null)?.[0];
  if (!row || (row.outcome !== "paused" && row.outcome !== "already_paused")) throw new Error("fn_worker_pause answered nothing");
  return { outcome: row.outcome, pausedUntil: row.paused_until };
}

/** Ends the job's duty's pause. Throws when the database could not be asked. */
export async function resumeDuty(supabase: SupabaseClient, job: string): Promise<WorkerChange> {
  const { data, error } = await supabase.rpc("fn_worker_resume", { _job: job });
  if (error) {
    const refused = refusal(error);
    if (refused) return refused;
    throw new Error("fn_worker_resume failed");
  }
  const row = (data as { outcome: string }[] | null)?.[0];
  if (!row || (row.outcome !== "resumed" && row.outcome !== "not_paused")) throw new Error("fn_worker_resume answered nothing");
  return { outcome: row.outcome };
}

export const WORKER_FORBIDDEN = "Only a super admin can pause or resume the installation's workers.";

const REFUSED: Record<Extract<WorkerChange, { outcome: "refused" }>["code"], [number, string]> = {
  forbidden: [403, WORKER_FORBIDDEN],
  worker_not_found: [404, "No worker runs that job here."],
  worker_ended: [409, "This worker has ended."],
  worker_plugin_disabled: [409, "The job's plugin is turned off for this organization."],
  worker_pause_hours: [400, "A pause lasts 1 to 24 hours."],
};

/**
 * The route's answer: 200 with what happened (a second identical send
 * answers 200 too, saying nothing changed), or the refusal's status, code
 * and message.
 */
export function workerChangeResponse(change: WorkerChange): NextResponse {
  switch (change.outcome) {
    case "paused":
    case "already_paused":
      return NextResponse.json({ outcome: change.outcome, paused_until: change.pausedUntil }, { status: 200 });
    case "resumed":
    case "not_paused":
      return NextResponse.json({ outcome: change.outcome }, { status: 200 });
    case "refused": {
      const [status, error] = REFUSED[change.code];
      return NextResponse.json({ error, code: change.code }, { status });
    }
  }
}
