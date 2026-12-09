/**
 * Supabase implementation of `NotifyingDeliveryRepository` (../delivery.ts):
 * the notifying-deliver job's calls to its worker functions (migration
 * 20261209130000), made with the route's service client, the job's database
 * identity (RFC #398 open question 1, option (a)). Each function checks that
 * the worker and run it is given are a live lease of the job
 * (fn_worker_lease_live), so every call passes the leased run. Nothing here
 * builds a client.
 */
import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import {
  NotifyingDeliveryError,
  type ClaimAnswer,
  type DeliveryStatus,
  type DueOrganization,
  type NotifyingDeliveryRepository,
  type PruneAnswer,
} from "../delivery";
import { NOTICE_SEVERITIES, type NoticeSeverity } from "../topics";

type RpcError = { code?: string; details?: string | null; message?: string } | null;

function refused(what: string, error: NonNullable<RpcError>): NotifyingDeliveryError {
  return new NotifyingDeliveryError(`${what}: ${error.message ?? "database error"}`, error.details ?? null);
}

type DueRow = { org_id: string; due: number; oldest_due_at: string | null; overdue: boolean; failing: boolean };

type ClaimRow = {
  disposition: "claimed" | "dropped" | "failed";
  delivery_id: string;
  channel: string;
  error_code: string | null;
  attempt_count: number;
  notice_id: string | null;
  topic: string | null;
  event: string | null;
  severity: string | null;
  source_id: string | null;
  facts: unknown;
  labels: unknown;
  notice_created_at: string | null;
  address: string | null;
  organization_name: string | null;
};

const isSeverity = (value: string | null): value is NoticeSeverity =>
  value !== null && (NOTICE_SEVERITIES as readonly string[]).includes(value);

export function claimAnswer(rows: readonly ClaimRow[]): ClaimAnswer {
  const answer: ClaimAnswer = { claimed: [], settled: [] };
  for (const row of rows) {
    if (row.disposition === "claimed") {
      if (!row.notice_id || !row.topic || !row.event || !isSeverity(row.severity) || !row.source_id || !row.notice_created_at || !row.address) {
        throw new NotifyingDeliveryError(`fn_notifying_claim answered an incomplete row for ${row.delivery_id}`, null);
      }
      answer.claimed.push({
        deliveryId: row.delivery_id,
        channel: row.channel,
        attemptCount: row.attempt_count,
        noticeId: row.notice_id,
        topic: row.topic,
        event: row.event,
        severity: row.severity,
        sourceId: row.source_id,
        facts: row.facts,
        labels: row.labels,
        noticeCreatedAt: row.notice_created_at,
        address: row.address,
        organizationName: row.organization_name,
      });
    } else if (row.disposition === "dropped" || row.disposition === "failed") {
      answer.settled.push({ deliveryId: row.delivery_id, disposition: row.disposition, code: row.error_code ?? "" });
    } else {
      throw new NotifyingDeliveryError(`fn_notifying_claim answered an unknown disposition for ${row.delivery_id}`, null);
    }
  }
  return answer;
}

const STATUSES: readonly DeliveryStatus[] = ["sent", "pending", "failed", "dropped"];

export function createSupabaseDeliveryRepository(service: SupabaseClient): NotifyingDeliveryRepository {
  return {
    async due(worker) {
      const { data, error } = await service.rpc("fn_notifying_due", { _worker: worker.workerId, _run: worker.runId });
      if (error) throw refused("Could not read the deliveries due", error);
      return ((data ?? []) as DueRow[]).map(
        (row): DueOrganization => ({
          organizationId: row.org_id,
          due: row.due,
          oldestDueAt: row.oldest_due_at,
          overdue: row.overdue,
          failing: row.failing,
        })
      );
    },

    async prune(worker) {
      const { data, error } = await service.rpc("fn_notifying_prune", { _worker: worker.workerId, _run: worker.runId });
      if (error) throw refused("Could not run Notifying's retention pass", error);
      const row = (Array.isArray(data) ? data[0] : data) as { notices_deleted: number; deliveries_dropped: number } | null;
      const answer: PruneAnswer = { noticesDeleted: row?.notices_deleted ?? 0, deliveriesDropped: row?.deliveries_dropped ?? 0 };
      return answer;
    },

    async claim(worker, organizationId, limit) {
      const { data, error } = await service.rpc("fn_notifying_claim", {
        _worker: worker.workerId,
        _run: worker.runId,
        _org: organizationId,
        _limit: limit,
      });
      if (error) throw refused("Could not claim deliveries", error);
      return claimAnswer((data ?? []) as ClaimRow[]);
    },

    async settle(worker, deliveryId, outcome, code) {
      const { data, error } = await service.rpc("fn_notifying_settle", {
        _worker: worker.workerId,
        _run: worker.runId,
        _delivery: deliveryId,
        _outcome: outcome,
        // The function's default is NULL; sent takes no code.
        ...(code === null ? {} : { _error_code: code }),
      });
      if (error) throw refused(`Could not settle delivery ${deliveryId}`, error);
      if (typeof data !== "string" || !(STATUSES as readonly string[]).includes(data)) {
        throw new NotifyingDeliveryError(`fn_notifying_settle answered an unknown status for ${deliveryId}`, null);
      }
      return data as DeliveryStatus;
    },
  };
}
