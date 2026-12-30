/**
 * One run of the monitoring-evaluate job (#472, MON 5; RFC #454 § 5.1,
 * § 5.3, § 5.4): what the job's route does once it has checked the
 * scheduler's secret and leased the run, and before it settles it.
 *
 *  1. Retention, once per run and before anything else, across all
 *     organizations whatever their Monitoring state (fn_monitoring_retain):
 *     it only removes, so the job's `skip` does not apply to it.
 *  2. The microgrids due (fn_monitoring_due), those attempted longest ago
 *     first, of organizations with Monitoring on, at most MICROGRIDS_PER_RUN.
 *  3. One organization at a time, in that order: one worker scope for the
 *     organization (composeWorker, which asks the plugin's state again and
 *     refuses past the time bound), and in it, for each of its microgrids:
 *     read the site's present values through Metering's site reader, plan
 *     the detectors' evaluation (./evaluate.ts), parse each notice's facts
 *     and labels against the topic's shape from noticeTopics, and apply it
 *     (fn_monitoring_apply), which hands the notices over in the same
 *     transaction. A microgrid that cannot be evaluated (MGM's own read
 *     failed, a notice does not parse, apply raises) is counted as failed
 *     and marked attempted (fn_monitoring_mark_attempt) so it moves to the
 *     back of the order, and the run goes on with the next; one the reader
 *     skips (Metering off, no present read, no configured source) is
 *     counted as skipped and marked too. A microgrid on which no detector
 *     runs (every rule off) is not read but applied with no evaluation, so
 *     apply still closes incidents left open from before Monitoring was
 *     last turned on, and counted as skipped. What does not fit the time
 *     bound waits for the next tick, counted as deferred.
 *
 * A failed read of the site is not a failed run: it is the reading of an
 * unreadable backend, which `gateway-offline` judges (RFC § 5.1). A run with
 * any failed microgrid, or whose retention failed, settles `failed`, so the
 * workers view shows it (RFC § 5.3).
 *
 * The counts are the run's record (mgm_worker_runs.counts, RFC § 5.4):
 * numbers only, small, and keyed by what they count.
 */
import type { SiteNowRead, SiteNowReadOptions } from "@/lib/metering/site-reader";
import type { NoticeTopic } from "@/lib/notifying/topics";
import { planEvaluation, type PlannedEvaluation } from "./evaluate";
import type { DueMicrogrid, MonitoringWorkerRepository } from "./infrastructure/worker-repository";
import { anyDetectorRuns, meterDetectorRuns } from "./rules-on";
import type { Detector, MonitoringReading } from "./types";
import type { MonitoringWorkerContract } from "./worker";

/** The most microgrids one run takes (RFC § 5.4's cap per evaluation run). */
export const MICROGRIDS_PER_RUN = 50;

/** The most resolved incidents one run deletes. */
export const RETAINED_PER_RUN = 500;

export type MonitoringRunCounts = {
  microgrids_checked: number;
  microgrids_unreadable: number;
  microgrids_skipped: number;
  microgrids_stale: number;
  microgrids_failed: number;
  microgrids_deferred: number;
  incidents_opened: number;
  /**
   * Every escalation applied, whether or not it was mailed: a rise in
   * severity, and an update at the same severity, which fn_monitoring_apply
   * records on the incident and hands no notice for (a further battery
   * charge level; more meters low under a meter voltage summary, MON 7
   * #474). `notices_handed_over` counts what was mailed.
   */
  incidents_escalated: number;
  incidents_resolved: number;
  incidents_unchecked: number;
  notices_handed_over: number;
  incidents_deleted: number;
  /** Seconds since the oldest resolved incident still due for deletion became due (20261209100000 header item 9). */
  oldest_eligible_seconds?: number;
};

export type MonitoringRunResult = {
  outcome: "succeeded" | "failed";
  /** Set for a failed run: the first thing that failed. */
  errorCode?: "retain_failed" | "due_failed" | "microgrid_failed";
  counts: MonitoringRunCounts;
};

/** What one organization's worker scope gives the run. */
export type OrganizationWork = {
  siteReader: { readSiteNow(microgridId: string, options?: SiteNowReadOptions): Promise<SiteNowRead> };
  worker: MonitoringWorkerContract;
};

/**
 * Opens one organization's worker scope, runs `work` in it and disposes the
 * scope when `work` ends, whatever happened; or answers why no scope was
 * opened (composeWorker's refusal: `plugin_off`, `time_bound_passed`, …).
 */
export type WithOrganization = (
  organizationId: string,
  microgridIds: readonly string[],
  work: (services: OrganizationWork) => Promise<void>
) => Promise<{ ok: true } | { ok: false; reason: string }>;

