import { describe, expect, it } from "vitest";
import { buildBillingDevices } from "../tenant-edit-options";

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
