/**
 * OperationsCapability — typed entry point for the operations plugin's
 * domain steps (#133 A2-11; docs/investigation-evidence.md § 3).
 *
 * An investigation is a durable operation whose state lives only in the
 * database (ADR-007 decisions 2 and 3): every step rebuilds its logical scope
 * from the request, reads the operation, acts and returns. The capability
 * keeps nothing between steps, so a step may run in another process, after a
 * restart, or in a second tab at once; the write functions lock the operation
 * and decide which of two concurrent steps wins (E3).
 *
 * Writes go only through the database's write functions, with the caller's
 * own client (the repository): the capability never writes a table, never
 * holds a service role and never records a person other than the one signed
 * in. It checks what it can early, to save a provider read and to answer in
 * its own words; the functions check everything again in SQL, so a race, or a
 * direct call over PostgREST, meets the same refusals.
 *
 * Import boundary: consumes the repository interface and metering's
 * contract only — never a database client. See
 * `__tests__/import-boundary.test.ts`.
 */
import "server-only";

import { randomUUID } from "node:crypto";
import type { MeteringCapabilityContract } from "@/lib/metering/repository";
import {
  buildRefusedSiteDaySnapshot,
  SITE_DAY_DEFECT_EVIDENCE,
  type SiteDayEvidence,
  type SiteDayWindow,
} from "@/lib/metering/site-day-evidence";
import { resolveSiteZone } from "@/lib/metering/site-zone";
import { dayKeyInZone, isCalendarDateKey } from "@/lib/timezone/day-key";
import type { Operation, OperationAgentRun, OperationCaptureResult } from "@/lib/types/domain";
import {
  fromDatabaseRefusal,
  operationsDisabled,
  operationsGateUnavailable,
  operationsUnavailable,
  refusal,
} from "./errors";
import {
  operationsFailure,
  type EvidenceSummary,
  type OperationsCapabilityContract,
  type OperationsFailure,
  type OperationsRepository,
  type OperationsResult,
  type OperationsScope,
} from "./repository";
import { siteDayResultProblem } from "./site-day-result";
import { OperationsReader, toInvestigation, UUID_RE } from "./reader";
import type {
  AssistantRun,
  AssistantRunFigures,
  AssistantRunIdentity,
  CaptureOutcome,
  Investigation,
  InvestigationState,
} from "./types";

/** Evidence E4: at most three records an operation holds. */
const MAX_RECORDS = 3;

/** What the capability needs of metering: the one step that reads a site day as evidence. */
export type SiteDayCapturer = Pick<MeteringCapabilityContract, "captureSiteDay">;

export type OperationsCapabilityOptions = {
  /** The clock the creation step checks the day against; `Date.now` by default. */
  now?: () => number;
  /** The attempt key of a capture that was passed none; a random uuid by default. */
  newAttemptKey?: () => string;
};

const stateOf = (row: Pick<Operation, "status" | "failure_code">): InvestigationState => ({
  status: row.status,
  failureCode: row.failure_code,
});

export class OperationsCapability extends OperationsReader implements OperationsCapabilityContract {
  private readonly now: () => number;
  private readonly newAttemptKey: () => string;

  constructor(
    repo: OperationsRepository,
    scope: OperationsScope,
    private readonly metering: SiteDayCapturer,
    isActive: () => boolean,
    options: OperationsCapabilityOptions = {}
  ) {
    const now = options.now ?? Date.now;
    super(repo, scope, isActive, now);
    this.now = now;
    this.newAttemptKey = options.newAttemptKey ?? randomUUID;
  }

