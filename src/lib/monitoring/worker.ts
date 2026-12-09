/**
 * Monitoring's steps in the monitoring-evaluate job's worker scope (#472,
 * MON 5; RFC #454 § 5.1): what MonitoringPlugin provides there as
 * `monitoringWorker`, in place of the capability, which needs a person.
 *
 * It writes one microgrid's evaluation (fn_monitoring_apply) and moves a
 * microgrid it did not evaluate to the back of the order
 * (fn_monitoring_mark_attempt), through the job's repository, which names
 * the leased worker and run in every call. It answers only for the
 * microgrids the run took for the scope's organization (fn_monitoring_due),
 * as Metering's site reader does, so a microgrid of another organization
 * cannot be written through one organization's scope.
 */
import type { PlannedEvaluation } from "./evaluate";
import type { ApplyAnswer, IncidentLabels, MonitoringWorkerRepository } from "./infrastructure/worker-repository";

export interface MonitoringWorkerContract {
  apply(input: {
    microgridId: string;
    turnedOnAt: string | null;
    labels: IncidentLabels;
    evaluations: readonly PlannedEvaluation[];
  }): Promise<ApplyAnswer>;
  markAttempt(microgridId: string): Promise<number>;
}

export class MonitoringWorker implements MonitoringWorkerContract {
  private readonly allowed: ReadonlySet<string>;

  constructor(
    private readonly repository: Pick<MonitoringWorkerRepository, "apply" | "markAttempt">,
    microgridIds: readonly string[],
    private readonly isActive: () => boolean
  ) {
    this.allowed = new Set(microgridIds);
  }

  private check(microgridId: string): void {
    if (!this.isActive()) throw new Error("The monitoring worker's scope has ended");
    if (!this.allowed.has(microgridId)) throw new Error("The microgrid is not one this run took for the scope's organization");
  }

  async apply(input: Parameters<MonitoringWorkerContract["apply"]>[0]): Promise<ApplyAnswer> {
    this.check(input.microgridId);
    return this.repository.apply(input);
  }

  async markAttempt(microgridId: string): Promise<number> {
    this.check(microgridId);
    return this.repository.markAttempt(microgridId);
  }
}
