import { describe, expect, it } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { buildBillingDevices, loadTenantEditOptions } from "../tenant-edit-options";
import { pickTenantEditFields } from "@/components/forms/tenant-edit-fields";

describe("buildBillingDevices", () => {
  it("offers every consumption meter with its edge, marking each one another tenant holds", () => {
    const out = buildBillingDevices({
      devices: [
        { id: "d1", name: "Meter 1", device_type: "consumption_meter", edge_id: "e1" },
        { id: "d2", name: "Meter 2", device_type: "consumption_meter", edge_id: "e1" },
        { id: "d3", name: "Inverter", device_type: "inverter", edge_id: "e1" },
        { id: "d4", name: "Meter 4", device_type: "consumption_meter", edge_id: "e9" },
      ],
      edges: [{ id: "e1", name: "Metering Pi" }],
      tenants: [{ id: "t1", display_name: "Akello" }],
      primaryAssignments: [
        { tenant_id: "t1", device_id: "d1" },
        { tenant_id: "t-unread", device_id: "d2" },
      ],
    });
    expect(out).toEqual([
      { id: "d1", name: "Meter 1", device_type: "consumption_meter", edge_id: "e1", edge_name: "Metering Pi", linkedToTenantName: "Akello" },
      { id: "d2", name: "Meter 2", device_type: "consumption_meter", edge_id: "e1", edge_name: "Metering Pi", linkedToTenantName: "t-unread" },
      { id: "d4", name: "Meter 4", device_type: "consumption_meter", edge_id: "e9", edge_name: "", linkedToTenantName: null },
    ]);
  });
});

describe("loadTenantEditOptions", () => {
  it("reads only the open links of this microgrid's meters (#418 review)", async () => {
    const calls: { table: string; filters: [string, ...unknown[]][] }[] = [];
    const rows: Record<string, unknown[]> = {
      edges: [{ id: "e1", name: "Metering Pi" }],
      devices: [{ id: "d1", name: "Meter 1", device_type: "consumption_meter", edge_id: "e1" }],
      tenant_devices: [{ tenant_id: "t1", device_id: "d1" }],
      tenants: [{ id: "t1", display_name: "Akello" }],
    };
    const supabase = {
      from(table: string) {
        const call = { table, filters: [] as [string, ...unknown[]][] };
        calls.push(call);
        const query = {
          select: () => query,
          eq: (...a: unknown[]) => (call.filters.push(["eq", ...a]), query),
          is: (...a: unknown[]) => (call.filters.push(["is", ...a]), query),
          in: (...a: unknown[]) => (call.filters.push(["in", ...a]), query),
          order: () => query,
          then: (resolve: (r: unknown) => void) => resolve({ data: rows[table], error: null }),
        };
        return query;
      },
    } as unknown as SupabaseClient;
    const out = await loadTenantEditOptions(supabase, "mg1", "t1");
    expect(out?.currentDeviceId).toBe("d1");
    const links = calls.find((c) => c.table === "tenant_devices")!;
    expect(links.filters).toContainEqual(["in", "device_id", ["d1"]]);
    expect(links.filters).toContainEqual(["is", "effective_to", null]);
  });
});

describe("pickTenantEditFields", () => {
  it("keeps only the dialog's columns, so a new tenants column is not sent to the browser", () => {
    const row = {
      id: "t1", display_name: "Akello", primary_email: null, primary_phone: "+256", address_line1: null,
      address_line2: null, unit_label: "3", address_city: null, address_region: null, address_country: null,
      address_postal_code: null, geography_notes: null, account_number: null, tax_id: null, meter_serial: null,
      meter_type: "Smart Submeter", customer_type: "residential",
      microgrid_id: "mg1", created_at: "2026-01-01", some_new_column: "secret",
    };
    const picked = pickTenantEditFields(row);
    expect(picked).not.toHaveProperty("some_new_column");
    expect(picked).not.toHaveProperty("microgrid_id");
    expect(picked).toMatchObject({ id: "t1", unit_label: "3", customer_type: "residential" });
  });
});
