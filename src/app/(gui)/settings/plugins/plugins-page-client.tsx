"use client";

import * as React from "react";
import {
  ASSISTANT_PLUGIN_NAME,
  MONITORING_PLUGIN_NAME,
  ERPNEXT_PLUGIN_NAME,
  SITE_CHECKS_PLUGIN_NAME,
  NOTIFYING_PLUGIN_NAME,
  OPERATIONS_PLUGIN_NAME,
  TENANT_APP_PLUGIN_NAME,
} from "@/lib/plugins/bundled";

type PluginView = {
  name: string;
  displayName: string;
  description: string;
  version: string;
  enabled: boolean;
  core: boolean;
  dependencies: string[];
  disabledDependencies: string[];
  ready: boolean;
  provides: string[];
};

type AuditView = {
  id: string;
  plugin_name: string;
  action: string;
  previous_enabled: boolean | null;
  new_enabled: boolean;
  actor_user_id: string | null;
  created_at: string;
};

/** What turning a plugin off means, shown under a plugin that is off. */
function offNote(name: string): string {
  if (name === TENANT_APP_PLUGIN_NAME) {
    return "While it is off, this organization's tenants cannot open the tenant app. The access they have been given is kept.";
  }
  if (name === OPERATIONS_PLUGIN_NAME) {
    // The four routes under /api/microgrids/[id]/investigations (start,
    // continue, cancel and assist) call composeOperations, which refuses
    // while the plugin is off, and the plugin's views read through
    // composeOperationsReader, which asks no gate
    // (src/lib/operations/compose.ts). If a route there stops calling
    // composeOperations, or a view stops reading through the reader, revisit
    // this note. It says "stored" and does not say records are kept:
    // retention deletes expired investigations whatever the plugin's state
    // (ADR-007 decision 3).
    return "While it is off, no investigation can be started, continued or cancelled, and the assistant cannot be asked about one. Stored investigations stay readable.";
  }
  if (name === ASSISTANT_PLUGIN_NAME) {
    // The GUI host refuses every assistant step about an organization whose
    // assistant plugin is off (assistantGate in
    // src/lib/gui/host/server/agent.ts). The switch holds at MGM's routes,
    // not at the database (ADR-007 decision 5), so this says "through MGM".
    return "While it is off, no assistant can read this organization through MGM.";
  }
  if (name === NOTIFYING_PLUGIN_NAME) {
    // fn_notifying_enqueue answers 'skipped' while it is off, so no notice
    // is stored (20261208150000), and NTF 2's notifying-deliver job takes no
    // delivery of an organization with it off and drops what was queued
    // before it was turned on again (RFC #454 § 4.9). If either stops
    // holding, revisit this note.
    return "While it is off, no notice is stored or sent for this organization, and notices waiting to be sent are not sent later. Subscriptions are kept.";
  }
  if (name === MONITORING_PLUGIN_NAME) {
    // fn_monitoring_set_rule refuses while it is off (20261209110000), the
    // incidents' read policy asks no plugin, and MON 5's monitoring-evaluate
    // job takes no microgrid of an organization with it off and resolves
    // incidents left open as unchecked when it is turned on again (RFC #454
    // § 4.9). If any of that stops holding, revisit this note.
    return "While it is off, this organization's sites are not checked and no incident is opened. Rules and past incidents are kept, and incidents stay readable.";
  }
  if (name === ERPNEXT_PLUGIN_NAME) {
    // fn_erpnext_save_connection and fn_erpnext_save_selection refuse while
    // it is off (20261214100000), and the connection's and the postings'
    // read policies ask no plugin. The erpnext-sync job takes no
    // organization with the plugin off (fn_erpnext_sync_due, composeWorker)
    // and its enqueue, claim and create steps ask again (20261215100000;
    // RFC #494 § 6.6). If any of that stops holding, revisit this note.
    return "While it is off, nothing is sent to this organization's books and its connection cannot be changed. The connection and the record of what was posted are kept.";
  }
  if (name === SITE_CHECKS_PLUGIN_NAME) {
    // Every site checks function and the photo bucket's upload policy refuse
    // while it is off (20261221100000, 20261221110000), and the tables' and
    // the bucket's read policies ask no plugin. If any of that stops
    // holding, revisit this note.
    return "While it is off, no checklist can be imported, no run started and no line recorded. Checklists, runs, results and photos are kept and stay readable.";
  }
  return "Disabled plugins keep existing records; community, microgrid, and tenant writes fail closed until the plugin is re-enabled.";
}

export type PluginsOrgView = {
  id: string;
  name: string;
  plugins: PluginView[];
  audit: AuditView[];
};

function dependencyLabel(name: string, plugins: PluginView[]): string {
  return plugins.find((plugin) => plugin.name === name)?.displayName ?? name;
}

