import type { DeviceReading } from "@/lib/adapters/types";
import { energySeriesAxis } from "./energy-series";
import { MeteringError, type MeteringErrorReason } from "./errors";
import type {
  DeviceEnergySeries,
  DeviceEnergySeriesRequest,
  MeteringProvider,
  MeteringReadRequest,
  SiteNow,
  SiteNowRequest,
  SiteSamples,
  SiteSamplesRequest,
} from "./types";

/**
 * Edge ids reserved for synthetic data. The fixture provider generates site
 * samples and meter energy series only for devices on such edges, so it can
 * never stand in for a real meter.
 */
export const SYNTHETIC_EDGE_ID_PREFIX = "SYNTHETIC-EDGE-";

export const isSyntheticEdgeId = (edgeId: string): boolean =>
  edgeId.startsWith(SYNTHETIC_EDGE_ID_PREFIX);

export type FixtureProviderOptions = {
  /** Generates site samples; without it, getSiteSamples answers 503. */
  siteSamples?: (request: SiteSamplesRequest) => SiteSamples;
  /** Generates meter energy series; without it, getDeviceEnergySeries answers 503. */
  energySeries?: (request: DeviceEnergySeriesRequest) => DeviceEnergySeries;
  /**
   * Gives a site's present values; without it, readSiteNow answers 503
   * with the reason `no_present_values` (MeteringErrorReason), which
   * Monitoring's site reader skips as a source with no present read. It
   * may throw a MeteringError to stand for a source that cannot be read.
   */
  siteNow?: (request: SiteNowRequest) => SiteNow;
  /**
   * Generates billing readings; with it, getReadings answers from it for
   * devices on synthetic edges instead of from the fixed `readings` list.
   * It may throw a MeteringError for a device it has no reading for.
   */
  readings?: (request: MeteringReadRequest) => DeviceReading[];
};

export type FixtureReading = {
  deviceId: string;
  startDate: string;
  endDate: string;
  timezone: string;
  usageKwh: number | null;
};

/**
 * Deterministic provider for demonstrations and tests. There is no implicit
 * zero: an omitted fixture is a data error, so a missing reading cannot turn
 * into a bill with zero consumption. Everything it gives is synthetic.
 */
export class FixtureMeteringProvider implements MeteringProvider {
  readonly synthetic = true as const;

  constructor(
    private readonly readings: readonly FixtureReading[],
    private readonly options: FixtureProviderOptions = {}
  ) {}

  async getSiteSamples(request: SiteSamplesRequest): Promise<SiteSamples> {
    const { battery, gridMeter, load, pv, houseMeters } = request.sources;
    for (const device of [battery, gridMeter, load, pv, ...houseMeters]) {
      if (device && !isSyntheticEdgeId(device.edgeOpenemsId)) {
        throw new MeteringError(
          `Synthetic site data is generated only for edges whose id starts with ${SYNTHETIC_EDGE_ID_PREFIX}`,
          "METERING_INVALID_DATA",
          400,
          { deviceId: device.id, microgridId: request.microgridId }
        );
      }
    }
    if (!this.options.siteSamples) {
      throw new MeteringError(
        "This fixture provider has no site sample generator",
        "METERING_CONFIGURATION",
        503
      );
    }
    return this.options.siteSamples(request);
  }

  async getDeviceEnergySeries(request: DeviceEnergySeriesRequest): Promise<DeviceEnergySeries> {
    // The same 400 as the OpenEMS provider for a range it would refuse.
    energySeriesAxis(request);
    for (const device of request.devices) {
      if (!isSyntheticEdgeId(device.edgeOpenemsId)) {
        throw new MeteringError(
          `Synthetic meter energy is generated only for edges whose id starts with ${SYNTHETIC_EDGE_ID_PREFIX}`,
          "METERING_INVALID_DATA",
          400,
          { deviceId: device.id, microgridId: request.microgridId }
        );
      }
    }
    if (!this.options.energySeries) {
      throw new MeteringError(
        "This fixture provider has no energy series generator",
        "METERING_CONFIGURATION",
        503
      );
    }
    return this.options.energySeries(request);
  }

  async readSiteNow(request: SiteNowRequest): Promise<SiteNow> {
    const { gateways, battery, gridMeter, meters } = request.sources;
    const edgeIds = [
      ...gateways.map((gateway) => gateway.edgeOpenemsId),
      ...[battery, gridMeter, ...meters].flatMap((device) => (device ? [device.edgeOpenemsId] : [])),
    ];
    for (const edgeId of edgeIds) {
      if (!isSyntheticEdgeId(edgeId)) {
        throw new MeteringError(
          `Synthetic present values are given only for edges whose id starts with ${SYNTHETIC_EDGE_ID_PREFIX}`,
          "METERING_INVALID_DATA",
          400,
          { microgridId: request.microgridId }
        );
      }
    }
    if (!this.options.siteNow) {
      throw new MeteringError(
        "This fixture provider has no present values",
        "METERING_CONFIGURATION",
        503,
        { reason: "no_present_values" satisfies MeteringErrorReason }
      );
    }
    return this.options.siteNow(request);
  }

  async getReadings(request: MeteringReadRequest): Promise<DeviceReading[]> {
    if (this.options.readings) {
      for (const device of request.devices) {
        if (!isSyntheticEdgeId(device.edgeOpenemsId)) {
          throw new MeteringError(
            `Synthetic billing readings are generated only for edges whose id starts with ${SYNTHETIC_EDGE_ID_PREFIX}`,
            "METERING_INVALID_DATA",
            400,
            { deviceId: device.id, microgridId: request.microgridId }
          );
        }
      }
      return this.options.readings(request);
    }
    return request.devices.map((device) => {
      const reading = this.readings.find(
        (candidate) =>
          candidate.deviceId === device.id &&
          candidate.startDate === request.startDate &&
          candidate.endDate === request.endDate &&
          candidate.timezone === request.timezone
      );
      if (!reading) {
        throw new MeteringError(
          `Fixture reading is missing for device ${device.id}`,
          "METERING_INVALID_DATA",
          400,
          { deviceId: device.id, microgridId: request.microgridId }
        );
      }
      return {
        deviceId: device.id,
        usageKwh: reading.usageKwh,
        startDate: request.startDate,
        endDate: request.endDate,
      };
    });
  }
}
