import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { getCurrentUserRoles, rolesIncludeSuperAdmin } from "@/lib/auth/access";
import { ResumeWorkerBody } from "@/lib/organization-directory/schemas";
import { resumeDuty, WORKER_FORBIDDEN, workerChangeResponse, type WorkerChange } from "@/lib/organization-directory/worker-changes";
import { parseJsonBody } from "@/lib/validation/parse-body";

/**
 * POST /api/mgm/workers/resume — end a duty's pause now, as
 * `org.resume-worker` (#462, RFC #398 § 4.1). The workers view offers it on
 * each paused duty.
 *
 * Body: ResumeWorkerBody, `{ job }`.
 *
 * Answers: 200 `{ outcome: "resumed" }`; a duty that is not paused stays as
 * it is and answers 200 `{ outcome: "not_paused" }`, so a second identical
 * send writes nothing. 404 `worker_not_found` for a job with no duty.
 *
 * Checks, in order: a signed-in caller (getUser(), 401); a super admin (403
 * `forbidden` before the body is read: no one else may pause or resume a
 * duty); the body (400). Then fn_worker_resume on the caller's own client
 * decides again by auth.uid() and writes the worker row and its
 * mgm_worker_events row, with the caller as actor, in one transaction. The
 * service role is not used, and the organization directory is core, so no
 * plugin gate is asked.
 */
export async function POST(request: NextRequest): Promise<NextResponse> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) {
    return NextResponse.json({ error: "Authentication required.", code: "unauthenticated" }, { status: 401 });
  }
  const roles = await getCurrentUserRoles(supabase, user);
  if (!rolesIncludeSuperAdmin(roles)) {
    return NextResponse.json({ error: WORKER_FORBIDDEN, code: "forbidden" }, { status: 403 });
  }

  const parsed = await parseJsonBody(request, ResumeWorkerBody);
  if (!parsed.ok) return parsed.response;

  let change: WorkerChange;
  try {
    change = await resumeDuty(supabase, parsed.data.job);
  } catch {
    return NextResponse.json(
      { error: "Could not resume this worker. Retry the request.", code: "worker_resume_failed" },
      { status: 500 }
    );
  }
  return workerChangeResponse(change);
}
