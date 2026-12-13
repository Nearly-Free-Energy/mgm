import Link from "next/link";
import { notFound } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { StatusChip } from "@/components/ui/status-chip";
import { EmptyState } from "@/components/ui/empty-state";
import { currentUserCanAccessMicrogrid } from "@/lib/auth/access";
import { listTenantConnectedApps, type TenantConnectedApp } from "@/lib/auth/connected-apps";
import { computeAssignmentGaps } from "@/lib/metering/assignment-gaps";
import { isPluginEnabledForOrg } from "@/lib/plugins/state";
import { TENANT_APP_PLUGIN_NAME } from "@/lib/plugins/bundled";
import { appUrl } from "@/lib/config/app-url";
import { TenantMeterSection } from "./tenant-meter-section";
import { TenantAccessSection, type TenantAccessEntry } from "./tenant-access-section";
import { TenantBillingTable, type BillingLineItemRow } from "./tenant-billing-table";
import { keepTenantOnlyToTenantPages } from "@/lib/gui/host/server/tenant-pages";
import { PageTrail } from "@/lib/gui/host/client/view-boundary";
import type { Tenant } from "@/lib/types/domain";
import { loadTenantEditOptions } from "../tenant-edit-options";
import { TenantEditButton } from "./tenant-edit-button";
import { pickTenantEditFields } from "@/components/forms/tenant-edit-fields";

// Setup > Tenants > [tenantId] — Tenant detail page (D3 / #54).
//
// Renders: tenant basics, App access (who can sign in to this unit's tenant
// pages, with Give access and Remove), linked devices table, billing history
// (last 3 closed periods).
//
// Single stacked layout — no sub-tabs (confirmed design decision).
// HierarchyNav is out-of-scope (D4 / #55 owns placement).
// Edit tenant opens the same dialog as the Tenants list's row menu (#238 § 7).

// ── Types ─────────────────────────────────────────────────────────────────────

type DeviceRow = {
  id: string;
  name: string;
  device_type: string;
  edges: { id: string; name: string } | null;
};

type TenantDeviceRow = {
  role: string;
  devices: DeviceRow | null;
};

// Every column, since the Edit dialog edits the whole record (tenants has
// no column a staff reader may not see; MICROGRID_PUBLIC_COLUMNS is about
// microgrids only).
type TenantRow = Tenant & {
  tenant_devices: TenantDeviceRow[];
};

// ── Page ──────────────────────────────────────────────────────────────────────

