/**
 * OperationsReader — the read steps of the operations capability (#133
 * A2-11, A2-13; docs/investigation-evidence.md § 3, § 10).
 *
 * A stored investigation stays readable while the operations plugin is off
 * (evidence § 10, and the `FOR SELECT` policies that ask no gate), so the
 * reads are a class of their own: the capability extends it with its writing
 * steps, and `composeOperationsReader` (./compose.ts) hands out only these
 * two methods, with no gate, to a caller that must read while the plugin is
 * off. Each read goes through the caller's own client, so the tables' own
 * policies decide what is visible, and each checks the operation or
 * microgrid against this request's organization first.
 *
 * Like the capability, it keeps nothing between steps and imports the
 * repository interface only (`__tests__/import-boundary.test.ts`).
 */
import "server-only";

import { siteDayEvidenceSchema, type SiteDayEvidence } from "@/lib/metering/site-day-evidence";
import type { Operation, OperationEvidence } from "@/lib/types/domain";
import { operationsUnavailable } from "./errors";
import {
  operationsFailure,
  type AgentRunRow,
  type OperationsFailure,
  type OperationsReaderContract,
  type OperationsRepository,
  type OperationsResult,
  type OperationsScope,
} from "./repository";
import { runWindowStart, stopOf } from "./assistant-run";
import type { AssistantRunHistory, AssistantRunRecord, Investigation, InvestigationDetail, InvestigationEvidence } from "./types";

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const LIST_LIMIT_DEFAULT = 50;
const LIST_LIMIT_MAX = 200;

export function toInvestigation(row: Operation): Investigation {
  return {
    id: row.id,
    microgridId: row.microgrid_id,
    organizationId: row.org_id,
    windowDate: row.window_date,
    windowTz: row.window_tz,
    windowZone: row.window_zone,
    status: row.status,
    failureCode: row.failure_code,
    result: row.result,
    resultSize: row.result_size,
    createdAt: row.created_at,
    endedAt: row.ended_at,
  };
}

export function toEvidence(row: OperationEvidence): InvestigationEvidence {
  const parsed = siteDayEvidenceSchema.safeParse(row.content);
  return {
    id: row.id,
    attemptKey: row.attempt_key,
    schemaName: row.schema_name,
    outcome: row.outcome,
    size: row.size,
    capturedAt: row.captured_at,
    // The schema's inferred type is wider than the declared one (its literals
    // are numbers), and the declared one is what the builder produces.
    snapshot: parsed.success ? (parsed.data as SiteDayEvidence) : null,
  };
}

function toAssistantRunRecord(row: AgentRunRow): AssistantRunRecord {
  return {
    id: row.id,
    status: row.status,
    harnessId: row.harness_id,
    harnessVersion: row.harness_version,
    modelConfigId: row.model_config_id,
    steps: row.steps,
    toolCalls: row.tool_calls,
    inputTokens: row.input_tokens,
    outputTokens: row.output_tokens,
    costMicro: row.cost_micro,
    latencyMs: row.latency_ms,
    startedAt: row.started_at,
    endedAt: row.ended_at,
    stop: stopOf(row.trace, row.status),
  };
}

export class OperationsReader implements OperationsReaderContract {
  constructor(
    protected readonly repo: OperationsRepository,
    protected readonly scope: OperationsScope,
    protected readonly isActive: () => boolean,
    /** The clock the run history's 24-hour window is counted from. */
    protected readonly clock: () => number = Date.now
  ) {}

  protected ensureActive(): OperationsFailure | null {
    if (this.isActive()) return null;
    return operationsFailure({
      status: 500,
      code: "operations_composition_disposed",
      message: "This operations composition has been disposed. Compose it again for a new request.",
    });
  }

  protected scopeMismatch(): OperationsFailure {
    return operationsFailure({
      status: 403,
      code: "operations_scope_mismatch",
      message: "Not authorized to act on this organization.",
      reason: "forbidden",
    });
  }

  protected invalidId(field: string, what: string): OperationsFailure {
    return operationsFailure({
      status: 400,
      code: `operations_invalid_${field}`,
      message: `Invalid ${what} — expected UUID.`,
      field,
      reason: "request_invalid",
    });
  }