export type MonitoringRunDeps = {
  /** The job's repository, for the run's two installation-wide steps. */
  repository: Pick<MonitoringWorkerRepository, "due" | "retain">;
  /** Runs work in one organization's worker scope, with Metering's reader and Monitoring's steps in it. */
  withOrganization: WithOrganization;
  /** The registered detectors (the root's monitoringDetectors). */
  detectors: readonly Detector<unknown>[];
  /** The monitoring.incident topic, from the root's noticeTopics. */
  topic: Pick<NoticeTopic<unknown, unknown>, "facts" | "labels">;
  /** Milliseconds since the epoch at which the run's time bound ends (the lease's deadline). */
  deadline: number;
  now?: () => number;
  newIncidentId?: () => string;
};

const emptyCounts = (): MonitoringRunCounts => ({
  microgrids_checked: 0,
  microgrids_unreadable: 0,
  microgrids_skipped: 0,
  microgrids_stale: 0,
  microgrids_failed: 0,
  microgrids_deferred: 0,
  incidents_opened: 0,
  incidents_escalated: 0,
  incidents_resolved: 0,
  incidents_unchecked: 0,
  notices_handed_over: 0,
  incidents_deleted: 0,
});

/** Logs a failure by its name and code only: a database's or backend's text is not logged. */
function logFailure(step: string, error: unknown): void {
  const code = typeof error === "object" && error !== null && "code" in error ? (error as { code: unknown }).code : null;
  console.error("[monitoring] evaluate step failed", {
    step,
    name: error instanceof Error ? error.name : typeof error,
    code: typeof code === "string" ? code : null,
  });
}

/**
 * Whether every notice of `evaluations` parses against the topic's shape,
 * with the labels. A meter's transition hands no notice over (its
 * `noticeFacts` is null, decision 10), so it has none to parse.
 */
function noticesParse(
  evaluations: readonly PlannedEvaluation[],
  labels: unknown,
  topic: MonitoringRunDeps["topic"]
): boolean {
  const notices = evaluations.flatMap((e) => (e.transition && e.transition.noticeFacts !== null ? [e.transition.noticeFacts] : []));
  if (!notices.length) return true;
  if (!topic.labels.safeParse(labels).success) return false;
  return notices.every((facts) => topic.facts.safeParse(facts).success);
}

