import "server-only";

/**
 * The `tenant.home` view's model, built from what `getHome` returns: the
 * unit, the name of its site (its microgrid, in the tenant's words) and the
 * meters assigned to the unit today in the microgrid's zone, and the month's
 * use so far from `getUsageMonth`. Staff words stay off this page (#238): the
 * microgrid's field reads "Site", a meter is not labelled with its role
 * (the repository lists only primary consumption meters, so the role says
 * nothing), and the date itself is not a field. A record of fields, so every GUI draws it with its kit
 * before any bespoke renderer exists (RFC mgm#197 § 4).
 *
 * It shows only what `fn_tenant_home` and the tenant's own meter rows give
 * the tenant, the summed kWh the usage views show, and whether a meter is
 * also another unit's primary today (never which unit), and no organization
 * or microgrid id: the view never links to a staff page.
 *
 * The view is marked for an assistant (src/lib/gui/assistant-reads.ts, read
 * only by an agent client signed in as this tenant, ADR-007 decision 10), so
 * its keys are fixed and pinned there: the meters are one list under one key,
 * `meters` (decided on #302), and an agent client's meters are labelled by
 * component id and type, never by the device's name (meterLabel below; the
 * repository reads no name for it). A new field, or a meter label read from
 * another column, changes what reaches an assistant: revisit that entry.
 */
import type { Value } from "@/lib/gui/contract";
import type { Fmt, LoadedModel } from "@/lib/gui/surface";
import { statusEntry } from "@/lib/gui/status-maps";
import type { TenantHome, TenantMeter } from "../types";

/**
 * Every key the view emits: `month` is the month's use so far, `monthNote`
 * what it leaves out, and `meters` the unit's meters today as one list, or
 * "no meter today". `microgrid` is labelled "Site".
 */
export const TENANT_HOME_KEYS = ["unit", "microgrid", "month", "monthNote", "meters"] as const;

/** Between two meters in the `meters` list. */
export const METER_SEPARATOR = "; ";

/**
 * The label on use from a meter that is also the primary of another unit,
 * on any microgrid (D12, decided on mgm#217, 19 November; mgm#228): the
 * figure is the meter's whole use, shown to each unit and never as the
 * unit's own. The month's days, the month's and the day's totals
 * (./usage-model.ts), and the home's meter carry it.
 */
export const SHARED_USE_NOTE = "Shared with another unit, not only yours";

/** The month's use so far as the home shows it (monthSoFar in ./usage-model.ts). */
export type TenantHomeMonth = { value: Value; note: string | null };

/**
 * What the view calls the unit: its unit label, else the tenant's display
 * name, which is the tenant's own name and the same for every unit they
 * rent. The GUI host names units the same way (unitName in
 * @/lib/gui/host/server/units); change both together. The shell's label adds
 * the microgrid when two of the person's units share a name, which this view,
 * seeing one unit, cannot know; the Site field below tells them apart.
 * The usage views (./usage-model.ts) use it too, to begin their subtitle
 * and as their entity's label.
 */
export function unitTitle(tenant: TenantHome["tenant"]): string {
  return tenant.unitLabel?.trim() || tenant.displayName.trim() || "Your unit";
}

/**
 * What a meter is called: its name, as staff wrote it, for a person's own
 * session; for an agent client, which reads no name, its component id and
 * type, such as "meter1 (Consumption meter)". A meter with neither is called
 * by its type.
 */
export function meterLabel(meter: TenantMeter): string {
  const type = statusEntry("deviceType", meter.deviceType)?.label ?? meter.deviceType;
  if (meter.name !== undefined) return meter.name.trim() || type;
  const component = meter.componentId?.trim();
  return component ? `${component} (${type})` : type;
}

/**
 * `month` is null when the month's use could not be read at all (its links
 * read failed): the home still loads, and says so.
 */
export function buildTenantHomeModel(home: TenantHome, fmt: Fmt, month: TenantHomeMonth | null): LoadedModel<"record"> {
  const monthFields = [
    { key: "month", label: "This month so far", value: month ? month.value : fmt.text("No data") },
    ...(month?.note ? [{ key: "monthNote", label: "Note", value: fmt.text(month.note) }] : []),
  ];
  // Each meter with the shared-use note where it applies. No role: the
  // home lists only the unit's primary consumption meters (USAGE_METER_ROLE,
  // filtered in ../infrastructure/supabase-repository.ts), so "Primary
  // meter" would be a staff word that tells the tenant nothing; if the home
  // ever lists another role, revisit.
  const meters = home.meters.map((meter) => [meterLabel(meter), meter.shared ? SHARED_USE_NOTE : ""].filter(Boolean).join(" · "));
  return {
    title: unitTitle(home.tenant),
    entity: { kind: "tenant", id: home.tenant.id, label: unitTitle(home.tenant) },
    actions: [],
    body: {
      sections: [
        {
          fields: [
            { key: "unit", label: "Unit", value: home.tenant.unitLabel ? fmt.text(home.tenant.unitLabel) : fmt.empty() },
            { key: "microgrid", label: "Site", value: fmt.text(home.microgrid.name) },
            ...monthFields,
          ],
        },
        {
          title: "Meters",
          fields: [
            {
              key: "meters",
              label: "Meters",
              value: fmt.text(meters.length > 0 ? meters.join(METER_SEPARATOR) : "No meter is assigned to this unit today"),
            },
          ],
        },
      ],
    },
  };
}