  /**
   * The operation, read through the table's own policy: not found when the
   * caller cannot see it, `operations_scope_mismatch` when they can (a super
   * admin sees every organization's) but it is not this request's
   * organization's. A failed read is `operations_unavailable`, not a missing
   * operation.
   */
  protected async loadOperation(
    operationId: string
  ): Promise<{ ok: true; operation: Operation } | OperationsFailure> {
    if (!UUID_RE.test(operationId)) return this.invalidId("operation_id", "investigation id");
    let operation: Operation | null;
    try {
      operation = await this.repo.getOperation(operationId);
    } catch {
      return operationsUnavailable();
    }
    if (!operation) {
      return operationsFailure({
        status: 404,
        code: "operations_not_found",
        message: "No such investigation.",
      });
    }
    if (operation.org_id !== this.scope.organizationId) return this.scopeMismatch();
    return { ok: true, operation };
  }

  /** The microgrid's organization checked against this request's. */
  protected async requireMicrogrid(microgridId: string): Promise<OperationsFailure | null> {
    if (!UUID_RE.test(microgridId)) return this.invalidId("microgrid_id", "microgrid id");
    let resolved: { microgridId: string; orgId: string } | null;
    try {
      resolved = await this.repo.getMicrogridOrganization(microgridId);
    } catch {
      // A failed lookup is not a microgrid the caller may not act on.
      return operationsUnavailable();
    }
    if (!resolved || resolved.orgId !== this.scope.organizationId) return this.scopeMismatch();
    return null;
  }

  // ── Reads ───────────────────────────────────────────────────────────────

  async getInvestigation(operationId: string): Promise<OperationsResult<InvestigationDetail>> {
    const inactive = this.ensureActive();
    if (inactive) return inactive;
    const loaded = await this.loadOperation(operationId);
    if (!loaded.ok) return loaded;
    let evidence: OperationEvidence[];
    try {
      evidence = await this.repo.getEvidence(loaded.operation.id);
    } catch {
      return operationsUnavailable();
    }
    return {
      ok: true,
      data: { investigation: toInvestigation(loaded.operation), evidence: evidence.map(toEvidence) },
    };
  }

  /**
   * The operation's assistant run and the organization's runs of the last 24
   * hours, both through the caller's own client: the table's `FOR SELECT`
   * policy shows a person the runs of the microgrids they can access, so
   * another organization's runs are never counted and a person who cannot see
   * the operation gets the operation's own refusal first. The count is the
   * page's figure; the cap itself is the database's, in the reserve function.
   */
  async getAssistantRunHistory(operationId: string): Promise<OperationsResult<AssistantRunHistory>> {
    const inactive = this.ensureActive();
    if (inactive) return inactive;
    const loaded = await this.loadOperation(operationId);
    if (!loaded.ok) return loaded;
    try {
      const [row, startedLast24h] = await Promise.all([
        this.repo.getAgentRun(loaded.operation.id),
        this.repo.countAgentRunsSince(this.scope.organizationId, runWindowStart(this.clock())),
      ]);
      return {
        ok: true,
        data: { investigation: toInvestigation(loaded.operation), run: row ? toAssistantRunRecord(row) : null, startedLast24h },
      };
    } catch {
      return operationsUnavailable();
    }
  }

  async listInvestigations(
    microgridId: string,
    options: { limit?: number } = {}
  ): Promise<OperationsResult<Investigation[]>> {
    const inactive = this.ensureActive();
    if (inactive) return inactive;
    const limit = options.limit ?? LIST_LIMIT_DEFAULT;
    if (!Number.isInteger(limit) || limit < 1 || limit > LIST_LIMIT_MAX) {
      return operationsFailure({
        status: 400,
        code: "operations_invalid_limit",
        message: `Invalid limit — expected a whole number from 1 to ${LIST_LIMIT_MAX}.`,
        field: "limit",
        reason: "request_invalid",
      });
    }
    const mismatch = await this.requireMicrogrid(microgridId);
    if (mismatch) return mismatch;
    try {
      const rows = await this.repo.listOperations(microgridId, limit);
      return { ok: true, data: rows.map(toInvestigation) };
    } catch {
      return operationsUnavailable();
    }
  }}
