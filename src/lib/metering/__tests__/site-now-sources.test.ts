import { describe, expect, it } from "vitest";
import { pickSiteNowSources, pickSiteSources } from "../capability";
import type { ManagedDevice } from "../repository";
import { SITE_NOW_METERS_MAX } from "../types";

const device = (id: string, name: string, deviceType: string, edgeOpenemsId = "edge-a", componentId = id): ManagedDevice => ({
  id,
  name,
  deviceType,
  edgeId: `mgm-${edgeOpenemsId}`,
  edgeOpenemsId,
  componentId,
});

const DEVICES = [
  device("batteryInverter0", "b Battery inverter", "battery"),
  device("ess0", "a Battery", "battery"),
  device("meter0", "Grid", "grid_meter"),
  device("meter1", "House 1", "consumption_meter"),
  device("unreadable", "0 Grid without ids", "grid_meter", "", ""),
];

describe("pickSiteNowSources", () => {
  it("reads the battery and grid meter the daily operations view reads", () => {
    const now = pickSiteNowSources(DEVICES, []);
    const day = pickSiteSources(DEVICES);
    expect(now.battery).toEqual(day.battery);
    expect(now.gridMeter).toEqual(day.gridMeter);
    expect(now.battery?.componentId).toBe("ess0");
    expect(now.gridMeter?.componentId).toBe("meter0");
  });

  it("covers every gateway with a source id", () => {
    const now = pickSiteNowSources([], [
      { id: "mgm-a", openemsEdgeId: "edge-a" },
      { id: "mgm-b", openemsEdgeId: "" },
      { id: "mgm-c", openemsEdgeId: "edge-c" },
    ]);
    expect(now).toEqual({
      gateways: [
        { edgeId: "mgm-a", edgeOpenemsId: "edge-a" },
        { edgeId: "mgm-c", edgeOpenemsId: "edge-c" },
      ],
      battery: null,
      gridMeter: null,
      meters: [],
    });
  });

  it("reads the house meters the daily operations view reads that day: linked, readable consumption meters, by id (#474)", () => {
    const devices = [
      ...DEVICES,
      device("meter3", "A house", "consumption_meter"),
      device("meter2", "B house", "consumption_meter"),
      device("meter9", "Unlinked house", "consumption_meter"),
      device("meter4", "No ids", "consumption_meter", "", ""),
    ];
    const linked = ["meter1", "meter3", "meter2", "meter4", "meter0"];
    const now = pickSiteNowSources(devices, [], linked);
    const day = pickSiteSources(devices, linked);
    expect(now.meters.map((m) => m.id)).toEqual(["meter1", "meter2", "meter3"]);
    expect([...now.meters].sort((a, b) => a.id.localeCompare(b.id))).toEqual([...day.houseMeters].sort((a, b) => a.id.localeCompare(b.id)));
    // No tenant links given: no meter is read.
    expect(pickSiteNowSources(devices, []).meters).toEqual([]);
  });

  it("reads at most SITE_NOW_METERS_MAX meters, the first by id", () => {
    const many = Array.from({ length: SITE_NOW_METERS_MAX + 5 }, (_, i) =>
      device(`m${String(SITE_NOW_METERS_MAX + 5 - i).padStart(4, "0")}`, `House ${i}`, "consumption_meter")
    );
    const now = pickSiteNowSources(many, [], many.map((d) => d.id));
    expect(now.meters).toHaveLength(SITE_NOW_METERS_MAX);
    expect(now.meters[0].id).toBe("m0001");
    expect(now.meters.at(-1)!.id).toBe(`m${String(SITE_NOW_METERS_MAX).padStart(4, "0")}`);
  });
});
