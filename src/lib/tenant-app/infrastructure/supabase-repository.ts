/**
 * Supabase implementation of `TenantAppRepository`.
 *
 * Composition-root module: the only place in the tenant app that touches the
 * Supabase client. The composer hands it the tenant's own client, so every
 * read here is the tenant's row-level access and nothing more: no service
 * role, no stored credential.
 *
 * How a meter is labelled depends on who reads (`meterLabels`, chosen by the
 * composer from the request's caller): a person's own session reads the
 * device's name, which staff write and which may name the person; an agent
 * client, the person's own assistant, reads the device's component id
 * instead and never its name, so no device name reaches an assistant (ADR-007
 * decision 6, decided on #302). Its token runs as `mgm_agent`, which is
 * granted `devices.openems_component_id` and not `devices.name`
 * (20261130110000), so a read of the name under it fails rather than
 * answering.
 */
import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import type { DeviceType } from "@/lib/types/domain";
import {
  USAGE_DEVICE_TYPE,
  USAGE_METER_ROLE,
  type TenantAppRepository,
  type TenantMeter,
  type TenantMeterRole,
} from "../types";

/** A calendar day, as the reads below put it into a PostgREST filter. */
const DATE_KEY_RE = /^\d{4}-\d{2}-\d{2}$/;

type Embedded<T> = T | T[] | null;

type MeterLinkRow = {
  device_id: string;
  role: TenantMeterRole;
  effective_from: string;
  effective_to: string | null;
  devices: Embedded<{ id: string; name?: string; openems_component_id?: string | null; device_type: DeviceType }>;
};

/**
 * What labels a meter: its name (`devices.name`) for a person's own session,
 * its component id (`devices.openems_component_id`) for an agent client.
 */
export type TenantMeterLabels = "name" | "component";

/**
 * Whether the billed month is read (#239): `read` for a person's own
 * session, `withheld` for an agent client, whose token cannot run
 * fn_tenant_billed_month anyway (20261205110000) and to which ADR-007
 * decision 7 lets no billing figure reach.
 */
export type TenantBills = "read" | "withheld";

/** A month's first day, the only date fn_tenant_billed_month takes. */
const MONTH_START_RE = /^\d{4}-\d{2}-01$/;

/** The columns of the linked device each read selects, by how meters are labelled. */
const DEVICE_COLUMNS: Record<TenantMeterLabels, string> = {
  name: "devices!inner(id, name, device_type)",
  component: "devices!inner(id, openems_component_id, device_type)",
};

function one<T>(value: Embedded<T>): T | null {
  return Array.isArray(value) ? (value[0] ?? null) : value;
}

/**
 * The links as meters; a link whose device row is not visible, or whose
 * device is not a consumption meter, is left out. The reads already filter
 * on the device type; this keeps the rule if that embed filter ever stops
 * applying.
 */
function toMeters(rows: MeterLinkRow[], labels: TenantMeterLabels): TenantMeter[] {
  return rows.flatMap((row) => {
    const device = one(row.devices);
    if (!device || device.device_type !== USAGE_DEVICE_TYPE) return [];
    return [
      {
        deviceId: row.device_id,
        // Only the column the read selected; a name is never carried for
        // an agent client, even if a row came back with one.
        ...(labels === "name"
          ? { name: device.name ?? "" }
          : { componentId: device.openems_component_id ?? null }),
        deviceType: device.device_type,
        role: row.role,
        effectiveFrom: row.effective_from,
        effectiveTo: row.effective_to,
      },
    ];
  });
}

