/**
 * Notifying's rows for the twice-sent test (../repeat.db.test.ts), read as
 * the database owner: no API role, the service role included, holds a
 * privilege on Notifying's tables (20261208150000 header item 4), so the
 * harness's service-role reads cannot see them. Read for the snapshot's
 * organizations: every column of their subscriptions, which the subscribe
 * and unsubscribe routes write. The notices and deliveries are left out:
 * no action's route writes them (fn_notifying_enqueue is executable by no
 * role); if one comes to, read them here too.
 */
import { runAsDatabaseOwner } from "@/lib/supabase/__tests__/rls.helpers";

type Row = Record<string, unknown>;

export function notifyingRows(orgIds: readonly string[]): Record<"notifying_subscriptions", Row[]> {
  if (orgIds.length === 0) return { notifying_subscriptions: [] };
  const orgs = orgIds.map((id) => `'${id}'`).join(", ");
  const result = runAsDatabaseOwner(
    `SELECT coalesce(json_agg(s ORDER BY s.id), '[]'::json) AS rows FROM (
       SELECT id, user_id, org_id, topic, channel, minimum_severity, created_at, updated_at
         FROM public.notifying_subscriptions WHERE org_id IN (${orgs})) s`,
  );
  if (!result.ok) throw new Error(`[repeat notifying] ${result.output}`);
  const [row] = JSON.parse(result.stdout) as { rows: Row[] }[];
  return { notifying_subscriptions: row.rows };
}
