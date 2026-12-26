import { NextRequest, NextResponse } from "next/server";
import { getAppOrigin } from "@/lib/config/app-url";
import { runNotifyingDelivery, type DeliverRunResult } from "@/lib/notifying/deliver-run";
import { requestNotifyingHeartbeat } from "@/lib/notifying/heartbeat";
import { createSupabaseDeliveryRepository } from "@/lib/notifying/infrastructure/supabase-delivery-repository";
import { getMgmRuntime } from "@/lib/runtime/root";
import { schedulerRefusal } from "@/lib/runtime/scheduler";
import { NOTIFYING_DELIVER_JOB } from "@/lib/runtime/worker-jobs";
import { WorkerLeaseError, leaseWorkerRun, settleWorkerRun, type LeaseAnswer } from "@/lib/runtime/worker-lease";
import { createServiceClient } from "@/lib/supabase/service";

/** MGM's public origin for a notice's links, or null while MGM_APP_URL is unset or invalid. */
function origin(): string | null {
  try {
    return getAppOrigin();
  } catch {
    return null;
  }
}

/**
 * The host's limit for one call, in seconds. The run takes no new send after
 * the job's time bound (45 seconds, WORKER_JOBS), but a send already in
 * flight then finishes first: sendNotice may try the organization's server
 * and then the deployment's, each bounded by SEND_TIMEOUT_MS
 * (src/lib/email/smtp/transport.ts), before the route settles the run. So
 * the limit lies above the time bound plus two sends, so the run is recorded
 * before the host stops it, and below the lease (the time bound plus
 * WORKER_LEASE_MARGIN_SECONDS), so the host stops a stalled call before
 * another run can lease; route.test.ts pins both. A platform default (60
 * seconds on Vercel Hobby without Fluid compute) could stop the function
 * after a send went out and before it was marked sent, and the notice would
 * be sent again. If the installation's limit is lower, lower the time bound
 * with it (docs/releasing.md). pg_net gives up waiting for the answer
 * after 55 seconds (fn_notifying_deliver_post, 20261209130000), sooner than
 * this limit; that ends only the wait, not the call, since this route does
 * not stop when its caller goes, and nothing reads the answer: the run is
 * recorded by the route itself (step 4 below). If the route comes to stop
 * on a dropped request, or something comes to read pg_net's answer, raise
 * that timeout above this limit in a new migration.
 */
export const maxDuration = 90;

/**
 * POST /api/workers/notifying-deliver — Notifying's delivery job (NTF 2,
 * #469; RFC #454 § 5.2, § 5.4, § 6; RFC #398 § 5), called every minute by
 * pg_cron (mgm-notifying-deliver, migration 20261209130000) with the
 * scheduler's header secret. A worker route (WORKER_ROUTES): a public path
 * in middleware, so the secret is its only gate.
 *
 *   1. schedulerRefusal: 503 `scheduler_not_configured` while
 *      MGM_SCHEDULER_SECRET is unset, 403 `scheduler_refused` without the
 *      header's match, before anything is read.
 *   2. leaseWorkerRun leases one run of the job's worker (a duty). `busy`
 *      (another run holds a live lease), `paused` or `ended` answer 200 with
 *      no work; `paused` and `ended` have recorded a skipped run.
 *   3. runNotifyingDelivery (src/lib/notifying/deliver-run.ts): the
 *      retention pass, then each organization with deliveries due, where
 *      Notifying is on, in a worker scope of its own (composeWorker), within
 *      the job's time bound. It takes no id from the request: the body is
 *      not read.
 *   4. settleWorkerRun records the run, in `finally`, so a run begun is
 *      recorded whatever happened.
 *   5. After a run that settled succeeded with deliveries not stuck, the
 *      heartbeat (MGM_NOTIFYING_HEARTBEAT_URL) is requested.
 *
 * Response: 200 `{ status, outcome?, counts? }`, or `{ error, code }` with
 * 500 when the lease or the settle could not be recorded or the run stopped
 * on an error (recorded as a failed run).
 */

export async function POST(request: NextRequest): Promise<NextResponse> {
  const refused = schedulerRefusal(request);
  if (refused) return refused;

  const service = createServiceClient();
  let answer: LeaseAnswer;
  try {
    answer = await leaseWorkerRun(service, NOTIFYING_DELIVER_JOB);
  } catch (error) {
    const code = error instanceof WorkerLeaseError ? error.code : null;
    console.error("[mgm] notifying-deliver could not lease a run", { code });
    return NextResponse.json({ error: "Could not lease a run.", code: "worker_lease_failed" }, { status: 500 });
  }
  if (answer.status !== "leased") return NextResponse.json({ status: answer.status });

  const { lease } = answer;
  let result: DeliverRunResult | null = null;
  let settled = false;
  try {
    const runtime = await getMgmRuntime();
    result = await runNotifyingDelivery({
      service,
      lease,
      repository: createSupabaseDeliveryRepository(service),
      topics: runtime.noticeTopics,
      channels: runtime.noticeChannels,
      origin: origin(),
    });
  } catch (error) {
    // Recorded as a failed run below; no text from it is kept.
    console.error("[mgm] notifying-deliver's run stopped", { name: error instanceof Error ? error.name : typeof error });
  } finally {
    try {
      await settleWorkerRun(service, lease, result?.outcome ?? "failed", {
        counts: result?.counts,
        ...(result === null ? { errorCode: "run_error" } : result.errorCode ? { errorCode: result.errorCode } : {}),
      });
      settled = true;
    } catch (error) {
      const code = error instanceof WorkerLeaseError ? error.code : null;
      console.error("[mgm] notifying-deliver could not settle its run", { code });
    }
  }

  if (!settled) {
    return NextResponse.json({ error: "Could not record the run.", code: "worker_settle_failed" }, { status: 500 });
  }
  if (result === null) {
    return NextResponse.json({ error: "The run stopped.", code: "run_error" }, { status: 500 });
  }
  if (result.outcome === "succeeded" && !result.stuck) await requestNotifyingHeartbeat();
  return NextResponse.json({ status: "leased", outcome: result.outcome, counts: result.counts });
}
