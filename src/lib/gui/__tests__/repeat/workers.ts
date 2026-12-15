/**
 * The duties the twice-sent cases of pausing and resuming a worker
 * (org.pause-worker, org.resume-worker, #462) are sent to, for
 * ./organization-directory.ts.
 *
 * The cases need one running and one paused duty, and pausing a real duty
 * (notifying-deliver from 20261209130000, monitoring-evaluate from
 * 20261209140000, erpnext-sync from 20261215100000) would stop its work,
 * so they use test jobs.
 * fn_worker_job_spec answers only WORKER_JOBS' jobs and the job CHECKs on
 * mgm_workers refuse a row of any other name, on every write of it
 * (20261208120000 item 3), a pause's included. While the test spec below is
 * in place, the real jobs' workers are unknown to it too, and nothing here
 * writes those workers' rows. These
 * cases send their actions to the real routes, whose functions commit, so
 * the database must know their jobs for the whole test, not one rolled-back
 * block as worker_tables.test.ts and worker_pause_and_view.test.ts use:
 *   - seedWorkers re-issues fn_worker_job_spec, committed, answering for
 *     the two test jobs below and nothing else, and writes their duties,
 *     one active and one paused;
 *   - removeWorkers deletes every worker of a test job (deleting judges no
 *     CHECK) and puts back the newest migration's fn_worker_job_spec, read
 *     from supabase/migrations, so a run that stopped half way is repaired
 *     by the next one's cleanup, which runs before its seed.
 * The rls project runs its files one at a time (vitest.config.ts,
 * fileParallelism: false), so no other suite runs while the test jobs are
 * known; worker_tables.test.ts checks the function came back as its
 * migration wrote it. If that project starts running files in parallel,
 * revisit. Once WORKER_JOBS has a duty, these cases can be sent to a real
 * job's duty instead.
 */
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { runAsDatabaseOwner } from "@/lib/supabase/__tests__/rls.helpers";

export const PAUSE_JOB = "test-repeat-od-pause";
export const RESUME_JOB = "test-repeat-od-resume";
export const WORKERS = {
  pause: "e2810000-0000-4000-9000-000000000001",
  resume: "e2810000-0000-4000-9000-000000000002",
};

function owner(sql: string, what: string): void {
  const result = runAsDatabaseOwner(sql);
  if (!result.ok) throw new Error(`[repeat workers] ${what}: ${result.output}`);
}

/** The newest migration's CREATE statement of fn_worker_job_spec, as worker-jobs.test.ts finds it. */
function migrationSpec(): string {
  const dir = join(process.cwd(), "supabase", "migrations");
  for (const file of readdirSync(dir).filter((f) => f.endsWith(".sql")).sort().reverse()) {
    const sql = readFileSync(join(dir, file), "utf8");
    const found = /CREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION\s+(?:public\.)?fn_worker_job_spec\s*\([\s\S]*?AS\s+\$\$[\s\S]*?\$\$;/i.exec(sql);
    if (found) return found[0];
  }
  throw new Error("[repeat workers] no migration defines fn_worker_job_spec");
}

const TEST_SPEC = `
CREATE OR REPLACE FUNCTION public.fn_worker_job_spec(
  _job TEXT, OUT plugin TEXT, OUT scope TEXT, OUT kind TEXT, OUT failure_limit INTEGER, OUT while_off TEXT)
LANGUAGE plpgsql IMMUTABLE SECURITY INVOKER SET search_path = public, pg_temp
AS $$
BEGIN
  IF _job IN ('${PAUSE_JOB}', '${RESUME_JOB}') THEN
    plugin := 'operations'; scope := 'installation'; kind := 'database'; failure_limit := 3; while_off := 'run';
  END IF;
END;
$$`;

/** Makes the two test jobs known, committed, and writes their duties: one active, one paused for two hours. */
export function seedWorkers(): void {
  owner(TEST_SPEC, "re-issue fn_worker_job_spec");
  owner(
    `INSERT INTO public.mgm_workers (id, job, scope_type, org_id, label, paused_at, paused_until) VALUES
       ('${WORKERS.pause}', '${PAUSE_JOB}', 'installation', NULL, 'Repeat pause duty', NULL, NULL),
       ('${WORKERS.resume}', '${RESUME_JOB}', 'installation', NULL, 'Repeat resume duty', now(), now() + interval '2 hours')`,
    "duties",
  );
}

/** Removes the test jobs' workers and puts back the migration's fn_worker_job_spec; safe to call twice. */
export function removeWorkers(): void {
  owner(`DELETE FROM public.mgm_workers WHERE job LIKE 'test-repeat-%'`, "delete duties");
  owner(migrationSpec(), "put back fn_worker_job_spec");
}