export function PluginsPageClient({ orgs }: { orgs: PluginsOrgView[] }) {
  const [sections, setSections] = React.useState(orgs);
  const [pending, setPending] = React.useState<string | null>(null);
  const [errorByOrg, setErrorByOrg] = React.useState<Record<string, string>>({});

  async function refreshOrg(orgId: string) {
    const res = await fetch(`/api/organizations/${orgId}/plugins`, {
      method: "GET",
    });
    if (!res.ok) {
      const body = (await res.json().catch(() => ({}))) as { error?: string };
      throw new Error(body.error ?? "Could not reload plugin settings.");
    }
    const body = (await res.json()) as {
      plugins: PluginView[];
      audit: AuditView[];
    };
    setSections((prev) =>
      prev.map((section) =>
        section.id === orgId
          ? { ...section, plugins: body.plugins, audit: body.audit }
          : section
      )
    );
  }

  async function toggle(orgId: string, pluginName: string, enabled: boolean) {
    const key = `${orgId}:${pluginName}`;
    setPending(key);
    setErrorByOrg((prev) => ({ ...prev, [orgId]: "" }));
    try {
      const res = await fetch(`/api/organizations/${orgId}/plugins`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ plugin: pluginName, enabled }),
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(body.error ?? "Could not update the plugin.");
      }
      await refreshOrg(orgId);
    } catch (error) {
      setErrorByOrg((prev) => ({
        ...prev,
        [orgId]: error instanceof Error ? error.message : "Could not update the plugin.",
      }));
    } finally {
      setPending(null);
    }
  }

  if (sections.length === 0) {
    return (
      <div className="rounded-md border border-border bg-card p-8 text-center">
        <p className="text-muted-foreground">
          No organizations visible. Create an organization first, then manage
          its plugins here.
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-8">
      {sections.map((org) => (
        <section
          key={org.id}
          aria-labelledby={`plugins-org-${org.id}`}
          className="rounded-lg border border-border bg-card p-6"
        >
          <h2
            id={`plugins-org-${org.id}`}
            className="text-lg font-semibold text-foreground"
          >
            {org.name}
          </h2>
          {errorByOrg[org.id] ? (
            <div
              role="alert"
              className="mt-4 rounded-md bg-destructive-muted p-3 text-sm text-destructive-fg"
            >
              {errorByOrg[org.id]}
            </div>
          ) : null}
          <ul className="mt-4 space-y-4">
            {org.plugins.map((plugin) => {
              const key = `${org.id}:${plugin.name}`;
              const busy = pending === key;
              return (
                <li
                  key={plugin.name}
                  className="rounded-md border border-border bg-muted p-4"
                >
                  <div className="flex flex-wrap items-start justify-between gap-4">
                    <div>
                      <h3 className="font-medium text-foreground">
                        {plugin.displayName}
                      </h3>
                      <p className="mt-1 text-sm text-muted-foreground">
                        {plugin.description}
                      </p>
                      <dl className="mt-3 space-y-1 text-xs text-muted-foreground">
                        <div className="flex gap-2">
                          <dt className="font-medium">Version</dt>
                          <dd>{plugin.version}</dd>
                        </div>
                        <div className="flex gap-2">
                          <dt className="font-medium">State</dt>
                          <dd>{plugin.enabled ? "Enabled" : "Disabled"}</dd>
                        </div>
                        <div className="flex gap-2">
                          <dt className="font-medium">Depends on</dt>
                          <dd>
                            {plugin.dependencies.length === 0
                              ? "None"
                              : plugin.dependencies
                                  .map((name) => dependencyLabel(name, org.plugins))
                                  .join(", ")}
                          </dd>
                        </div>
                        <div className="flex gap-2">
                          <dt className="font-medium">Readiness</dt>
                          <dd>{plugin.ready ? "Ready" : "Not ready"}</dd>
                        </div>
                      </dl>
                      {!plugin.ready && plugin.disabledDependencies.length > 0 ? (
                        <p className="mt-2 rounded-md bg-warning-muted p-2 text-xs text-warning-fg">
                          Waiting on{" "}
                          {plugin.disabledDependencies
                            .map((name) => dependencyLabel(name, org.plugins))
                            .join(", ")}
                          .
                        </p>
                      ) : null}
                      {!plugin.enabled ? (
                        <p className="mt-2 text-xs text-muted-foreground">
                          {offNote(plugin.name)}
                        </p>
                      ) : null}
                    </div>
                    {plugin.core ? (
                      <span className="rounded-md bg-card px-3 py-1.5 text-xs font-medium text-muted-foreground">
                        Core — always enabled
                      </span>
                    ) : (
                      <button
                        type="button"
                        role="switch"
                        aria-checked={plugin.enabled}
                        aria-label={`${plugin.displayName} for ${org.name}`}
                        disabled={busy}
                        onClick={() => toggle(org.id, plugin.name, !plugin.enabled)}
                        className="rounded-md bg-card px-3 py-1.5 text-xs font-medium text-foreground hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50"
                      >
                        {busy
                          ? "Saving…"
                          : plugin.enabled
                            ? "Disable"
                            : "Enable"}
                      </button>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
          {org.audit.length > 0 ? (
            <div className="mt-6">
              <h3 className="text-sm font-medium text-foreground">
                Recent plugin changes
              </h3>
              <ul className="mt-2 space-y-1 text-xs text-muted-foreground">
                {org.audit.map((entry) => (
                  <li key={entry.id}>
                    {dependencyLabel(entry.plugin_name, org.plugins)} was{" "}
                    {entry.action} —{" "}
                    {entry.previous_enabled === null
                      ? "no previous state"
                      : entry.previous_enabled
                        ? "was enabled"
                        : "was disabled"}
                    .
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
        </section>
      ))}
    </div>
  );
}
