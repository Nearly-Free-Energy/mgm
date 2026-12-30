import type { DeviceConfig, DeviceReading } from "@/lib/adapters/types";
import type { MeteringProviderName } from "./registry";

/**
 * Provider-neutral input for one billing-period meter read.
 *
 * The billing engine owns the domain IDs, stamped period timezone and date
 * window. A provider resolves any vendor-specific identifiers contained in
 * `devices` and must not substitute an aggregate/site channel for a device.
 */
export type MeteringReadRequest = {
  microgridId: string;
  devices: DeviceConfig[];
  startDate: string;
  endDate: string;
  timezone: string;
  /** Fail closed if 15-minute coverage cannot verify the complete period. */
  requireCompletePeriod?: boolean;
};

/** A request-scoped metering dependency for the billing engine. */
export interface MeteringProvider {
  /**
   * Set by a provider whose figures are generated, not measured, so a view
   * can label them.
   */
  readonly synthetic?: true;
  getReadings(request: MeteringReadRequest): Promise<DeviceReading[]>;
  /**
   * Site power and battery samples for whole local days. Optional: a source
   * that cannot provide them leaves it out, and the daily operations view
   * says so instead of showing zeros.
   */
  getSiteSamples?(request: SiteSamplesRequest): Promise<SiteSamples>;
  /**
   * Energy per local day or hour for each device. Optional: a source that
   * cannot provide it leaves it out, and a tenant's usage shows no figures,
   * with the copy for that case in TENANT_USAGE_PROBLEMS
   * (src/lib/tenant-app/surface/usage-model.ts).
   */
  getDeviceEnergySeries?(request: DeviceEnergySeriesRequest): Promise<DeviceEnergySeries>;
  /**
   * A site's present values and each gateway's connection state, read fresh
   * from the source, never from a cache (RFC #454 § 4.1). Optional: a source
   * that cannot provide them leaves it out, and a caller counts the site as
   * not checked, never as healthy. It throws a MeteringError when the source
   * cannot be read at all (not configured, refused, unreachable).
   */
  readSiteNow?(request: SiteNowRequest): Promise<SiteNow>;
}

/**
 * The gateways and devices a present read covers, by what they are rather
 * than by vendor channel (`pickSiteNowSources` in capability.ts chooses
 * them). A provider maps each one to its own channels.
 */
export type SiteNowSources = {
  /** Every gateway of the microgrid: MGM's edge id and the source's id for it. */
  gateways: { edgeId: string; edgeOpenemsId: string }[];
  /** The battery read for charge, pack voltage and power. */
  battery: DeviceConfig | null;
  /** The meter read for the grid's voltage per phase. */
  gridMeter: DeviceConfig | null;
  /**
   * The tenants' meters read for their supply voltage: the house meters
   * pickSiteSources chooses for the daily operations view on the
   * microgrid's day of the read (the readable consumption meters linked to
   * a tenant that day), by device id, at most SITE_NOW_METERS_MAX
   * (pickSiteNowSources in capability.ts). Device ids and the source's ids
   * only: nothing of the tenant.
   */
  meters: DeviceConfig[];
};

/**
 * The most meters one present read covers on a microgrid. Each one adds
 * three channels to its gateway's one request, and Monitoring's evaluation
 * of a microgrid judges each as its own subject within fn_monitoring_apply's
 * cap (APPLY_EVALUATIONS_MAX in src/lib/monitoring/evaluate.ts, 256 since
 * 20261213110000). Monitoring's METER_SUBJECTS_MAX and its incidents'
 * `meters` fact (1 to 200) mirror it; a test ties them. If it changes,
 * change them and the cap together.
 */
export const SITE_NOW_METERS_MAX = 200;

export type SiteNowRequest = {
  microgridId: string;
  sources: SiteNowSources;
  /** Gives up the read when it aborts; the provider also has its own deadline. */
  signal?: AbortSignal;
};

/** One value as the source gave it, and when (epoch ms). */
export type SiteValue = { value: number; at: number };

/**
 * A site's present values, provider-neutral and closed. A value the source
 * did not give, or gave as something other than a finite number, is absent,
 * never zero: a battery the source reports nothing for has no `socPct`, not
 * a `socPct` of 0.
 */
export type SiteNow = {
  /** When the read finished (epoch ms); every `at` below is at or before it. */
  readAt: number;
  /**
   * One entry per requested gateway, in the order requested. `offline` also
   * covers a gateway the source does not know.
   */
  gateways: { edgeId: string; state: "online" | "offline"; at: number }[];
  /** The grid meter's voltage per phase, in V. A phase it does not report is absent. */
  grid: { l1?: SiteValue; l2?: SiteValue; l3?: SiteValue };
  battery: {
    /** State of charge, %. */
    socPct?: SiteValue;
    /** Pack voltage, V. */
    voltageV?: SiteValue;
    /**
     * Power in W, + discharge and − charge as in SiteSamples, with its
     * direction: idle within the provider's band around 0 W
     * (`BATTERY_IDLE_W` for OpenEMS), else by sign.
     */
    powerW?: SiteValue & { direction: "charging" | "discharging" | "idle" };
  };
  /**
   * One entry per requested meter (`SiteNowSources.meters`), in the order
   * requested: the voltage of the supply it measures, in V, where the
   * source gave one. For OpenEMS that is the highest of its phase voltages
   * (`VoltageL1`..`L3`), so a single-phase meter's unused phases, absent or
   * 0 V, never lower it (getOpenEmsSiteNow in openems-provider.ts).
   */
  meters: { deviceId: string; voltageV?: SiteValue }[];
};

