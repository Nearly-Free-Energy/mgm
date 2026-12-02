"use client";

import * as React from "react";
import { TenantEditDialog } from "@/components/forms/TenantEditDialog";
import type { DeviceOption } from "@/components/ui/device-select";
import type { Tenant } from "@/lib/types/domain";

/**
 * The tenant page's Edit (#238 § 7): the same dialog the Tenants list's row
 * menu opens, which saves through PATCH /api/tenants/[id] and refreshes the
 * page.
 */
export function TenantEditButton({
  tenant,
  availableDevices,
  currentDeviceId,
  edgesSetupHref,
}: {
  tenant: Tenant;
  availableDevices: DeviceOption[];
  currentDeviceId: string | null;
  edgesSetupHref: string;
}) {
  const [open, setOpen] = React.useState(false);
  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="inline-flex items-center rounded-md border border-border bg-card px-3 py-1.5 text-dense font-medium text-foreground hover:bg-muted"
      >
        Edit tenant
      </button>
      {open && (
        <TenantEditDialog
          open={open}
          onOpenChange={setOpen}
          tenant={tenant}
          availableDevices={availableDevices}
          currentDeviceId={currentDeviceId}
          edgesSetupHref={edgesSetupHref}
        />
      )}
    </>
  );
}