export async function runMonitoringEvaluate(deps: MonitoringRunDeps): Promise<MonitoringRunResult> {
  const now = deps.now ?? Date.now;
  const newIncidentId = deps.newIncidentId ?? (() => crypto.randomUUID());
  const counts = emptyCounts();
  let errorCode: MonitoringRunResult["errorCode"];
  const fail = (code: NonNullable<MonitoringRunResult["errorCode"]>) => {
    errorCode ??= code;
  };

  // 1. Retention, whatever any organization's state.
  try {
    const retained = await deps.repository.retain(RETAINED_PER_RUN);
    counts.incidents_deleted = retained.deleted;
    if (retained.oldestEligibleSeconds !== null) counts.oldest_eligible_seconds = retained.oldestEligibleSeconds;
  } catch (error) {
    logFailure("retain", error);
    fail("retain_failed");
  }

  // 2. What is due.
  let due: DueMicrogrid[];
  try {
    due = await deps.repository.due(MICROGRIDS_PER_RUN);
  } catch (error) {
    logFailure("due", error);
    return { outcome: "failed", errorCode: "due_failed", counts };
  }

  /** One organization's microgrids, in its worker scope; counts each one exactly once. */
  async function evaluateOrganization({ siteReader, worker }: OrganizationWork, microgrids: readonly DueMicrogrid[]) {
    const markAttempt = async (microgridId: string) => {
      try {
        await worker.markAttempt(microgridId);
      } catch (error) {
        logFailure("mark_attempt", error);
      }
    };
    for (const microgrid of microgrids) {
      const remaining = deps.deadline - now();
      if (remaining <= 0) {
        counts.microgrids_deferred += 1;
        continue;
      }
      // A microgrid on which no detector runs (every rule a person can set
      // turned off, the battery detectors given no levels) is not read: no
      // read, no stored credential decrypted, and a backend that cannot be
      // read does not fail the run. fn_monitoring_due takes every microgrid
      // with a gateway (20261209140000 header item 4a); this narrows it, by
      // the decision planEvaluation and MON 6's rules page use
      // (./rules-on.ts). It is still applied, with no evaluation, which is
      // what planEvaluation would plan for it whatever the reading: apply
      // closes as unchecked an incident left open from before Monitoring
      // was last turned on (header items 4b and 4e) and moves the microgrid
      // to the back of the order (4c). It is counted as skipped. An incident
      // open when its rules were turned off stays open until #493 resolves
      // incidents nothing evaluates any more.
      const runsAny = anyDetectorRuns(microgrid.rules, deps.detectors);
      let evaluations: readonly PlannedEvaluation[] = [];
      let unreadable = false;
      if (runsAny) {
        const checkedAt = now();
        let read: SiteNowRead;
        try {
          // A timer holds at most about 24.8 days; the job's bound is seconds.
          // The tenants' meters (their links and voltages) are read only
          // while a detector that judges them runs here (meter-voltage):
          // otherwise planEvaluation runs nothing that reads them.
          read = await siteReader.readSiteNow(microgrid.microgridId, {
            signal: AbortSignal.timeout(Math.min(remaining, 2_147_483_647)),
            meters: meterDetectorRuns(microgrid.rules, deps.detectors),
          });
        } catch (error) {
          // The reader answers its failures; a throw is a fault in MGM.
          logFailure("read", error);
          read = { status: "failed", reason: "unavailable" };
        }
        if (read.status === "skipped") {
          counts.microgrids_skipped += 1;
          await markAttempt(microgrid.microgridId);
          continue;
        }
        if (read.status === "failed") {
          if (read.reason === "time_bound") {
            counts.microgrids_deferred += 1;
          } else {
            counts.microgrids_failed += 1;
            fail("microgrid_failed");
            await markAttempt(microgrid.microgridId);
          }
          continue;
        }

        const reading: MonitoringReading = { at: checkedAt, site: read.status === "read" ? read.site : null };
        const plan = planEvaluation({
          microgridId: microgrid.microgridId,
          reading,
          gatewayEdgeIds: read.gatewayEdgeIds,
          meterDeviceIds: read.meterDeviceIds,
          conditions: microgrid.conditions,
          rules: microgrid.rules,
          detectors: deps.detectors,
          newIncidentId,
        });
        if (!noticesParse(plan.evaluations, microgrid.labels, deps.topic)) {
          counts.microgrids_failed += 1;
          fail("microgrid_failed");
          console.error("[monitoring] a notice does not parse against monitoring.incident's shape");
          await markAttempt(microgrid.microgridId);
          continue;
        }
        if (plan.metersLeftOut > 0) {
          // The evaluation was full (APPLY_EVALUATIONS_MAX): the order is
          // fixed (open meters first, then the read's order), so the same
          // meters stay left out until fewer meters are open or covered.
          console.warn("[monitoring] meters left out of a full evaluation", { count: plan.metersLeftOut });
        }
        evaluations = plan.evaluations;
        unreadable = read.status === "unreadable";
      }

      let answer;
      try {
        answer = await worker.apply({
          microgridId: microgrid.microgridId,
          turnedOnAt: microgrid.turnedOnAt,
          labels: microgrid.labels,
          evaluations,
        });
      } catch (error) {
        logFailure("apply", error);
        counts.microgrids_failed += 1;
        fail("microgrid_failed");
        await markAttempt(microgrid.microgridId);
        continue;
      }
      if (answer.disposition === "stale") {
        counts.microgrids_stale += 1;
        continue;
      }
      if (answer.disposition === "plugin_off") {
        counts.microgrids_skipped += 1;
        continue;
      }
      if (runsAny) counts.microgrids_checked += 1;
      else counts.microgrids_skipped += 1;
      if (unreadable) counts.microgrids_unreadable += 1;
      counts.incidents_opened += answer.opened;
      counts.incidents_escalated += answer.escalated;
      counts.incidents_resolved += answer.resolved;
      counts.incidents_unchecked += answer.unchecked;
      counts.notices_handed_over += answer.notices;
    }
  }

  // 3. One organization at a time, in the order the microgrids are due.
  const byOrganization = new Map<string, DueMicrogrid[]>();
  for (const microgrid of due) {
    const list = byOrganization.get(microgrid.orgId) ?? [];
    list.push(microgrid);
    byOrganization.set(microgrid.orgId, list);
  }

  for (const [organizationId, microgrids] of byOrganization) {
    if (now() >= deps.deadline) {
      counts.microgrids_deferred += microgrids.length;
      continue;
    }
    let opened: Awaited<ReturnType<WithOrganization>>;
    let started = false;
    try {
      opened = await deps.withOrganization(
        organizationId,
        microgrids.map((m) => m.microgridId),
        (services) => {
          started = true;
          return evaluateOrganization(services, microgrids);
        }
      );
    } catch (error) {
      logFailure(started ? "dispose" : "compose", error);
      // Once the work started, each microgrid was counted by it, and only
      // the scope's disposal failed. Before, the scope did not open or its
      // services did not load: nothing of the organization was evaluated.
      opened = started ? { ok: true } : { ok: false, reason: "compose_failed" };
    }
    if (!opened.ok) {
      if (opened.reason === "plugin_off") counts.microgrids_skipped += microgrids.length;
      else if (opened.reason === "time_bound_passed") counts.microgrids_deferred += microgrids.length;
      else {
        counts.microgrids_failed += microgrids.length;
        fail("microgrid_failed");
      }
    }
  }

  return errorCode ? { outcome: "failed", errorCode, counts } : { outcome: "succeeded", counts };
}