  /**
   * The plugin can be turned off between composition and a step, so each
   * writing step reads its state again, with the composer's policy: off is
   * 409 and an unreadable state is 503, never 409 (the gate's rule,
   * `MgmGate.check` in src/lib/runtime/gate.ts, whose codes and copy these
   * repeat; compose-fail-closed.test.ts compares them). The 503 relies on the
   * repository rejecting when it cannot read the state, as the Supabase
   * repository does through `isPluginEnabledForOrg`; a repository that turns
   * a failed read into `false` would answer 409 here. Read steps ask nothing:
   * stored investigations stay readable while the plugin is off (evidence
   * § 10), whatever the composer in front of them decides.
   */
  private async requirePlugin(): Promise<OperationsFailure | null> {
    let enabled: boolean;
    try {
      enabled = await this.repo.isPluginEnabled(this.scope.organizationId);
    } catch {
      return operationsGateUnavailable();
    }
    return enabled ? null : operationsDisabled();
  }

  // ── Create ──────────────────────────────────────────────────────────────

  /**
   * The window is resolved as `openSiteQuery` resolves it (`resolveSiteZone`):
   * the stored zone when valid, else UTC with `fallback`; a failed zone read
   * is refused, not read as a fallback (evidence O2). The database re-reads
   * the zone and the clock in its own transaction, so a zone changed in
   * between is `window_zone_stale` and the clock it judges the day by is its
   * own; this step's date check only saves the round trip.
   */
  async createInvestigation(query: unknown): Promise<OperationsResult<Investigation>> {
    const inactive = this.ensureActive();
    if (inactive) return inactive;
    const gated = await this.requirePlugin();
    if (gated) return gated;

    if (!query || typeof query !== "object" || Array.isArray(query)) {
      return operationsFailure({
        status: 400,
        code: "operations_invalid_query",
        message: "Invalid investigation query.",
        reason: "request_invalid",
      });
    }
    const q = query as Record<string, unknown>;
    const microgridId = typeof q.microgrid_id === "string" ? q.microgrid_id : "";
    const date = typeof q.date === "string" ? q.date : "";
    if (!UUID_RE.test(microgridId)) return this.invalidId("microgrid_id", "microgrid id");
    if (!isCalendarDateKey(date)) {
      return operationsFailure({
        status: 400,
        code: "operations_invalid_date",
        message: "Invalid date — expected a calendar day as YYYY-MM-DD.",
        field: "date",
        reason: "request_invalid",
      });
    }

    const mismatch = await this.requireMicrogrid(microgridId);
    if (mismatch) return mismatch;

    let stored: string | null;
    try {
      stored = await this.repo.getMicrogridTimezone(microgridId);
    } catch {
      return operationsFailure({
        status: 503,
        code: "operations_timezone_unavailable",
        message: "This microgrid's time zone could not be read. Try again shortly.",
        reason: "zone_unavailable",
      });
    }
    const { timezone, zone } = resolveSiteZone(stored);
    if (date >= dayKeyInZone(this.now(), timezone)) return refusal("window_not_closed");

    const created = await this.repo.createOperation({
      microgridId,
      windowDate: date,
      windowTz: timezone,
      windowZone: zone,
    });
    if (created.error) return fromDatabaseRefusal(created.error);
    return { ok: true, data: toInvestigation(created.data) };
  }

  // ── Capture ─────────────────────────────────────────────────────────────

