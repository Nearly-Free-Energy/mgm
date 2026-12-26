import { notFound } from "next/navigation";
import Link from "next/link";
import { createClient } from "@/lib/supabase/server";
import { keepTenantOnlyToTenantPages } from "@/lib/gui/host/server/tenant-pages";
import { isPluginEnabledForOrg } from "@/lib/plugins/state";
import { SITE_CHECKS_PLUGIN_NAME } from "@/lib/plugins/bundled";
import { listRuns, listVersions, microgridOrganization } from "@/lib/site-checks/read";
import { runHref } from "@/lib/site-checks/names";
import { SITE_CHECKS_DISABLED_MESSAGE } from "@/lib/site-checks/refusals";
import { EmptyState } from "@/components/ui/empty-state";
import { StatusChip } from "@/components/ui/status-chip";
import { ImportChecklistForm, StartRunForm, When } from "./checks-forms";

// Microgrid → Site checks (RFC #525, docs/site-checks.md § 7 screen 1): the
// microgrid's runs, newest first, each with its counts (meets, fails,
// clarify, open), Start a run, and Import a checklist for the organization.
// Every read is the caller's own client under the tables' staff read
// policies, and none asks the plugin gate, so the runs stay readable while
// the plugin is off; the forms are hidden then, since their routes refuse.

export default async function SiteChecksPage({ params }: { params: Promise<{ id: string }> }) {
  await keepTenantOnlyToTenantPages();
  const { id } = await params;
  const supabase = await createClient();

  const microgrid = await microgridOrganization(supabase, id);
  if (!microgrid) notFound();

  const [runs, versions, on] = await Promise.all([
    listRuns(supabase, id),
    listVersions(supabase, microgrid.orgId),
    isPluginEnabledForOrg(supabase, microgrid.orgId, SITE_CHECKS_PLUGIN_NAME).catch(() => false),
  ]);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-title font-semibold text-foreground">Site checks</h2>
          <p className="mt-1 text-dense text-muted-foreground">
            Checklists worked through at this site, line by line. Each line saves as it is entered.
          </p>
        </div>
      </div>

      {!on && (
        <p role="status" className="rounded-md border border-border bg-warning-muted px-4 py-3 text-dense text-warning-fg">
          {SITE_CHECKS_DISABLED_MESSAGE}
        </p>
      )}

      {on && versions.length > 0 && <StartRunForm microgridId={id} versions={versions} />}

      {runs.length === 0 ? (
        <EmptyState
          eyebrow="Site checks"
          title="No runs yet"
          body={
            versions.length === 0
              ? "Import a checklist for the organization first, then start a run of it here."
              : "Start a run of a checklist to record this site's checks."
          }
        />
      ) : (
        <ul className="divide-y divide-border rounded-md border border-border bg-card" aria-label="Runs">
          {runs.map((run) => {
            const settled = run.lines - run.counts.open;
            return (
              <li key={run.id}>
                <Link
                  href={runHref(id, run.id)}
                  className="flex min-h-11 flex-col gap-2 px-4 py-3 hover:bg-muted focus:outline-none focus:ring-2 focus:ring-ring sm:flex-row sm:items-center sm:justify-between"
                >
                  <div className="min-w-0">
                    <p className="truncate text-body font-medium text-foreground">
                      {run.title ?? run.checklist}
                    </p>
                    <p className="text-caption text-muted-foreground">
                      {run.checklist}, version {run.version} · started <When value={run.startedAt} />
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <StatusChip kind="siteCheckRun" status={run.status} />
                    <span className="text-caption tabular-nums text-muted-foreground">
                      {run.counts.meets} meets · {run.counts.fails} fails · {run.counts.clarify} clarify · {run.counts.open} open
                    </span>
                    <span className="sr-only">
                      {settled} of {run.lines} lines settled
                    </span>
                  </div>
                </Link>
              </li>
            );
          })}
        </ul>
      )}

      {on && <ImportChecklistForm organizationId={microgrid.orgId} />}
    </div>
  );
}
