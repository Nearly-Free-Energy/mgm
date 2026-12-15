/**
 * sync-run.ts — one run of the erpnext-sync job (RFC #494 § 4.4; the
 * decisions of 14 December 2026 on #494, item 4): what the job's route does
 * once it has checked the scheduler's secret and leased the run, and before
 * it settles it.
 *
 *  1. The organizations due (fn_erpnext_sync_due), at most ORGANIZATIONS,
 *     those attempted longest ago first: each with a verified connection
 *     (verified_version = version), at least one mode on, and ERPNext,
 *     billing and community management all on.
 *  2. One organization at a time, in that order, in its own worker scope
 *     (composeWorker, which asks ERPNext's plugin state again and opens
 *     nothing past the time bound), with billing's issued invoices,
 *     community management's customer accounts and ERPNext's steps in it:
 *     ./sync-org.ts. What does not fit the time bound or the run's cap waits
 *     for the next run, counted as skipped.
 *
 * The outcome says whether the job ran, not whether every posting went
 * through: a posting the books refused is that posting's status, and an
 * organization stopped by the books' answer is that organization's sync
 * state. A run fails only when it could not read what was due, or when an
 * organization's part threw outside a single posting (a worker function
 * refused, a database read failed, the lease was lost), so the workers view
 * shows it; MGM's own step failing for one posting settles that posting with
 * `mgm_error` and the run goes on (./sync-posting.ts, D34).
 *
 * The counts are the run's record (mgm_worker_runs.counts): numbers only.
 */
import type { IssuedInvoice } from "@/lib/billing/issued-invoices";
import { ErpnextClient } from "./client";
import { syncOrganization, type MakeSyncClient, type OrganizationServices } from "./sync-org";
import { emptySyncCounts, type SyncCounts } from "./sync-posting";
import { ErpnextSyncError, type DueOrganization, type ErpnextSyncRepository } from "./sync-repository";
import { SYNC_LIMITS } from "./sync";

export type ErpnextSyncRunResult = {
  outcome: "succeeded" | "failed";
  /** Set for a failed run: the first thing that failed. */
  errorCode?: "due_failed" | "organization_failed";
  counts: SyncCounts;
};

/**
 * Opens one organization's worker scope, runs `work` in it with the job's
 * services and disposes the scope when `work` ends, whatever happened; or
 * answers why no scope was opened (composeWorker's refusal).
 */
export type WithSyncOrganization = (
  organizationId: string,
  work: (services: OrganizationServices) => Promise<void>
) => Promise<{ ok: true } | { ok: false; reason: string }>;

export type ErpnextSyncRunDeps = {
  /** The job's repository, for the run-wide step. */
  repository: Pick<ErpnextSyncRepository, "due">;
  withOrganization: WithSyncOrganization;
  /** Milliseconds since the epoch at which the run's time bound ends (the lease's deadline). */
  deadline: number;
  billUrl?: (invoice: IssuedInvoice) => string | undefined;
  /** For tests: the client the books are called with. */
  makeClient?: MakeSyncClient;
  now?: () => number;
};

const defaultClient: MakeSyncClient = (connection, timeoutMs) => new ErpnextClient(connection, { timeoutMs });

/** Logs a failure by its name and code only: what the database or the books said is not logged. */
function logFailure(step: string, error: unknown): void {
  console.error("[erpnext] sync failed", {
    step,
    name: error instanceof Error ? error.name : typeof error,
    code: error instanceof ErpnextSyncError ? error.code : null,
  });
}

export async function runErpnextSync(deps: ErpnextSyncRunDeps): Promise<ErpnextSyncRunResult> {
  const now = deps.now ?? Date.now;
  const counts = emptySyncCounts();
  let errorCode: ErpnextSyncRunResult["errorCode"];

  let due: DueOrganization[];
  try {
    due = await deps.repository.due(SYNC_LIMITS.ORGANIZATIONS);
  } catch (error) {
    logFailure("due", error);
    return { outcome: "failed", errorCode: "due_failed", counts };
  }

  const budget = { remaining: SYNC_LIMITS.PER_RUN };
  for (const org of due) {
    if (now() >= deps.deadline || budget.remaining <= 0) {
      counts.organizations_skipped += 1;
      continue;
    }
    try {
      let ran = false;
      const opened = await deps.withOrganization(org.orgId, async (services) => {
        const outcome = await syncOrganization({
          org,
          services,
          makeClient: deps.makeClient ?? defaultClient,
          deadline: deps.deadline,
          now,
          counts,
          budget,
          billUrl: deps.billUrl,
        });
        ran = outcome.status === "done";
      });
      if (opened.ok && ran) counts.organizations += 1;
      else counts.organizations_skipped += 1;
    } catch (error) {
      logFailure("organization", error);
      counts.organizations_failed += 1;
      errorCode ??= "organization_failed";
    }
  }

  return errorCode ? { outcome: "failed", errorCode, counts } : { outcome: "succeeded", counts };
}
