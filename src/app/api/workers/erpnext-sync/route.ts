/**
 * POST /api/workers/erpnext-sync — the ERPNext plugin's job (RFC #494
 * § 4.4, § 5.3, § 14 amendment 8; the decisions of 14 December 2026 on
 * #494, item 4; RFC #398 § 5; ADR-010 decision 7; ADR-012).
 *
 * pg_cron calls it every 15 minutes (mgm-erpnext-sync, migration
 * 20261215100000) with the scheduler's header secret. It is a public path in
 * middleware through WORKER_ROUTES, so that secret, checked first, is its
 * only gate before the lease. Then:
 *
 *  1. it leases one run of the job's worker (fn_worker_lease), answering
 *     `busy`, `paused` or `ended`, and doing nothing, when there is no run
 *     to work in;
 *  2. it runs the job (src/lib/erpnext/sync-run.ts) within the run's time
 *     bound, on its service client: the organizations due, and one
 *     composeWorker scope per organization with ERPNext on, into which
 *     billing's issued invoices, community management's customer accounts
 *     and ERPNext's steps load for this job by name;
 *  3. it settles the run (fn_worker_lease_settle) with its outcome and
 *     counts, whatever happened.
 *
 * It takes no id from its request and never reads its body: which
 * organizations to work for comes from the database (fn_erpnext_sync_due).
 * It holds the service role because sending decrypts the connection's
 * secret (fn_erpnext_connection_secret); every database call it makes for
 * the job names the leased worker and run, and the job's functions refuse
 * a call outside a live lease (RFC #398 open question 1, option (a)). Its
 * answer carries the run's counts and nothing the books or the database
 * said. It requests no heartbeat (decision D11 on #494's PR 4).
 */
import { NextResponse } from "next/server";
import { createServiceClient } from "@/lib/supabase/service";
import { appUrl } from "@/lib/config/app-url";
import { schedulerRefusal } from "@/lib/runtime/scheduler";
import { leaseWorkerRun, settleWorkerRun, WorkerLeaseError, type WorkerLease } from "@/lib/runtime/worker-lease";
import { ERPNEXT_SYNC_JOB } from "@/lib/runtime/worker-jobs";
import { composeWorker } from "@/lib/runtime/worker";
import type { IssuedInvoice } from "@/lib/billing/issued-invoices";
import { BillingPlugin } from "@/lib/billing/compose";
import { CommunityManagementPlugin } from "@/lib/community-management/compose";
import { ErpnextPlugin } from "@/lib/erpnext/compose";
import { createErpnextSyncRepository } from "@/lib/erpnext/infrastructure/sync-repository";
import { runErpnextSync, type ErpnextSyncRunResult, type WithSyncOrganization } from "@/lib/erpnext/sync-run";

/**
 * The host's limit for one call (§ 14 amendment 8). The job's time bound
 * (60 seconds, WORKER_JOBS) stops new work; a posting or a mapping check in
 * flight at it ends within its own deadline (SYNC_TIMING in
 * src/lib/erpnext/sync.ts, 20 seconds), and the run then settles, so the
 * route ends inside this. The lease (the bound plus 60 seconds) outlives it,
 * so no second run leases while this one runs. route.test.ts pins both. If
 * the installation's function limit is lower, lower the time bound with it
 * (docs/releasing.md).
 */
export const maxDuration = 100;

/** The bill's page in MGM, for the invoice's remarks; left out when the application's URL is not set. */
function billUrl(invoice: IssuedInvoice): string | undefined {
  try {
    return appUrl(`/microgrids/${invoice.microgridId}/billing/${invoice.period.id}`);
  } catch {
    return undefined;
  }
}

export async function POST(request: Request): Promise<NextResponse> {
  const refused = schedulerRefusal(request);
  if (refused) return refused;

  const service = createServiceClient();
  let lease: WorkerLease;
  try {
    const answer = await leaseWorkerRun(service, ERPNEXT_SYNC_JOB);
    if (answer.status !== "leased") return NextResponse.json({ status: answer.status });
    lease = answer.lease;
  } catch (error) {
    console.error("[erpnext] lease failed", { code: error instanceof WorkerLeaseError ? error.code : null });
    return NextResponse.json({ error: "Could not lease a run.", code: "worker_lease_failed" }, { status: 503 });
  }

  let result: ErpnextSyncRunResult | null = null;
  try {
    const repository = createErpnextSyncRepository(service, lease);

    const withOrganization: WithSyncOrganization = async (organizationId, work) => {
      const composed = await composeWorker({ supabase: service, lease, organizationId });
      if (!composed.ok) return { ok: false, reason: composed.reason };
      try {
        const { scope } = composed.data;
        await scope.load(BillingPlugin, {});
        await scope.load(CommunityManagementPlugin, {});
        await scope.load(ErpnextPlugin, { sync: { repository } });
        const issuedInvoices = scope.ctx.get("issuedInvoices");
        const customerAccounts = scope.ctx.get("customerAccounts");
        const sync = scope.ctx.get("erpnextSync");
        if (!issuedInvoices || !customerAccounts || !sync) throw new Error("The worker scope's services did not register");
        await work({ issuedInvoices, customerAccounts, sync });
        return { ok: true };
      } finally {
        await composed.data.dispose();
      }
    };

    result = await runErpnextSync({ repository, withOrganization, deadline: lease.deadline, billUrl });
  } catch (error) {
    console.error("[erpnext] run failed", { name: error instanceof Error ? error.name : typeof error });
  }

  const outcome = result?.outcome ?? "failed";
  try {
    await settleWorkerRun(service, lease, outcome, {
      counts: result?.counts,
      ...(outcome === "failed" ? { errorCode: result?.errorCode ?? "run_error" } : {}),
    });
  } catch (error) {
    console.error("[erpnext] settle failed", { code: error instanceof WorkerLeaseError ? error.code : null });
  }

  return NextResponse.json({ status: outcome, counts: result?.counts ?? null });
}