  async captureEvidence(
    operationId: string,
    options: { attemptKey?: string } = {}
  ): Promise<OperationsResult<CaptureOutcome>> {
    const inactive = this.ensureActive();
    if (inactive) return inactive;
    const gated = await this.requirePlugin();
    if (gated) return gated;

    if (options.attemptKey !== undefined && !UUID_RE.test(options.attemptKey)) {
      return this.invalidId("attempt_key", "attempt key");
    }
    const attemptKey = (options.attemptKey ?? this.newAttemptKey()).toLowerCase();

    const loaded = await this.loadOperation(operationId);
    if (!loaded.ok) return loaded;
    const { operation } = loaded;

    // What the database would answer after the read, asked first so a step
    // that cannot store anything does not read the provider. The function
    // decides again, in its lock, so a race is its answer, not this one.
    let summaries: EvidenceSummary[];
    try {
      summaries = await this.repo.getEvidenceSummaries(operation.id);
    } catch {
      return operationsUnavailable();
    }
    const repeat = summaries.find((record) => record.attempt_key.toLowerCase() === attemptKey);
    if (repeat) {
      // E4: a retry of one request gets the stored record, whatever the
      // operation's state.
      return {
        ok: true,
        data: {
          disposition: "repeated",
          evidence: { id: repeat.id, outcome: repeat.outcome, size: repeat.size },
          investigation: stateOf(operation),
        },
      };
    }
    if (operation.status !== "running") return refusal("operation_not_running");
    if (summaries.some((record) => record.outcome === "read")) {
      return refusal("operation_read_captured");
    }
    if (summaries.length >= MAX_RECORDS) return refusal("operation_capture_limit");

    const window: SiteDayWindow = {
      date: operation.window_date,
      tz: operation.window_tz,
      zone: operation.window_zone,
    };
    let capture: Awaited<ReturnType<SiteDayCapturer["captureSiteDay"]>>;
    try {
      capture = await this.metering.captureSiteDay(
        { microgrid_id: operation.microgrid_id, date: operation.window_date },
        window
      );
    } catch (error) {
      // captureSiteDay throws only when the operation's own window is not a
      // valid one (SiteDayEvidenceDefect): MGM's defect, with nothing stored
      // and the operation still running. Log the class, never a message.
      console.error("MGM investigation capture failed", {
        name: error instanceof Error ? error.name : typeof error,
      });
      return operationsFailure({
        status: 500,
        code: "operations_capture_failed",
        message: "The day could not be read as evidence. The investigation is unchanged.",
        reason: "internal_error",
      });
    }

    if (capture.outcome === "access_refused") {
      // O4: metering refused the person. Only an authorization refusal
      // arrives as this outcome (401 or 403); anything else here, a 503
      // above all, is not a statement about the person's access and is never
      // recorded as one.
      if (capture.status !== 401 && capture.status !== 403) return operationsUnavailable();
      const ended = await this.repo.transition(operation.id, "failed", "access_refused");
      // If the function refuses the person too, nothing is recorded and the
      // operation stays running (O4).
      if (ended.error) return fromDatabaseRefusal(ended.error);
      return { ok: true, data: { disposition: "operation_failed", investigation: stateOf(ended.data) } };
    }

    let outcome: "read" | "refused" = capture.outcome;
    let content: SiteDayEvidence = capture.snapshot;
    if (capture.outcome === "read" && capture.endedBeforeDay) {
      const zoneChanged = capture.zoneRead.tz !== window.tz || capture.zoneRead.zone !== window.zone;
      if (!zoneChanged) {
        // E4: waiting is a running operation whose last read ended before
        // the day did. Nothing is stored and nothing changes.
        return { ok: true, data: { disposition: "waiting", investigation: stateOf(operation) } };
      }
      // O2: a read in another zone ends the operation `window_changed` and
      // "the operation does not wait for that", even when the day has not
      // ended in the new zone. The function compares the zone only for a
      // snapshot of the right form, and a partial read holds too few bins
      // for it, so the step sends a refused snapshot in the zone that was
      // read; the function ends the operation and stores nothing, so the
      // placeholder reason is never kept. If the function stops comparing
      // the zone before it checks the shape, or starts storing the content
      // of a window_changed capture, revisit.
      outcome = "refused";
      content = buildRefusedSiteDaySnapshot({
        date: window.date,
        zone: capture.zoneRead,
        provider: null,
        sources: null,
        refusal: SITE_DAY_DEFECT_EVIDENCE,
      });
    }

    // The zone the read used is in the snapshot's window; the function
    // compares it with the operation's (O2) and ends the operation
    // `window_changed` itself, so this step passes the snapshot as it is.
    const stored = await this.repo.captureEvidence({
      operationId: operation.id,
      attemptKey,
      outcome,
      content,
    });
    if (stored.error) return fromDatabaseRefusal(stored.error);
    return answerOfCapture(stored.data);
  }

