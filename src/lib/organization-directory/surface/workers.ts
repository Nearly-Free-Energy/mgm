import "server-only";

/**
 * The workers view's loader (`org.workers`, ../workers-model.ts) and the
 * `org.worker` kind's resolvers (#462; RFC #398 § 4.12, open question 5).
 *
 * The view is the installation's (`scope: "installation"`), for a super
 * admin: the host builds its request for any staff caller, so the loader
 * refuses anyone else itself, before it reads, with the 403 a page that is
 * not theirs gets. It reads through fn_worker_status with the caller's own
 * client, which lists the workers the caller can read (for a super admin,
 * every worker) with each job's failure limit and the database's now(); no
 * API role may run fn_worker_job_spec (20261208120000 item 8), so the limit
 * comes only through that function.
 */
import { rolesIncludeSuperAdmin } from "@/lib/auth/access";
import type { InstallationRequest, Loaded, LoadedModel } from "@/lib/gui/surface";
import { WORKER_JOBS } from "@/lib/runtime/worker-jobs";
import { buildWorkersModel, type WorkerStatusRow } from "../workers-model";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const WORKERS_REFUSED = "Only a super admin can see the installation's workers.";

export async function loadWorkers(req: InstallationRequest): Promise<Loaded<LoadedModel<"collection">>> {
  if (!rolesIncludeSuperAdmin(req.roles)) return { ok: false, status: 403, message: WORKERS_REFUSED };
  const { data, error } = await req.supabase.rpc("fn_worker_status");
  if (error) return { ok: false, status: 503, message: "The workers could not be read right now." };
  return { ok: true, model: buildWorkersModel({ workers: (data ?? []) as WorkerStatusRow[], jobs: WORKER_JOBS, fmt: req.fmt }) };
}

/** The worker's row as the caller's own client reads it (the tables' read policy), or null. */
async function readWorker(req: InstallationRequest, id: string): Promise<{ scope_type: string; org_id: string | null } | null> {
  if (!UUID_RE.test(id)) return null;
  const { data, error } = await req.supabase
    .from("mgm_workers")
    .select("scope_type, org_id")
    .eq("id", id)
    .maybeSingle<{ scope_type: string; org_id: string | null }>();
  if (error) throw new Error("org.worker: the worker could not be read");
  return data;
}

/** An organization worker's organization, for a caller who can read it; null for a duty or a worker they cannot read. */
export async function workerOrganization(req: InstallationRequest, id: string): Promise<string | null> {
  return (await readWorker(req, id))?.org_id ?? null;
}

/** Whether the installation holds the worker: a duty, for a super admin, who alone can read one. */
export async function workerInInstallation(req: InstallationRequest, id: string): Promise<boolean> {
  if (!rolesIncludeSuperAdmin(req.roles)) return false;
  return (await readWorker(req, id))?.scope_type === "installation";
}
