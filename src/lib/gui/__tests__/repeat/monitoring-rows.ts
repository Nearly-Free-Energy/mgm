/**
 * Monitoring's rows for the twice-sent test (../repeat.db.test.ts), read as
 * the database owner: no API role, the service role included, reads
 * Monitoring's tables but under the person's own policy (20261209110000
 * header item 5), so the harness's service-role reads cannot see them. Read
 * for the snapshot's microgrids: every column of their rules, which the
 * monitoring.set-rule route writes. The state and the incidents are left
 * out: no action's route writes them (only the worker's functions do, MON
 * 5); if one comes to, read them here too.
 */
import { runAsDatabaseOwner } from "@/lib/supabase/__tests__/rls.helpers";

type Row = Record<string, unknown>;

export function monitoringRows(microgridIds: readonly string[]): Record<"monitoring_rules", Row[]> {
  if (microgridIds.length === 0) return { monitoring_rules: [] };
  const ids = microgridIds.map((id) => `'${id}'`).join(", ");
  const result = runAsDatabaseOwner(
    `SELECT coalesce(json_agg(r ORDER BY r.id), '[]'::json) AS rows FROM (
       SELECT id, microgrid_id, detector, enabled, params, created_at, updated_at, updated_by
         FROM public.monitoring_rules WHERE microgrid_id IN (${ids})) r`,
  );
  if (!result.ok) throw new Error(`[repeat monitoring] ${result.output}`);
  const [row] = JSON.parse(result.stdout) as { rows: Row[] }[];
  return { monitoring_rules: row.rows };
}
