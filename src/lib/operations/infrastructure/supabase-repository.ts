/**
 * Supabase implementation of `OperationsRepository`.
 *
 * Composition-root module: the ONLY place in the operations plugin allowed to
 * touch the Supabase client or plugin state. Every write is `supabase.rpc`
 * of one of the database's write functions on the caller's own client
 * (docs/investigation-evidence.md E1); no write function is granted to the
 * service role (20261126190000, header item 6), so there is no service-role
 * client to pass here. The tables are read through their own `FOR SELECT`
 * policies. The capability consumes the repository interface from
 * `../repository`; see `__tests__/import-boundary.test.ts`.
 */
import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import { isPluginEnabledForOrg } from "@/lib/plugins/state";
import type { Json } from "@/lib/types/database.gen";
import type {
  Operation,
  OperationAgentRun,
  OperationCaptureResult,
  OperationEvidence,
} from "@/lib/types/domain";
import type {
  AgentRunRow,
  EvidenceSummary,
  OperationsRepository,
  RepositoryError,
  RepositoryOutcome,
} from "../repository";

/** A failed read as the error a repository method throws. */
function readFailed(what: string, error: { code?: string; message?: string }): Error {
  return new Error(`Could not read ${what}: ${error.message ?? "unknown error"}${error.code ? ` (${error.code})` : ""}`);
}

function outcome<T>(answer: {
  data: T | null;
  error: { code?: string; details?: string | null; message?: string } | null;
}): RepositoryOutcome<T> {
  if (answer.error) {
    const error: RepositoryError = {
      code: answer.error.code,
      details: answer.error.details ?? null,
      message: answer.error.message ?? "Unknown database error",
    };
    return { data: null, error };
  }
  if (answer.data === null || answer.data === undefined) {
    return { data: null, error: { message: "The database function returned no value" } };
  }
  return { data: answer.data, error: null };
}

/** The run record's columns the page reads: all but `started_by` and the ids of the operation's own place. */
const AGENT_RUN_COLUMNS =
  "id, status, harness_id, harness_version, model_config_id, steps, tool_calls, input_tokens, output_tokens, cost_micro, latency_ms, started_at, ended_at, trace";

export function createSupabaseOperationsRepository(supabase: SupabaseClient): OperationsRepository {
  return {
    // Rejects when plugin state cannot be read, a database error included,
    // so the capability can tell "off" from "unknown" and fail closed.
    async isPluginEnabled(organizationId: string) {
      return isPluginEnabledForOrg(supabase, organizationId, "operations");
    },

    async getMicrogridOrganization(microgridId: string) {
      const { data, error } = await supabase
        .from("microgrids")
        .select("id, communities!inner(org_id)")
        .eq("id", microgridId)
        .maybeSingle();
      if (error) throw readFailed("the microgrid", error);
      if (!data) return null;
      const row = data as unknown as { id: string; communities: { org_id: string } | { org_id: string }[] };
      const community = Array.isArray(row.communities) ? row.communities[0] : row.communities;
      return community ? { microgridId: row.id, orgId: community.org_id } : null;
    },

    async getMicrogridTimezone(microgridId: string) {
      const { data, error } = await supabase
        .from("microgrids")
        .select("timezone")
        .eq("id", microgridId)
        .maybeSingle<{ timezone: string | null }>();
      if (error) throw readFailed("the microgrid's time zone", error);
      return data?.timezone ?? null;
    },

    async getOperation(operationId: string) {
      const { data, error } = await supabase
        .from("operations")
        .select("*")
        .eq("id", operationId)
        .maybeSingle<Operation>();
      if (error) throw readFailed("the investigation", error);
      return data ?? null;
    },

    async getEvidenceSummaries(operationId: string) {
      const { data, error } = await supabase
        .from("operation_evidence")
        .select("id, attempt_key, outcome, size")
        .eq("operation_id", operationId)
        .order("captured_at", { ascending: true })
        .returns<EvidenceSummary[]>();
      if (error) throw readFailed("the investigation's evidence", error);
      return data ?? [];
    },

    async getEvidence(operationId: string) {
      const { data, error } = await supabase
        .from("operation_evidence")
        .select("*")
        .eq("operation_id", operationId)
        .order("captured_at", { ascending: true })
        .returns<OperationEvidence[]>();
      if (error) throw readFailed("the investigation's evidence", error);
      return data ?? [];
    },

    async listOperations(microgridId: string, limit: number) {
      const { data, error } = await supabase
        .from("operations")
        .select("*")
        .eq("microgrid_id", microgridId)
        .order("created_at", { ascending: false })
        .limit(limit)
        .returns<Operation[]>();
      if (error) throw readFailed("the microgrid's investigations", error);
      return data ?? [];
    },

    async getAgentRun(operationId: string) {
      // Column by column, so `started_by` (the row's one personal datum) is never selected.
      const { data, error } = await supabase
        .from("operation_agent_runs")
        .select(AGENT_RUN_COLUMNS)
        .eq("operation_id", operationId)
        .maybeSingle<AgentRunRow>();
      if (error) throw readFailed("the investigation's assistant run", error);
      return data ?? null;
    },

    async countAgentRunsSince(organizationId: string, since: string) {
      const { count, error } = await supabase
        .from("operation_agent_runs")
        .select("id", { count: "exact", head: true })
        .eq("org_id", organizationId)
        .gt("started_at", since);
      if (error) throw readFailed("the organization's assistant runs", error);
      if (count === null) throw new Error("Could not read the organization's assistant runs: no count");
      return count;
    },

    async createOperation(input) {
      return outcome(
        await supabase.rpc("fn_operation_create", {
          _microgrid_id: input.microgridId,
          _window_date: input.windowDate,
          _window_tz: input.windowTz,
          _window_zone: input.windowZone,
        })
      ) as RepositoryOutcome<Operation>;
    },

    async captureEvidence(input) {
      return outcome<OperationCaptureResult>(
        await supabase.rpc("fn_operation_capture", {
          _operation_id: input.operationId,
          _attempt_key: input.attemptKey,
          _outcome: input.outcome,
          _content: input.content as unknown as Json,
        })
      );
    },

    async recordResult(operationId: string, result: unknown) {
      return outcome(
        await supabase.rpc("fn_operation_result", { _operation_id: operationId, _result: result as Json })
      ) as RepositoryOutcome<Operation>;
    },

    async reserveAgentRun(input) {
      return outcome<OperationAgentRun>(
        await supabase.rpc("fn_operation_agent_run_reserve", {
          _operation_id: input.operationId,
          _harness_id: input.harnessId,
          _harness_version: input.harnessVersion,
          _model_config_id: input.modelConfigId,
        })
      );
    },

    async finishAgentRun(input) {
      return outcome<OperationAgentRun>(
        await supabase.rpc("fn_operation_agent_run_finish", {
          _run_id: input.runId,
          _status: input.status,
          _steps: input.steps,
          _tool_calls: input.toolCalls,
          _input_tokens: input.inputTokens,
          _output_tokens: input.outputTokens,
          _cost_micro: input.costMicro,
          _latency_ms: input.latencyMs,
          _trace: input.trace as Json,
        })
      );
    },

    async transition(operationId, to, failureCode) {
      return outcome(
        await supabase.rpc("fn_operation_transition", {
          _operation_id: operationId,
          _to: to,
          ...(failureCode ? { _failure_code: failureCode } : {}),
        })
      ) as RepositoryOutcome<Operation>;
    },
  };
}