export function createSupabaseTenantAppRepository(
  supabase: SupabaseClient,
  options: { meterLabels?: TenantMeterLabels; bills?: TenantBills } = {}
): TenantAppRepository {
  const labels = options.meterLabels ?? "name";
  const bills = options.bills ?? "read";
  const columns = `device_id, role, effective_from, effective_to, ${DEVICE_COLUMNS[labels]}`;
  return {
    async listMetersInForce(tenantId: string, date: string): Promise<TenantMeter[]> {
      if (!DATE_KEY_RE.test(date)) throw new Error(`Invalid date key: ${date}`);
      // Links in force on `date`: half-open periods, as 00058 defines them
      // and billing reads them. Only the device columns the home shows are
      // read, never `config`: the name for a person's own session, and for
      // an agent client `openems_component_id` instead, which labels the
      // meter in the assistant's answer with its type (DEVICE_COLUMNS
      // above). If the home stops labelling meters that way, stop reading
      // the component id here.
      //
      // The inner join keeps a link only while its device row is visible.
      // "Tenants can read their own devices" (20261118100100) shows a tenant
      // the device of every link of theirs, so it drops none of them; if that
      // policy stops covering links in force, meters drop out of the home
      // silently, so revisit this read with it.
      //
      // The home lists the meters whose use it shows: the unit's primary
      // consumption meters, as listMeterAssignments reads them
      // (USAGE_METER_ROLE). The device-type filter on the embed drops the
      // link row too (an inner join), so a grid meter, battery, PV meter or
      // inverter linked to the unit is never listed, and neither is a
      // secondary link, which may be to another unit's primary meter.
      const { data, error } = await supabase
        .from("tenant_devices")
        .select(columns)
        .eq("tenant_id", tenantId)
        .eq("role", USAGE_METER_ROLE)
        .eq("devices.device_type", USAGE_DEVICE_TYPE)
        .lte("effective_from", date)
        .or(`effective_to.is.null,effective_to.gt.${date}`);
      if (error) throw new Error(`Could not read the tenant's meters: ${error.message}`);
      return toMeters((data ?? []) as unknown as MeterLinkRow[], labels);
    },

    async listMeterAssignments(tenantId: string, fromDate: string, toDate: string): Promise<TenantMeter[]> {
      if (!DATE_KEY_RE.test(fromDate)) throw new Error(`Invalid date key: ${fromDate}`);
      if (!DATE_KEY_RE.test(toDate)) throw new Error(`Invalid date key: ${toDate}`);
      // Links that cover any day of [fromDate, toDate): half-open on both
      // sides, as 00058 defines a link's period and billing reads it. A link
      // that ends on `fromDate` covers none of the range; one that starts on
      // `toDate` neither. The tenant app clips each link to its own days.
      // Same columns (by `meterLabels`) and the same inner join as
      // listMetersInForce, so the same note applies: a link drops out if its
      // device row stops being visible to the tenant. The edge is not read
      // here, and the component id only as an agent client's label; the
      // usage source reads both itself. Only the unit's primary consumption meter
      // is its use (USAGE_METER_ROLE): the filter on the joined device
      // drops a link to any other kind of device with the inner join.
      const { data, error } = await supabase
        .from("tenant_devices")
        .select(columns)
        .eq("tenant_id", tenantId)
        .eq("role", USAGE_METER_ROLE)
        .eq("devices.device_type", USAGE_DEVICE_TYPE)
        .lt("effective_from", toDate)
        .or(`effective_to.is.null,effective_to.gt.${fromDate}`)
        .order("effective_from");
      if (error) throw new Error(`Could not read the tenant's meters: ${error.message}`);
      return toMeters((data ?? []) as unknown as MeterLinkRow[], labels);
    },

    async billedMonth(tenantId: string, monthStart: string): Promise<{ kwh: number; timezone: string } | null> {
      if (bills === "withheld") return null;
      if (!MONTH_START_RE.test(monthStart)) throw new Error(`Invalid month start: ${monthStart}`);
      // The function checks that the caller holds a tenant row for the unit
      // and that the tenant app is on, answers nothing while billing is off,
      // and returns only a closed, gateway-read bill for exactly this
      // calendar month: its usage_kwh and the period's zone, nothing else.
      const { data, error } = await supabase.rpc("fn_tenant_billed_month", {
        _tenant_id: tenantId,
        _month: monthStart,
      });
      if (error) throw new Error(`Could not read the tenant's billed month: ${error.code ?? "unknown"}`);
      const rows = (data ?? []) as { usage_kwh: unknown; timezone: unknown }[];
      // One bill per unit and period (idx_billing_line_items_period_household),
      // and periods of a microgrid do not overlap, so more than one row is
      // not a figure this view can trust: show the summed days instead.
      if (rows.length !== 1) return null;
      const [{ usage_kwh: usage, timezone }] = rows;
      const kwh = typeof usage === "number" ? usage : typeof usage === "string" ? Number(usage) : NaN;
      if (!Number.isFinite(kwh) || kwh < 0 || typeof timezone !== "string") return null;
      return { kwh, timezone };
    },
  };
}
