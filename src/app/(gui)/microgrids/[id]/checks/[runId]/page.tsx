import { notFound } from "next/navigation";
import Link from "next/link";
import { createClient } from "@/lib/supabase/server";
import { keepTenantOnlyToTenantPages } from "@/lib/gui/host/server/tenant-pages";
import { isPluginEnabledForOrg } from "@/lib/plugins/state";
import { SITE_CHECKS_PLUGIN_NAME } from "@/lib/plugins/bundled";
import { loadRun } from "@/lib/site-checks/read";
import { exportRunPath, printHref, runsHref } from "@/lib/site-checks/names";
import { SITE_CHECKS_DISABLED_MESSAGE } from "@/lib/site-checks/refusals";
import { StatusChip } from "@/components/ui/status-chip";
import { RunLines } from "./run-lines";

// One run, line by line (RFC #525, docs/site-checks.md § 7 screen 2),
// phone first: the lines grouped by section, one card each, with the status
// buttons, the reading with its unit and limit, the comment and the photos.
// Each line saves when it changes (checks.record-result); a bar at the top
// says how many lines are left and whether everything is saved. Read with
// the caller's own client; photos through signed links (five minutes, so a
// page left open re-reads them on refresh).

export default async function SiteCheckRunPage({ params }: { params: Promise<{ id: string; runId: string }> }) {
  await keepTenantOnlyToTenantPages();
  const { id, runId } = await params;
  const supabase = await createClient();

  const view = await loadRun(supabase, runId);
  if (!view || view.run.microgridId !== id) notFound();
  const on = await isPluginEnabledForOrg(supabase, view.run.orgId, SITE_CHECKS_PLUGIN_NAME).catch(() => false);
  const editable = on && view.run.status === "in_progress";

  return (
    <div className="space-y-4">
      <div className="space-y-1">
        <Link href={runsHref(id)} className="inline-flex min-h-11 items-center text-dense text-primary hover:underline">
          All runs
        </Link>
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="text-title font-semibold text-foreground">{view.run.title ?? view.run.checklist}</h2>
          <StatusChip kind="siteCheckRun" status={view.run.status} />
        </div>
        <p className="text-caption text-muted-foreground">
          {view.run.checklist}, version {view.run.version}
        </p>
        <p className="flex flex-wrap gap-x-4 text-dense">
          <Link href={printHref(id, runId)} className="inline-flex min-h-11 items-center text-primary hover:underline">
            Print with results
          </Link>
          <Link href={printHref(id, runId, true)} className="inline-flex min-h-11 items-center text-primary hover:underline">
            Print blank
          </Link>
          <a href={exportRunPath(runId)} className="inline-flex min-h-11 items-center text-primary hover:underline">
            Export (JSON)
          </a>
        </p>
      </div>

      {!on && (
        <p role="status" className="rounded-md border border-border bg-warning-muted px-4 py-3 text-dense text-warning-fg">
          {SITE_CHECKS_DISABLED_MESSAGE}
        </p>
      )}

      <RunLines runId={runId} lines={view.lines} editable={editable} submitted={view.run.status === "submitted"} />
    </div>
  );
}