/** The width of one bucket of an energy series. */
export type EnergySeriesResolution = "day" | "hour";

/**
 * Energy counted by meters, per local day or local hour, over whole local
 * days. Provider-neutral: a provider maps each device to its own counter.
 */
export type DeviceEnergySeriesRequest = {
  microgridId: string;
  devices: DeviceConfig[];
  /** Whole local days in `timezone`, `endDate` inclusive. */
  startDate: string;
  endDate: string;
  resolution: EnergySeriesResolution;
  /** The microgrid's IANA zone; passed to the source as is (no offset arithmetic). */
  timezone: string;
  /**
   * The instant the caller counts as now, epoch ms; the provider's own clock
   * when absent. A provider that sums days from hours leaves out the hours
   * that have not ended by then.
   */
  nowMs?: number;
};

/**
 * One bucket per local day ("day") or local hour ("hour") from the start of
 * `startDate` to the end of `endDate`, ascending; a day with a daylight-saving
 * change has 23 or 25 hours. `kwh[device.id][i]` is what the meter counted in
 * bucket i, or null when the source has no value for it: never a substituted
 * zero, never a value from outside the requested range.
 */
export type DeviceEnergySeries = {
  /** Bucket starts, epoch ms: local midnights, or local hour starts. */
  buckets: number[];
  kwh: Record<string, (number | null)[]>;
};

/**
 * The site devices a daily operations view reads, by what they are rather
 * than by vendor channel. A provider maps each one to its own channels.
 */
export type SiteSources = {
  battery: DeviceConfig | null;
  gridMeter: DeviceConfig | null;
  load: DeviceConfig | null;
  pv: DeviceConfig | null;
  /**
   * The tenant meters (consumption meters linked to a tenant as its
   * primary or secondary meter on the day read): what the houses themselves
   * used.
   */
  houseMeters: DeviceConfig[];
  /**
   * Linked tenant meters that cannot be read because they have no edge
   * or component id, or, in a capture, because their ids fall outside the
   * stored format (`requireStorableIds` in capability.ts; the page's reads
   * apply no format check, and if getSiteDay comes to apply it, revisit).
   * Not requested; reported so a total that leaves them out does not look
   * complete.
   */
  houseMetersUnreadable: number;
};

export type SiteSamplesRequest = {
  microgridId: string;
  sources: SiteSources;
  /** Whole local days in `timezone`, `endDate` inclusive. */
  startDate: string;
  endDate: string;
  timezone: string;
  resolutionMinutes: number;
};

/**
 * Bin-aligned samples, each array the same length as `timestamps` (epoch
 * milliseconds, bin start). `null` means no value reached the provider for
 * that bin — never a substituted zero. Power is in W (battery: + discharge,
 * − charge; grid: + import, − export), state of charge in %, voltage in V.
 */
export type SiteSamples = {
  timestamps: number[];
  batterySocPct: (number | null)[];
  batteryPowerW: (number | null)[];
  gridPowerW: (number | null)[];
  /**
   * Lowest phase voltage of the grid meter in the bin, over the phases that
   * reported (a phase with no value is ignored), so one phase down shows.
   */
  gridVoltageV: (number | null)[];
  loadPowerW: (number | null)[];
  pvPowerW: (number | null)[];
  /**
   * Each house meter's cumulative consumption counter in Wh, keyed by MGM
   * device id: one series per house meter in the request, bin-aligned like
   * the others, all null when the meter gave nothing.
   */
  houseEnergyWh: Record<string, (number | null)[]>;
  /**
   * How many distinct timestamps the source sent that could not be read as
   * instants, dropped with their values. Set only by a provider that counts
   * them; absent means not counted, never that none were dropped. A
   * generated source makes its own instants, so the fixture sets it only on
   * a window that holds a pinned day dropping some (fixture/pinned-days.ts).
   */
  unreadableTimestamps?: number;
};

/**
 * Operator-facing consumption query (issue #4). MGM-owned meter IDs in,
 * per-meter results out. `usageKwh: null` means the register was
 * unavailable — never a substituted aggregate or zero.
 */
export type MeterConsumptionQuery = {
  microgridId: string;
  deviceIds?: string[];
  tenantIds?: string[];
  startDate: string;
  endDate: string;
  timezone?: string;
};

export type DeviceConsumption = {
  deviceId: string;
  tenantId: string | null;
  usageKwh: number | null;
  source: MeteringProviderName;
  readAt: string;
  /** Present when the provider generated the figure (the fixture provider). */
  synthetic?: true;
};

/** One effective-dated assignment link with its meter identity. */
export type AssignmentHistoryEntry = {
  deviceId: string;
  deviceName: string;
  role: string;
  effectiveFrom: string;
  effectiveTo: string | null;
  current: boolean;
};

/** Gap between two consecutive assignment links. */
export type AssignmentGap = {
  from: string;
  to: string | null;
};

/** Safe connection-test outcome. Never carries credentials. */
export type ConnectionTestResult =
  | { ok: true; edgeCount: number; edges: { id: string; name: string }[] }
  | { ok: false; code: "auth_failed" | "unreachable" | "not_configured" | "invalid_config"; message: string };

/** A discovered meter not yet registered as an MGM device. */
export type DiscoveredMeter = {
  edgeId: string;
  componentId: string;
  name: string;
  alreadyRegistered: boolean;
};

/** Operator-supplied opening register for a meter's first billable period. */
export type OpeningRegisterInput = {
  deviceId: string;
  readingKwh: number;
  readAt: string;
};