  // ── Result and cancel ───────────────────────────────────────────────────

  async writeResult(operationId: string, result: unknown): Promise<OperationsResult<Investigation>> {
    const inactive = this.ensureActive();
    if (inactive) return inactive;
    const gated = await this.requirePlugin();
    if (gated) return gated;

    const loaded = await this.loadOperation(operationId);
    if (!loaded.ok) return loaded;

    const problem = siteDayResultProblem(result);
    if (problem) {
      return operationsFailure({
        ...refusal("result_shape_invalid"),
        reason: problem,
      });
    }
    const written = await this.repo.recordResult(loaded.operation.id, result);
    if (written.error) return fromDatabaseRefusal(written.error);
    return { ok: true, data: toInvestigation(written.data) };
  }

  // ── The assistant's run record (ADR-009 decision 6) ─────────────────────

  async reserveAssistantRun(
    operationId: string,
    identity: AssistantRunIdentity
  ): Promise<OperationsResult<AssistantRun>> {
    const inactive = this.ensureActive();
    if (inactive) return inactive;
    const gated = await this.requirePlugin();
    if (gated) return gated;

    const loaded = await this.loadOperation(operationId);
    if (!loaded.ok) return loaded;
    if (loaded.operation.status !== "running") return refusal("operation_not_running");

    // The function decides again, in its lock: the one run of the operation
    // and the organization's cap are its answers, not this step's.
    const reserved = await this.repo.reserveAgentRun({ operationId: loaded.operation.id, ...identity });
    if (reserved.error) return fromDatabaseRefusal(reserved.error);
    return { ok: true, data: toAssistantRun(reserved.data) };
  }

  async finishAssistantRun(runId: string, figures: AssistantRunFigures): Promise<OperationsResult<AssistantRun>> {
    const inactive = this.ensureActive();
    if (inactive) return inactive;
    const gated = await this.requirePlugin();
    if (gated) return gated;
    if (!UUID_RE.test(runId)) return this.invalidId("run_id", "run id");

    const finished = await this.repo.finishAgentRun({ runId, ...figures });
    if (finished.error) return fromDatabaseRefusal(finished.error);
    return { ok: true, data: toAssistantRun(finished.data) };
  }

  async cancelInvestigation(operationId: string): Promise<OperationsResult<Investigation>> {
    const inactive = this.ensureActive();
    if (inactive) return inactive;
    const gated = await this.requirePlugin();
    if (gated) return gated;

    const loaded = await this.loadOperation(operationId);
    if (!loaded.ok) return loaded;

    const cancelled = await this.repo.transition(loaded.operation.id, "cancelled", null);
    if (cancelled.error) return fromDatabaseRefusal(cancelled.error);
    return { ok: true, data: toInvestigation(cancelled.data) };
  }

}

const toAssistantRun = (row: OperationAgentRun): AssistantRun => ({
  id: row.id,
  operationId: row.operation_id,
  status: row.status,
  startedAt: row.started_at,
});

/** The capture function's answer as a step's. A composite with a null where it must hold a value is not one the function returns. */
function answerOfCapture(answer: OperationCaptureResult): OperationsResult<CaptureOutcome> {
  if (!answer || !answer.operation_status) return operationsUnavailable();
  const investigation = { status: answer.operation_status, failureCode: answer.failure_code };
  if (answer.disposition === "operation_failed") {
    return { ok: true, data: { disposition: "operation_failed", investigation } };
  }
  if (
    (answer.disposition === "stored" || answer.disposition === "repeated") &&
    answer.evidence_id &&
    answer.evidence_outcome &&
    answer.evidence_size !== null
  ) {
    return {
      ok: true,
      data: {
        disposition: answer.disposition,
        evidence: { id: answer.evidence_id, outcome: answer.evidence_outcome, size: answer.evidence_size },
        investigation,
      },
    };
  }
  return operationsUnavailable();
}
