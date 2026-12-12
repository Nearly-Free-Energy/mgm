/**
 * POST /api/workers/monitoring-evaluate — Monitoring's scheduled check
 * (#472, MON 5; RFC #454 § 5.1, § 5.3, § 5.4, § 6; RFC #398 § 5; ADR-010
 * decision 7; ADR-011).
 *
 * pg_cron calls it every two minutes (mgm-monitoring-evaluate, migration
 * 20261209140000) with the scheduler's header secret. It is a public path in
 * middleware through WORKER_ROUTES, so that secret, checked first, is its
 * only gate before the lease. Then:
 *
 *  1. it leases one run of the job's worker (fn_worker_lease), answering
 *     `busy`, `paused` or `ended`, and doing nothing, when there is no run to
 *     work in;
 *  2. it runs the job (src/lib/monitoring/run.ts) within the run's time
 *     bound, on its service client: retention, the microgrids due, and one
 *     composeWorker scope per organization with Monitoring on, into which
 *     Metering's site reader and Monitoring's worker steps load for this job
 *     by name;
 *  3. it settles the run (fn_worker_lease_settle) with its outcome and
 *     counts, whatever happened;
 *  4. after a run that completed, it requests the monitoring heartbeat
 *     (MGM_MONITORING_HEARTBEAT_URL).
 *
 * It takes no id from its request: which microgrids to read comes from the
 * database (fn_monitoring_due). It holds the service role because reading a
 * site decrypts the microgrid's stored credential; every database call it
 * makes for the job names the leased worker and run, and the job's
 * functions refuse a call outside a live lease (RFC #398 open question 1,
 * option (a)). Its answer carries the run's counts and nothing a backend or
 * the database said.
 */
import { NextResponse } from "next/server";
import { createServiceClient } from "@/lib/supabase/service";
import { schedulerRefusal } from "@/lib/runtime/scheduler";
import { leaseWorkerRun, settleWorkerRun, WorkerLeaseError, type WorkerLease } from "@/lib/runtime/worker-lease";
import { MONITORING_EVALUATE_JOB } from "@/lib/runtime/worker-jobs";
import { composeWorker } from "@/lib/runtime/worker";
import { getMgmRuntime } from "@/lib/runtime/root";
import { MeteringPlugin } from "@/lib/metering/compose";
import { createSupabaseMeteringRepository } from "@/lib/metering/infrastructure/supabase-repository";
import { MonitoringPlugin } from "@/lib/monitoring/compose";
import { MONITORING_INCIDENT_TOPIC } from "@/lib/monitoring/incident-topic";
import { createMonitoringWorkerRepository } from "@/lib/monitoring/infrastructure/worker-repository";
import { requestMonitoringHeartbeat } from "@/lib/monitoring/heartbeat";
import { runMonitoringEvaluate, type MonitoringRunResult, type WithOrganization } from "@/lib/monitoring/run";

/**
 * The host's limit for one call. The job's time bound (45 seconds,
 * WORKER_JOBS) ends the work before it, so the route settles its run inside
 * it; the lease (the bound plus 60 seconds) outlives it. Measured from the
 * hosting region at the first deployment (RFC #454 decision 3); if the
 * installation's function limit is lower, lower the time bound with it
 * (docs/releasing.md).
 */
export const maxDuration = 60;

export async function POST(request: Request): Promise<NextResponse> {
  const refused = schedulerRefusal(request);
  if (refused) return refused;

  const service = createServiceClient();
  let lease: WorkerLease;
  try {
    const answer = await leaseWorkerRun(service, MONITORING_EVALUATE_JOB);
    if (answer.status !== "leased") return NextResponse.json({ status: answer.status });
    lease = answer.lease;
  } catch (error) {
    console.error("[monitoring] lease failed", { code: error instanceof WorkerLeaseError ? error.code : null });
    return NextResponse.json({ error: "Could not lease a run.", code: "worker_lease_failed" }, { status: 503 });
  }

  let result: MonitoringRunResult | null = null;
  try {
    const runtime = await getMgmRuntime();
    const topic = runtime.noticeTopics.get(MONITORING_INCIDENT_TOPIC);
    if (!topic) throw new Error("monitoring.incident is not registered");
    const repository = createMonitoringWorkerRepository(service, lease);
    const meteringRepository = createSupabaseMeteringRepository(service);

    const withOrganization: WithOrganization = async (organizationId, microgridIds, work) => {
      const composed = await composeWorker({ supabase: service, lease, organizationId });
      if (!composed.ok) return { ok: false, reason: composed.reason };
      try {
        const { scope } = composed.data;
        await scope.load(MeteringPlugin, { repository: meteringRepository, siteReaderMicrogrids: microgridIds });
        await scope.load(MonitoringPlugin, {
          detectors: runtime.monitoringDetectors,
          worker: { repository, microgridIds },
        });
        const siteReader = scope.ctx.get("meteringSiteReader");
        const worker = scope.ctx.get("monitoringWorker");
        if (!siteReader || !worker) throw new Error("The worker scope's services did not register");
        await work({ siteReader, worker });
        return { ok: true };
      } finally {
        await composed.data.dispose();
      }
    };

    result = await runMonitoringEvaluate({
      repository,
      withOrganization,
      detectors: runtime.monitoringDetectors.list(),
      topic,
      deadline: lease.deadline,
    });
  } catch (error) {
    console.error("[monitoring] run failed", { name: error instanceof Error ? error.name : typeof error });
  }

  const outcome = result?.outcome ?? "failed";
  const errorCode = result ? result.errorCode : "run_error";
  let settled = false;
  try {
    await settleWorkerRun(service, lease, outcome, {
      counts: result?.counts,
      ...(outcome === "failed" ? { errorCode: errorCode ?? "run_error" } : {}),
    });
    settled = true;
  } catch (error) {
    console.error("[monitoring] settle failed", { code: error instanceof WorkerLeaseError ? error.code : null });
  }

  // RFC § 6: after each run that completed, that is, one that ran its steps
  // to the end and was recorded, whatever its microgrids' outcomes. A run
  // that could not take its microgrids, or was not recorded, sends none, so
  // an outside check notices.
  const completed = settled && result !== null && result.errorCode !== "due_failed";
  if (completed) await requestMonitoringHeartbeat();

  return NextResponse.json({ status: outcome, counts: result?.counts ?? null });
}