export default async function TenantDetailPage({
  params,
}: {
  params: Promise<{ id: string; tenantId: string }>;
}) {
  await keepTenantOnlyToTenantPages();
  const { id: microgridId, tenantId } = await params;
  const supabase = await createClient();

  // Query 1 — tenant basics + linked devices (single round-trip).
  const { data: tenant, error: tenantError } = await supabase
    .from("tenants")
    .select(
      `*, tenant_devices(role, devices(id, name, device_type, edges(id, name)))`,
    )
    .eq("id", tenantId)
    .eq("microgrid_id", microgridId)
    .maybeSingle<TenantRow>();

  if (tenantError) {
    // #300: previously a query/embed error (RLS on the devices/edges embed, or a
    // relationship-resolution failure) was masked as a 404 by folding it into
    // notFound(). Surface it — log structured + throw — so the real PostgREST
    // error is visible (dev overlay / prod 500 + logs) instead of a misleading
    // "not found." A genuinely-missing tenant still 404s via the !tenant
    // branch below (maybeSingle returns null, not an error, for 0 rows).
    console.error(
      JSON.stringify({
        event: "tenant_detail.query_error",
        tenantId,
        microgridId,
        code: tenantError.code,
        message: tenantError.message,
        details: tenantError.details,
        hint: tenantError.hint,
        at: new Date().toISOString(),
      }),
    );
    throw new Error(
      `Failed to load tenant ${tenantId}: ${tenantError.message}`,
    );
  }

  if (!tenant) {
    notFound();
  }

  // Query 2 — App access: the people who can sign in to this unit's tenant
  // pages, one tenant role row each (RFC mgm#197). Read through
  // fn_tenant_access_list because user_roles RLS shows a manager only their
  // own rows. An error, including a caller the function refuses, is
  // passed on as null, so the section never says nobody has access when it
  // could not tell.
  const access = await supabase.rpc("fn_tenant_access_list", {
    _tenant_id: tenantId,
  });
  const accessEntries: TenantAccessEntry[] | null = access.error
    ? null
    : ((access.data ?? []) as { access_id: string; email: string; created_at: string }[]).map((row) => ({
        accessId: row.access_id,
        email: row.email,
        createdAt: row.created_at,
      }));

  // Query 2b — the connected apps of the unit's tenants (#273), by access
  // row, through fn_client_grants_of_tenant: only people whose rows are all
  // tenant rows, never the caller, the rule
  // POST /api/tenants/[id]/access/[accessId]/apps/end ends by. A refusal or
  // an error shows no apps; the access list itself is unaffected.
  const appsByAccess: Record<string, TenantConnectedApp[]> = {};
  try {
    const read = await listTenantConnectedApps(supabase, tenantId);
    if (read.outcome === "ok") {
      for (const app of read.apps) (appsByAccess[app.accessId] ??= []).push(app);
    }
  } catch (error) {
    console.error(
      JSON.stringify({
        event: "tenant_page.connected_apps_error",
        message: error instanceof Error ? error.message : String(error),
        at: new Date().toISOString(),
      })
    );
  }

  // Query 3 — last 3 closed billing periods' line items for this tenant.
  const { data: lineItems } = await supabase
    .from("billing_line_items")
    .select(
      `usage_kwh, total_amount,
       billing_periods!inner(id, start_date, end_date, status)`,
    )
    .eq("tenant_id", tenantId)
    .eq("billing_periods.status", "closed")
    .order("billing_periods(end_date)", { ascending: false })
    .limit(3)
    .returns<BillingLineItemRow[]>();
  // Query 4 — effective-dated primary assignment history (issue #4) with
  // device names, plus whether the current meter has any readings (for the
  // opening-register affordance).
  const { data: primaryLinks } = await supabase
    .from("tenant_devices")
    .select("device_id, effective_from, effective_to, devices(id, name)")
    .eq("tenant_id", tenantId)
    .eq("role", "primary_consumption_meter")
    .order("effective_from", { ascending: true })
    .returns<
      {
        device_id: string;
        effective_from: string;
        effective_to: string | null;
        devices: { id: string; name: string } | null;
      }[]
    >();
  const { sorted: assignmentLinks, gaps: assignmentGaps } =
    computeAssignmentGaps(
      (primaryLinks ?? []).map((link) => ({
        deviceId: link.device_id,
        deviceName: link.devices?.name ?? link.device_id,
        effectiveFrom: link.effective_from,
        effectiveTo: link.effective_to,
      }))
    );
  const currentLink = [...assignmentLinks]
    .reverse()
    .find((link) => link.effectiveTo === null)
    ?? null;
  // The opening-register prompt is for a meter nothing has started yet: no
  // recorded reading and no bill. A meter the gateway already bills needs no
  // register to be billed, because composeBilling bills a gateway meter's
  // measured usage when no starting register is known
  // (allowUsageOnlyReadings in src/lib/billing/compose.ts), and a bill with
  // an end register starts the next one (generate.ts's start_kwh rule). If
  // either stops being true, revisit this. Bills are counted by device,
  // whichever tenant they were for: generate.ts finds a bill's start_kwh
  // from the device's latest earlier end_kwh, not the tenant's, so a meter
  // moved from one tenant to the next starts from the last bill's end
  // register (#418 review). A count that cannot be read
  // counts as none, so the prompt shows, as it did before (#238).
  let currentMeterNeedsOpeningRegister = false;
  if (currentLink) {
    const [{ count: readingCount }, { count: billCount }] = await Promise.all([
      supabase
        .from("meter_readings")
        .select("id", { count: "exact", head: true })
        .eq("device_id", currentLink.deviceId),
      supabase
        .from("billing_line_items")
        .select("id", { count: "exact", head: true })
        .eq("device_id", currentLink.deviceId),
    ]);
    currentMeterNeedsOpeningRegister =
      (readingCount ?? 0) === 0 && (billCount ?? 0) === 0;
  }

  const devices = tenant.tenant_devices ?? [];
  const closedLineItems = (lineItems ?? []).filter(
    (li) => li.billing_periods?.status === "closed",
  );

  // Microgrid timezone for the opening-register dialog (issue #4): the
  // operator's wall-clock input is resolved in this zone, never the
  // browser's. Falls back to UTC when unreadable. The App access section
  // dates its rows in the same zone, and reads the tenant app's state for
  // the microgrid's organization.
  const { data: microgridRow } = await supabase
    .from("microgrids")
    .select("timezone, communities!inner(org_id)")
    .eq("id", microgridId)
    .maybeSingle<{ timezone: string; communities: { org_id: string } | null }>();
  const microgridTimezone = microgridRow?.timezone ?? "UTC";
  const orgId = microgridRow?.communities?.org_id ?? null;
  // null when unreadable: the section then still offers Give access, and the
  // route refuses it while the tenant app is off.
  const tenantAppOn = orgId
    ? await isPluginEnabledForOrg(supabase, orgId, TENANT_APP_PLUGIN_NAME).catch(() => null)
    : null;
  // Where a tenant signs in, for the manager to pass on when the notice was
  // not sent. appUrl throws while MGM_APP_URL is unset; the page still renders.
  const loginUrl = (() => {
    try {
      return appUrl("/login");
    } catch {
      return null;
    }
  })();

  // Resolve role + available unlinked consumption meters for P7 empty state (#139).
  const canManage = await currentUserCanAccessMicrogrid(supabase, microgridId);
  // The Edit dialog's meter options, read only for someone who may edit.
  // Null when a read failed: the page then offers no Edit.
  const editOptions = canManage
    ? await loadTenantEditOptions(supabase, microgridId, tenantId).catch(() => null)
    : null;

  // Count unlinked consumption meters on this microgrid (sequential queries kept
  // simple to avoid dynamic .not("id","in",...) edge cases with empty arrays).
  const [edgesResult, assignedResult] = await Promise.all([
    supabase.from("edges").select("id").eq("microgrid_id", microgridId),
    supabase
      .from("tenant_devices")
      .select("device_id")
      .eq("role", "primary_consumption_meter")
      // Open links only: closed replacement history must not reserve the
      // device (issue #4).
      .is("effective_to", null),
  ]);
  const microgridEdgeIds = (edgesResult.data ?? []).map((e) => e.id);
  const assignedDeviceIds = (assignedResult.data ?? []).map((r) => r.device_id);

  let hasMetersAvailable = false;
  if (microgridEdgeIds.length > 0) {
    let metersQuery = supabase
      .from("devices")
      .select("id", { count: "exact", head: true })
      .in("edge_id", microgridEdgeIds)
      .eq("device_type", "consumption_meter");

    if (assignedDeviceIds.length > 0) {
      metersQuery = metersQuery.not("id", "in", `(${assignedDeviceIds.join(",")})`);
    }

    const { count } = await metersQuery;
    hasMetersAvailable = (count ?? 0) > 0;
  }

  // ── Render ──────────────────────────────────────────────────────────────────

  return (
    <div className="space-y-6">
      {/* The shell's context path ends at Tenants; this names the tenant after it (#238). */}
      <PageTrail
        crumbs={[{ label: tenant.display_name ?? "Unnamed tenant", href: `/microgrids/${microgridId}/setup/tenants/${tenant.id}` }]}
      />
      {/* Back nav */}
      <div>
        <Link
          href={`/microgrids/${microgridId}/setup/tenants`}
          className="text-xs text-muted-foreground hover:text-foreground"
        >
          ← Back to tenants
        </Link>
        <div className="mt-2 flex flex-wrap items-center justify-between gap-3">
          <h3 className="text-lg font-semibold text-foreground">
            {tenant.display_name ?? "Unnamed tenant"}
          </h3>
          {editOptions && (
            <TenantEditButton
              // Only the dialog's columns cross to the browser, whatever the tenants table gains (#418 review).
              tenant={pickTenantEditFields(tenant)}
              availableDevices={editOptions.availableDevices}
              currentDeviceId={editOptions.currentDeviceId}
              edgesSetupHref={`/microgrids/${microgridId}/setup/edges`}
            />
          )}
        </div>
      </div>

      {/* ── Section 1: Tenant basics ─────────────────────────────────────── */}
      <section aria-labelledby="basics-heading">
        <h4
          id="basics-heading"
          className="mb-3 text-caption font-semibold uppercase tracking-wide text-muted-foreground"
        >
          Tenant basics
        </h4>
        <div className="overflow-hidden rounded-lg border border-border bg-card">
          <dl className="divide-y divide-border">
            <BasicRow label="Display name" value={tenant.display_name} />
            <BasicRow label="Phone" value={tenant.primary_phone} />
            <BasicRow label="Email" value={tenant.primary_email} />
            <BasicRow label="Address line 1" value={tenant.address_line1} />
            <BasicRow label="Address line 2" value={tenant.address_line2} />
            <BasicRow label="Unit label" value={tenant.unit_label} />
          </dl>
        </div>
      </section>

      {/* ── Section 2: App access ───────────────────────────────────────────── */}
      <TenantAccessSection
        tenantId={tenantId}
        entries={accessEntries}
        appsByAccess={appsByAccess}
        suggestedEmail={tenant.primary_email}
        canManage={canManage}
        tenantAppOn={tenantAppOn}
        timeZone={microgridTimezone}
        loginUrl={loginUrl}
      />

      {/* ── Section 3: Linked devices ───────────────────────────────────────── */}
      <section aria-labelledby="devices-heading">
        <h4
          id="devices-heading"
          className="mb-3 text-caption font-semibold uppercase tracking-wide text-muted-foreground"
        >
          Linked devices
        </h4>
        {devices.length === 0 ? (
          <EmptyState
            tone="warn"
            eyebrow="Linked devices"
            title="Link this tenant to its meter"
            body={
              <>
                Pick a device from this microgrid&apos;s edges and mark it the
                primary consumption meter. Only tenants with a primary meter
                get billed.
              </>
            }
            secondary={
              canManage ? (
                <Link
                  href={`/microgrids/${microgridId}/setup/tenants`}
                  className="text-sm font-medium text-foreground underline hover:opacity-80"
                >
                  Go to Tenants listing →
                </Link>
              ) : undefined
            }
            footnote={
              !canManage
                ? `Ask a super admin to link a meter to ${tenant.display_name ?? "this tenant"}.`
                : hasMetersAvailable
                  ? "Go to Setup › Tenants and pick this tenant's primary meter from the row dropdown. A dedicated Link Device dialog is coming soon."
                  : "No unlinked consumption meters on this microgrid yet — run device discovery on an edge first."
            }
          />
        ) : (
          <div className="relative overflow-x-auto rounded-lg border border-border bg-card">
            <table className="w-full text-left text-sm">
              <thead className="bg-muted">
                <tr>
                  <th className="px-4 py-2 text-caption font-semibold uppercase tracking-wide text-muted-foreground">
                    Device
                  </th>
                  <th className="px-4 py-2 text-caption font-semibold uppercase tracking-wide text-muted-foreground">
                    Type
                  </th>
                  <th className="px-4 py-2 text-caption font-semibold uppercase tracking-wide text-muted-foreground">
                    Role
                  </th>
                  <th className="px-4 py-2 text-caption font-semibold uppercase tracking-wide text-muted-foreground">
                    Edge
                  </th>
                </tr>
              </thead>
              <tbody>
                {devices.map((hd, idx) => {
                  const device = hd.devices;
                  const isPrimary = hd.role === "primary_consumption_meter";
                  return (
                    <tr
                      key={device?.id ?? idx}
                      className={`border-t border-border${isPrimary ? " bg-warning-muted/30" : ""}`}
                    >
                      <td className="px-4 py-3 font-medium text-foreground">
                        {device?.name ?? "—"}
                      </td>
                      <td className="px-4 py-3">
                        {device?.device_type ? (
                          <StatusChip
                            kind="deviceType"
                            status={device.device_type}
                          />
                        ) : (
                          <span className="text-muted-foreground">—</span>
                        )}
                      </td>
                      <td className="px-4 py-3">
                        <StatusChip
                          kind="tenantDeviceRole"
                          status={hd.role}
                        />
                      </td>
                      <td className="px-4 py-3 text-sm">
                        {device?.edges ? (
                          <Link
                            href={`/microgrids/${microgridId}/setup/edges/${device.edges.id}/`}
                            className="text-foreground underline underline-offset-2 hover:text-muted-foreground"
                          >
                            {device.edges.name}
                          </Link>
                        ) : (
                          <span className="text-muted-foreground">—</span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* ── Section 4: Meter assignment history ─────────────────────────────── */}
      <TenantMeterSection
        entries={assignmentLinks.map((link, index, all) => ({
          deviceId: link.deviceId,
          deviceName: link.deviceName,
          role: "primary_consumption_meter",
          effectiveFrom: link.effectiveFrom,
          effectiveTo: link.effectiveTo,
          current:
            link.effectiveTo === null && index === all.length - 1,
        }))}
        gaps={assignmentGaps}
        needsOpeningRegister={currentMeterNeedsOpeningRegister}
        canManage={canManage}
        timezone={microgridTimezone}
      />

      {/* ── Section 5: Billing history ──────────────────────────────────────── */}
      <section aria-labelledby="billing-heading">
        <h4
          id="billing-heading"
          className="mb-3 text-caption font-semibold uppercase tracking-wide text-muted-foreground"
        >
          Billing history (last 3 closed periods)
        </h4>
        {closedLineItems.length === 0 ? (
          <p className="rounded-md border border-border bg-card p-6 text-sm text-muted-foreground">
            No billing history
          </p>
        ) : (
          <TenantBillingTable items={closedLineItems} />
        )}
      </section>
    </div>
  );
}

// ── Helpers ───────────────────────────────────────────────────────────────────

function BasicRow({
  label,
  value,
}: {
  label: string;
  value: string | null | undefined;
}) {
  return (
    <div className="flex items-baseline gap-4 px-4 py-3">
      <dt className="w-36 shrink-0 text-caption font-semibold uppercase tracking-wide text-muted-foreground">
        {label}
      </dt>
      <dd className="text-sm text-foreground">{value ?? "—"}</dd>
    </div>
  );
}
