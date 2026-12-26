import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import { createOpenEmsClient, OpenEmsClient } from "@/lib/openems";
import type { OpenEmsClientConfig } from "@/lib/openems";
import type { DeviceConfig, DeviceReading } from "@/lib/adapters/types";
import { getMicrogridEmsConfig } from "@/lib/openems/config";
import { OpenEmsError } from "@/lib/openems/errors";
import { addDaysToDateKey, dayKeyInZone, localHourStarts } from "@/lib/timezone/day-key";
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
  SiteSources,
  SiteValue,
} from "./types";

/**
 * OpenEMS integration. This is the only place in the billing-review path that
 * knows about OpenEMS configuration, channel identifiers, or error codes.
 */
export class OpenEmsMeteringProvider implements MeteringProvider {
  constructor(private readonly supabase: SupabaseClient) {}

  async getSiteSamples(request: SiteSamplesRequest): Promise<SiteSamples> {
    try {
      return await getOpenEmsSiteSamples(this.supabase, request);
    } catch (error) {
      if (error instanceof MeteringError) throw error;
      if (error instanceof OpenEmsError) throw historyReadError(error, "site");
      console.error("Unexpected MGM site samples failure", {
        name: error instanceof Error ? error.name : typeof error,
        message: error instanceof Error ? error.message : "non-Error thrown",
      });
      throw new MeteringError(
        "Metering provider failed unexpectedly",
        "METERING_UNAVAILABLE",
        503,
        error
      );
    }
  }

  async getDeviceEnergySeries(request: DeviceEnergySeriesRequest): Promise<DeviceEnergySeries> {
    try {
      return await getOpenEmsEnergySeries(this.supabase, request);
    } catch (error) {
      if (error instanceof MeteringError) throw error;
      if (error instanceof OpenEmsError) throw historyReadError(error, "usage");
      console.error("Unexpected MGM energy series failure", {
        name: error instanceof Error ? error.name : typeof error,
        message: error instanceof Error ? error.message : "non-Error thrown",
      });
      throw new MeteringError(
        "Metering provider failed unexpectedly",
        "METERING_UNAVAILABLE",
        503,
        error
      );
    }
  }

  async readSiteNow(request: SiteNowRequest): Promise<SiteNow> {
    try {
      return await getOpenEmsSiteNow(this.supabase, request);
    } catch (error) {
      if (error instanceof MeteringError) throw error;
      if (error instanceof OpenEmsError) throw historyReadError(error, "now");
      console.error("Unexpected MGM site now failure", {
        name: error instanceof Error ? error.name : typeof error,
        message: error instanceof Error ? error.message : "non-Error thrown",
      });
      throw new MeteringError(
        "Metering provider failed unexpectedly",
        "METERING_UNAVAILABLE",
        503,
        error
      );
    }
  }

  async getReadings(request: MeteringReadRequest) {
    try {
      const config = await resolveOpenEmsConfig(
        this.supabase,
        request.microgridId
      );
      if (!config) {
        throw notConfigured(request.microgridId);
      }

      // OpenEmsClient itself only ever asks for
      // `${componentId}/ActiveConsumptionEnergy`; it never requests `_sum`.
      const client = createOpenEmsClient(config);
      const days = request.requireCompletePeriod
        ? calendarDays(request.startDate, request.endDate)
        : [];
      let readings: DeviceReading[];
      try {
        readings = await client.getReadings(
          request.devices, request.startDate, request.endDate, request.timezone
        );
      } catch (error) {
        if (!isNoEnergyData(error) || !request.requireCompletePeriod) throw error;
        // OpenEMS can reject a batched query when one channel has no history.
        // Isolate channels so that meter does not hide valid usage from peers.
        readings = await Promise.all(request.devices.map(async (device) => {
          try {
            const [reading] = await client.getReadings(
              [device], request.startDate, request.endDate, request.timezone
            );
            return reading;
          } catch (deviceError) {
            if (!isNoEnergyData(deviceError)) throw deviceError;
            return {
              deviceId: device.id,
              usageKwh: null,
              startDate: request.startDate,
              endDate: request.endDate,
            };
          }
        }));
      }
      if (!request.requireCompletePeriod) return readings;
      const missingEnergy = readings.filter((reading) => reading.usageKwh === null);
      if (missingEnergy.length) {
        console.warn("MGM OpenEMS period energy unavailable", {
          startDate: request.startDate,
          endDate: request.endDate,
          deviceIds: missingEnergy.map((reading) => reading.deviceId),
        });
      }

      // Cumulative registers retain consumption across telemetry outages.
      // Verify the opening and closing boundary bins only; interior gaps
      // must not turn valid monthly consumption into a manual-entry request.
      const devicesByEdge = new Map<string, typeof request.devices>();
      for (const device of request.devices.filter((device) =>
        readings.some((reading) => reading.deviceId === device.id && reading.usageKwh !== null)
      )) {
        const group = devicesByEdge.get(device.edgeOpenemsId) ?? [];
        group.push(device);
        devicesByEdge.set(device.edgeOpenemsId, group);
      }
      const covered = new Set<string>();
      await Promise.all([...devicesByEdge].map(async ([edgeId, devices]) => {
        const channels = devices.map((d) => `${d.componentId}/ActiveConsumptionEnergy`);
        const samplesByChannel = new Map<string, Map<string, number[]>>();
        // Keep responses bounded for long billing periods.
        for (let offset = 0; offset < days.length; offset += 31) {
          const chunk = days.slice(offset, offset + 31);
          let sample;
          try {
            sample = await client.queryHistoricCoverageSamples(
              edgeId, channels, chunk[0], chunk[chunk.length - 1], request.timezone
            );
          } catch (error) {
            if (!isNoEnergyData(error)) throw error;
            // A missing channel can also invalidate a batched coverage query.
            // Retry individually; a still-missing channel remains uncovered.
            const individual = await Promise.all(channels.map(async (channel) => {
              try {
                return { channel, sample: await client.queryHistoricCoverageSamples(
                  edgeId, [channel], chunk[0], chunk[chunk.length - 1], request.timezone
                ) };
              } catch (channelError) {
                if (!isNoEnergyData(channelError)) throw channelError;
                return { channel, sample: null };
              }
            }));
            for (const { channel, sample: single } of individual) {
              if (!single) continue;
              recordSamples(samplesByChannel, channel, single, request.timezone);
            }
            continue;
          }
          for (const channel of channels) {
            recordSamples(samplesByChannel, channel, sample, request.timezone);
          }
        }
        for (const device of devices) {
          const channel = `${device.componentId}/ActiveConsumptionEnergy`;
          const byDay = samplesByChannel.get(channel);
          if (hasPeriodBoundaries(byDay, days, request.timezone)) {
            covered.add(device.id);
          } else {
            const samples = [...(byDay?.values() ?? [])].flat().sort((a, b) => a - b);
            const boundaryDays = [...new Set([days[0], days[days.length - 1]])];
            console.warn("MGM OpenEMS coverage incomplete", {
              deviceId: device.id,
              channel,
              startDate: request.startDate,
              endDate: request.endDate,
              sampleCount: samples.length,
              firstSample: samples.length ? new Date(samples[0]).toISOString() : null,
              lastSample: samples.length ? new Date(samples[samples.length - 1]).toISOString() : null,
              exampleDays: boundaryDays.map((day) => ({
                day,
                sampleCount: byDay?.get(day)?.length ?? 0,
                first: byDay?.get(day)?.[0] ?? null,
                last: byDay?.get(day)?.at(-1) ?? null,
              })),
            });
          }
        }
      }));
      return readings.map((reading) => ({
        ...reading,
        usageKwh: covered.has(reading.deviceId) ? reading.usageKwh : null,
      }));
    } catch (error) {
      if (error instanceof MeteringError) throw error;
      if (error instanceof OpenEmsError) throw translateOpenEmsError(error);
      // Keep the client-facing error generic, but retain the exception class
      // and stack in server logs so unexpected OpenEMS response shapes can be
      // diagnosed without logging configuration or credentials.
      console.error("Unexpected MGM metering provider failure", {
        name: error instanceof Error ? error.name : typeof error,
        message: error instanceof Error ? error.message : "non-Error thrown",
        stack: error instanceof Error ? error.stack : undefined,
      });
      throw new MeteringError(
        "Metering provider failed unexpectedly",
        "METERING_UNAVAILABLE",
        503,
        error
      );
    }
  }
}

export type SampleSet = {
  timestamps: Array<number | string>;
  data: Record<string, (number | null)[]>;
};

/**
 * An ISO string that names its own instant: it ends in `Z` or a `±HH:MM`
 * offset, then optionally the zone in brackets, as Java's `ZonedDateTime`
 * prints it (`2026-11-01T00:00+03:00[Africa/Kampala]`).
 */
const ZONED_ISO = /(?:Z|[+-]\d{2}:\d{2})(?:\[[^\]]+\])?$/;

/**
 * OpenEMS installations return either epoch milliseconds (or seconds) or ISO
 * strings; the stock backend sends instants in UTC, such as
 * `2026-11-04T21:00:00Z` for midnight in Kampala. A string with no `Z` or
 * offset is unreadable rather than parsed: `Date.parse` would read it in the
 * server's own zone and move every bucket by that zone's offset. The offset
 * alone fixes the instant, so a bracketed zone is dropped before parsing.
 */
export function toEpochMs(raw: number | string): number | null {
  if (typeof raw === "string" && !/^\d{10,13}$/.test(raw) && !ZONED_ISO.test(raw)) return null;
  const numeric = typeof raw === "number"
    ? raw
    : /^\d{10,13}$/.test(raw) ? Number(raw) : null;
  const timestamp = numeric === null
    ? Date.parse((raw as string).replace(/\[[^\]]*\]$/, ""))
    : numeric < 1e11 ? numeric * 1000 : numeric;
  return Number.isFinite(timestamp) ? timestamp : null;
}

/**
 * Channels of the site sources, as OpenEMS names them, in two groups: the
 * site's own devices, and the house meters. Meter voltages are in mV, power
 * in W, the ESS state of charge in %, a meter's consumption counter in Wh.
 */
function siteChannels(sources: SiteSources) {
  const channels: { group: "site" | "houses"; edgeId: string; channel: string }[] = [];
  const add = (group: "site" | "houses", device: DeviceConfig | null, suffixes: string[]) => {
    if (!device?.edgeOpenemsId || !device.componentId) return;
    for (const suffix of suffixes) {
      channels.push({
        group,
        edgeId: device.edgeOpenemsId,
        channel: `${device.componentId}/${suffix}`,
      });
    }
  };
  add("site", sources.battery, ["Soc", "ActivePower"]);
  add("site", sources.gridMeter, ["ActivePower", "VoltageL1", "VoltageL2", "VoltageL3"]);
  add("site", sources.load, ["ActivePower"]);
  add("site", sources.pv, ["ActivePower"]);
  for (const meter of sources.houseMeters) add("houses", meter, ["ActiveConsumptionEnergy"]);
  return channels;
}

/** At most this many one-channel retries of a batch run at once. */
const SINGLE_CHANNEL_CONCURRENCY = 4;

/**
 * Runs `task` over `items`, at most `limit` at a time, keeping order. Once a
 * task fails, no further task starts.
 */
async function mapLimited<T, R>(
  items: T[],
  limit: number,
  task: (item: T) => Promise<R>
): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  let failed = false;
  const worker = async () => {
    while (next < items.length && !failed) {
      const index = next++;
      try {
        out[index] = await task(items[index]);
      } catch (error) {
        failed = true;
        throw error;
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

/**
 * One batch of channels, or, when OpenEMS refuses the batch because a
 * channel in it has no history, each channel on its own. Each set comes with
 * the channels it was asked for; a channel that still has no history gives
 * no set.
 */
export async function queryBatchOrEach(
  channels: string[],
  query: (channels: string[]) => Promise<SampleSet>
): Promise<{ channels: string[]; set: SampleSet }[]> {
  try {
    return [{ channels, set: await query(channels) }];
  } catch (error) {
    if (!isNoEnergyData(error)) throw error;
    // A channel with no history fails the whole batch; one by one, the
    // others still answer and the missing one stays null. A few at a time,
    // so a batch of many house meters does not become a burst of requests.
    const single = await mapLimited(channels, SINGLE_CHANNEL_CONCURRENCY, async (channel) => {
      try {
        return { channels: [channel], set: await query([channel]) };
      } catch (channelError) {
        if (!isNoEnergyData(channelError)) throw channelError;
        return null;
      }
    });
    return single.filter((entry) => entry !== null);
  }
}

async function querySiteEdge(
  client: ReturnType<typeof createOpenEmsClient>,
  edgeId: string,
  channels: string[],
  request: SiteSamplesRequest,
  /** The page read's one deadline, shared by every request and retry. */
  signal: AbortSignal
): Promise<SampleSet[]> {
  const sets = await queryBatchOrEach(channels, (list) => client.queryHistoricSamples(
    edgeId, list, request.startDate, request.endDate, request.timezone,
    request.resolutionMinutes, { signal }
  ));
  return sets.map(({ set }) => set);
}

/** A meter's consumption counter, as OpenEMS names its channel. */
const consumptionChannel = (componentId: string) => `${componentId}/ActiveConsumptionEnergy`;

const HOUR_MS = 3_600_000;

/**
 * Implements `MeteringProvider.getDeviceEnergySeries` for OpenEMS, with
 * queryHistoricTimeseriesEnergyPerPeriod per edge, always per hour.
 *
 * - `"hour"`: each local hour's Wh as the backend gives it, null where it has
 *   none. The hour holding the read carries what was counted so far.
 * - `"day"`: a local day is the sum of its local hours, as the synthetic
 *   provider sums them (`fixture/meter-energy.ts`). An hour that starts at or
 *   after now is not counted; an hour that has ended without a value makes
 *   the day null, never a lower number; the hour holding now counts when it
 *   has a value and is not missing when it has none yet (its first sample may
 *   not have arrived). A day that starts at or after now is null.
 */
async function getOpenEmsEnergySeries(
  supabase: SupabaseClient,
  request: DeviceEnergySeriesRequest
): Promise<DeviceEnergySeries> {
  // Validates the request before anything is read.
  const axis = energySeriesAxis(request);

  // A device without OpenEMS identifiers is not requested; its series stays
  // all null. Channels are grouped and deduplicated per edge only: component
  // ids such as `meter0` repeat on every edge, so a channel name never
  // identifies a meter on its own.
  const channelsByEdge = new Map<string, string[]>();
  for (const device of request.devices) {
    if (!device.edgeOpenemsId || !device.componentId) continue;
    const channels = channelsByEdge.get(device.edgeOpenemsId) ?? [];
    const channel = consumptionChannel(device.componentId);
    if (!channels.includes(channel)) channels.push(channel);
    channelsByEdge.set(device.edgeOpenemsId, channels);
  }
  const noValues = (): (number | null)[] => axis.buckets.map(() => null);
  if (channelsByEdge.size === 0) {
    // Nothing to read: no configuration is resolved, no credential decrypted.
    return {
      buckets: axis.buckets,
      kwh: Object.fromEntries(request.devices.map((device) => [device.id, noValues()])),
    };
  }

  const config = await resolveOpenEmsConfig(supabase, request.microgridId);
  if (!config) {
    throw notConfigured(request.microgridId);
  }
  const client = createOpenEmsClient(config);
  // One deadline for the whole read, however many requests and retries it
  // takes: once it passes, the client starts no further request.
  const signal = AbortSignal.timeout(OpenEmsClient.PAGE_READ_TIMEOUT_MS);

  // The local hours of the requested days, whatever the resolution: a day
  // is summed from its hours below.
  const days: { date: string; first: number; count: number }[] = [];
  const hourStarts: number[] = [];
  for (let date = request.startDate; date <= request.endDate; date = addDaysToDateKey(date, 1)) {
    const starts = localHourStarts(date, request.timezone);
    days.push({ date, first: hourStarts.length, count: starts.length });
    hourStarts.push(...starts);
  }
  const hourIndex = new Map(hourStarts.map((start, i) => [start, i]));

  // Lead day (spike on RFC mgm#197, 17 November 2026): the backend returns
  // the first two hourly buckets of any range as null, so the range starts
  // a day before the requested start. Trailing day: the backend stamps each
  // hour at its end (below), and a range ending on `endDate` stops at the
  // bucket stamped 23:00, so the hour 23:00 to 24:00 of `endDate` comes back
  // only when the range runs to the next day. Hours outside the requested
  // days are dropped below and never leave this function. A null inside the
  // requested range is real missing data and stays null. If the backend stops
  // leaving the first buckets empty, the lead day is merely wasted; if it
  // ever leaves more than a day empty, the lead must grow.
  // ENERGY_SERIES_MAX_DAYS applies to the request, not to these two days.
  const fromDate = addDaysToDateKey(request.startDate, -1);
  const toDate = addDaysToDateKey(request.endDate, 1);

  // Wh per local hour, keyed `${edgeId}|${channel}`: one value per hour, or
  // null; `seen` marks the hours a response has already given a value for.
  const values = new Map<string, { wh: (number | null)[]; seen: boolean[] }>();
  await Promise.all([...channelsByEdge].map(async ([edgeId, channels]) => {
    const sets = await queryBatchOrEach(channels, (list) => client.queryEnergyPerPeriod(
      edgeId, list, fromDate, toDate, request.timezone, "Hours", { signal }
    ));
    for (const { channels: asked, set } of sets) {
      const times = set.timestamps.map(toEpochMs);
      const unreadable = times.filter((time) => time === null).length;
      // A response whose instants mostly cannot be read is not missing
      // data: say so rather than show every bucket as missing.
      if (set.timestamps.length && unreadable * 2 > set.timestamps.length) {
        console.error("MGM energy series: unreadable OpenEMS timestamps", {
          edgeId,
          count: set.timestamps.length,
          unreadable,
          examples: set.timestamps
            .filter((_, i) => times[i] === null)
            .slice(0, 3)
            .map((raw) => String(raw).slice(0, 64)),
        });
        throw new MeteringError(
          "OpenEMS returned this usage in a form MGM could not read. Try again shortly.",
          "METERING_INVALID_DATA",
          502,
          { edgeId, count: set.timestamps.length, unreadable }
        );
      }
      // Only the channels this set was asked for: a set never fills another
      // request's channel.
      for (const channel of asked) {
        const raw = set.data[channel];
        if (!raw) continue;
        const key = `${edgeId}|${channel}`;
        const entry = values.get(key) ?? {
          wh: hourStarts.map(() => null),
          seen: hourStarts.map(() => false),
        };
        values.set(key, entry);
        for (let i = 0; i < times.length; i++) {
          const time = times[i];
          // The backend stamps an hourly bucket with the END of its hour: the
          // bucket stamped 15:00 holds 14:00 to 15:00, and while that hour
          // runs it already holds what was counted so far. Observed on NFE's
          // backend (OpenEMS 2026.x with InfluxDB), 19 November 2026: 118
          // hours of two meters matched their counters' rise over the hour
          // before each stamp, not the hour after it. Matched exactly against
          // the local hour starts, so a stamp off the hour, or a source that
          // leaves an hour out, shifts no other value. If a backend stamps an
          // hour at its start, every hour reads one hour late and this offset
          // must go.
          const index = time === null ? undefined : hourIndex.get(time - HOUR_MS);
          if (index === undefined) continue;
          if (entry.seen[index]) {
            console.error("MGM energy series: two OpenEMS values for one bucket", {
              edgeId,
              channel,
              bucket: new Date(hourStarts[index]).toISOString(),
            });
            throw new MeteringError(
              "OpenEMS returned this usage with ambiguous buckets. Try again shortly.",
              "METERING_INVALID_DATA",
              502,
              { edgeId, channel }
            );
          }
          entry.seen[index] = true;
          const value = raw[i];
          // A negative value is a counter reset, not energy used.
          entry.wh[index] =
            typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
        }
      }
    }
  }));

  // Days are summed from hours rather than read per day: the same backend
  // stamps a daily bucket at local midnight but fills it with the UTC day,
  // 03:00 to 03:00 in Kampala (observed alongside the hours above). If daily
  // buckets ever follow the requested zone, days could be read directly
  // again. A gap in telemetry leaves its hour null rather than carrying its
  // energy into the next hour, which is why an ended hour without a value
  // makes its day null.
  const nowMs = request.nowMs ?? Date.now();
  const toSeries = (wh: (number | null)[]): (number | null)[] => {
    if (request.resolution === "hour") {
      return wh.map((value) => (value === null ? null : value / 1000));
    }
    return days.map(({ first, count }) => {
      if (hourStarts[first] >= nowMs) return null;
      let dayWh = 0;
      for (let i = first; i < first + count; i++) {
        const start = hourStarts[i];
        if (start >= nowMs) break;
        const value = wh[i];
        if (value !== null) dayWh += value;
        else if (start + HOUR_MS <= nowMs) return null;
      }
      return dayWh / 1000;
    });
  };

  // Looked up by edge and channel, never by the channel alone; each device
  // gets its own array, so two devices on one channel never share one.
  return {
    buckets: axis.buckets,
    kwh: Object.fromEntries(request.devices.map((device) => {
      const wh = device.edgeOpenemsId && device.componentId
        ? values.get(`${device.edgeOpenemsId}|${consumptionChannel(device.componentId)}`)?.wh
        : undefined;
      return [device.id, wh ? toSeries(wh) : noValues()];
    })),
  };
}

/** Implements `MeteringProvider.getSiteSamples` for OpenEMS. */
async function getOpenEmsSiteSamples(
  supabase: SupabaseClient,
  request: SiteSamplesRequest
): Promise<SiteSamples> {
  const config = await resolveOpenEmsConfig(supabase, request.microgridId);
  if (!config) {
    throw notConfigured(request.microgridId);
  }
  const client = createOpenEmsClient(config);
  // One deadline for the whole read, however many requests and retries it
  // takes: once it passes, the client starts no further request.
  const signal = AbortSignal.timeout(OpenEmsClient.PAGE_READ_TIMEOUT_MS);
  // One batch per edge for the site's devices and another for its house
  // meters, so a meter without history (a new one, say) does not make the
  // site's channels be retried one by one.
  const batches = new Map<string, { edgeId: string; channels: string[] }>();
  for (const { group, edgeId, channel } of siteChannels(request.sources)) {
    const key = `${group}|${edgeId}`;
    const batch = batches.get(key) ?? { edgeId, channels: [] };
    if (!batch.channels.includes(channel)) batch.channels.push(channel);
    batches.set(key, batch);
  }

  // One value per (edge, channel, instant), keyed by bin start.
  const values = new Map<string, Map<number, number>>();
  const instants = new Set<number>();
  // The raw timestamps dropped as unreadable, each once however many
  // responses repeat it (an edge's site and house batches, one-channel
  // retries).
  const dropped = new Set<number | string>();
  await Promise.all([...batches.values()].map(async ({ edgeId, channels }) => {
    for (const set of await querySiteEdge(client, edgeId, channels, request, signal)) {
      const times = set.timestamps.map(toEpochMs);
      const unreadable = times.filter((time) => time === null).length;
      // A response whose instants mostly cannot be read is not an empty
      // day: say so rather than show the day as missing data. It has its
      // own code, so it is not taken for other data MGM could not use; the
      // tenant usage read (getOpenEmsEnergySeries) refuses the same case as
      // METERING_INVALID_DATA. A minority is dropped and counted below.
      if (set.timestamps.length && unreadable * 2 > set.timestamps.length) {
        console.error("MGM site samples: unreadable OpenEMS timestamps", {
          edgeId,
          count: set.timestamps.length,
          unreadable,
          examples: set.timestamps
            .filter((_, i) => times[i] === null)
            .slice(0, 3)
            .map((raw) => String(raw).slice(0, 64)),
        });
        throw new MeteringError(
          "OpenEMS returned this day's data in a form MGM could not read. Try again shortly.",
          "METERING_UNREADABLE_TIMESTAMPS",
          502,
          { edgeId, count: set.timestamps.length, unreadable }
        );
      }
      set.timestamps.forEach((raw, i) => {
        if (times[i] === null) dropped.add(raw);
      });
      for (const time of times) if (time !== null) instants.add(time);
      for (const channel of channels) {
        const series = set.data[channel];
        if (!series) continue;
        const key = `${edgeId}|${channel}`;
        const map = values.get(key) ?? new Map<number, number>();
        series.forEach((value, i) => {
          const time = times[i];
          if (time !== null && typeof value === "number" && Number.isFinite(value)) {
            map.set(time, value);
          }
        });
        values.set(key, map);
      }
    }
  }));

  const timestamps = [...instants].sort((a, b) => a - b);
  const read = (device: DeviceConfig | null, suffix: string, divisor = 1) =>
    timestamps.map((time) => {
      if (!device?.edgeOpenemsId || !device.componentId) return null;
      const value = values
        .get(`${device.edgeOpenemsId}|${device.componentId}/${suffix}`)
        ?.get(time);
      return value === undefined ? null : value / divisor;
    });
  const phases = ["VoltageL1", "VoltageL2", "VoltageL3"].map((suffix) =>
    read(request.sources.gridMeter, suffix, 1000)
  );
  // The lowest phase that reported: a cut is any phase down. A phase with
  // no value (a single-phase meter's L2 and L3, say) is ignored.
  return {
    timestamps,
    batterySocPct: read(request.sources.battery, "Soc"),
    batteryPowerW: read(request.sources.battery, "ActivePower"),
    gridPowerW: read(request.sources.gridMeter, "ActivePower"),
    gridVoltageV: timestamps.map((_, i) => {
      const present = phases
        .map((phase) => phase[i])
        .filter((value): value is number => value !== null);
      return present.length ? Math.min(...present) : null;
    }),
    loadPowerW: read(request.sources.load, "ActivePower"),
    pvPowerW: read(request.sources.pv, "ActivePower"),
    houseEnergyWh: Object.fromEntries(
      request.sources.houseMeters.map((meter) => [
        meter.id,
        read(meter, "ActiveConsumptionEnergy"),
      ])
    ),
    unreadableTimestamps: dropped.size,
  };
}

/** A meter's phase voltage channels, in mV. */
const PHASES = ["VoltageL1", "VoltageL2", "VoltageL3"] as const;

/** The deadline of one present read: its configuration read, the status request and every gateway's values. */
export const SITE_NOW_TIMEOUT_MS = 10_000;

/**
 * A battery power under this, either way, is idle: a resting pack's power
 * reading wanders a few watts either side of zero, and a direction taken
 * from its sign alone would call that charging (and resolve a low-voltage
 * incident with nothing charging the pack). 50 W is well under any real
 * charge or load on the sites MGM runs.
 *
 * Left at 50 W without the pilot's night readings (#456 review note 3,
 * MON 7 #474): battery-voltage counts every reading that is not charging
 * toward opening, idle ones included (decided on #454, 12 December 2026),
 * so a slow drain under this band is still counted, and the band matters
 * only for resolving, where a slow charge read as idle only delays the end.
 * If a detector comes to treat idle and discharging differently again,
 * measure a night drain first.
 */
export const BATTERY_IDLE_W = 50;

/**
 * Implements `MeteringProvider.readSiteNow` for OpenEMS: one getEdgesStatus
 * for every gateway, then one getEdgesChannelsValues per online gateway that
 * holds a device read, uncached. The edge-status watcher's cached reader
 * (./infrastructure/openems-edge-status.ts) is a separate path and stays so:
 * an alert must not rest on an answer another request cached.
 *
 * Which channels (RFC #454 phase 0 found these on the pilot):
 * - Grid voltage: `VoltageL1`..`L3` of the grid meter, in mV, as
 *   getSiteSamples reads them. On the pilot that is the inverter's grid
 *   meter (meter0).
 * - Charge and power: `Soc` (%) and `ActivePower` (W, + discharge) of the
 *   battery device, as getSiteSamples reads them, so an alert and the day's
 *   chart agree. If getSiteSamples moves to other channels (the edge's
 *   `_sum/EssSoc` and `_sum/EssDischargePower`, say), move these with it.
 *   On the pilot's SRNE driver `ActivePower` is the battery's DC power
 *   (#456 review note 1), read from NFE's OpenEMS source, not from the
 *   pilot (Nearly-Free-Energy/openems, main at ceac23d3, 27 July 2026):
 *   io.openems.edge.ess.srne/src/io/openems/edge/ess/srne/ess/SrneEssImpl.java
 *   sets `ActivePower` and `DcDischargePower` alike to BatteryVoltage (mV)
 *   times BatteryCurrent (mA) / 10^6, in W, positive while discharging
 *   (its comment: validated on the ASP48120SH3). So the direction comes
 *   from the pack's own current, and PV charging the pack reads as
 *   charging. A hybrid ESS whose `ActivePower` is its AC output (PV
 *   included) would not: if such a site is registered, read
 *   `DcDischargePower` here and in getSiteSamples together.
 *   The battery current channel's own text in SrneEss.java says the
 *   opposite sign ("positive for charge and negative for discharge"); the
 *   Impl's validated comment is followed here, and a live reading at the
 *   pilot bore it out (#510, 14 December 2026: `ActivePower` and
 *   `BatteryCurrent` both negative while Soc rose, from the grid and from
 *   PV, and both positive while it fell). If the pilot's SRNE driver or
 *   firmware changes, check the sign again.
 *   battery-voltage takes its direction from this sign alone: a charging
 *   reading resolves its incident and breaks an opening run, so a sign the
 *   wrong way round would keep a draining pack from ever opening one.
 * - Pack voltage: `BatteryVoltage` of the same battery device, in mV, read
 *   as V (/1000) (#456 review note 2). On the SRNE driver the channel is
 *   declared in mV (`Unit.MILLIVOLT`, SrneEss.java in the same package) and
 *   filled from Modbus register 0x0101, in 0.1 V, scaled by SCALE_FACTOR_2
 *   (SrneEssImpl.java), so a 51.2 V pack reads 51200; the battery
 *   inverter's `BatteryVoltage`
 *   (batteryinverter/SrneBatteryInverter.java) is mV too. Read as V, as
 *   before this, it was 51 200 V, out of every plausible range, so a
 *   battery-voltage rule could never have fired. MGM's device model cannot
 *   say which component holds a pack voltage or in what unit: OpenEMS
 *   defines no ESS channel for it. This holds only while the registered
 *   battery device is a component with that channel in mV; if a site
 *   registers one whose voltage is named otherwise (OpenEMS's Battery
 *   nature calls it `Voltage`) or given in another unit, this must change.
 *   Until then its pack voltage is absent or outside the rule's band
 *   (battery-voltage.ts), which the detector counts as no reading and the
 *   rules page warns about, never as a low battery. Checked live at the
 *   pilot (#510, 14 December 2026): `ess0/BatteryVoltage` read 51171 to
 *   54464 over a day.
 * - Meter voltage (MON 7, #474): `VoltageL1`..`L3` of each house meter, in
 *   mV, read as V, and the highest phase that reported is the meter's
 *   voltage, as grid-outage reads the grid meter's phases. Not the meter's
 *   `Voltage`: OpenEMS's ElectricityMeter declares `Voltage` in mV, and
 *   a single-phase driver (SinglePhaseMeter, the Eastron SDM120's
 *   MeterEastronSdm120Impl, say) reads it from the meter and copies it to
 *   its configured phase, leaving the other two phases null, so its highest
 *   phase is its `Voltage`; but a three-phase driver that fills `Voltage`
 *   through ElectricityMeter.calculateAverageVoltageFromPhases averages the
 *   phases, and a single-phase house on such a meter, with its unused
 *   phases at 0 V, would read a third of its supply and look low on every
 *   check. The highest phase is right for both (read from NFE's OpenEMS
 *   source, Nearly-Free-Energy/openems at 57a7c6da, io.openems.edge.meter.api
 *   ElectricityMeter.java and SinglePhaseMeter.java). MGM's device rows
 *   keep no factory id, so which driver a site's tenant meters run is not
 *   known here. At the pilot they are CHINT DDSU666 (single-phase): read
 *   live on 14 December 2026 (#476), each meter's `VoltageL1` equalled its
 *   `Voltage`, in mV, and `VoltageL2`/`L3` had no value. A value
 *   in another unit (V, read as mV, is under 1 V) falls outside
 *   METER_PLAUSIBLE_V (src/lib/monitoring/detectors/meter-voltage.ts) and is
 *   no reading, which the rules page warns about.
 *   Each meter adds three channels to its gateway's one values request, so
 *   SITE_NOW_METERS_MAX meters cost channels, not requests; how long a read
 *   of a full site takes against SITE_NOW_TIMEOUT_MS has not been measured.
 *
 * Values are asked only of gateways the status answer calls online: the
 * backend can keep an offline gateway's last values, which are not present
 * values. If the source starts to give each value's own time, use it.
 * Until then `at` is when its gateway's answer arrived, the only time it
 * gives. A gateway whose values request fails gives no values; only a
 * failed status request fails the read.
 */
async function getOpenEmsSiteNow(
  supabase: SupabaseClient,
  request: SiteNowRequest
): Promise<SiteNow> {
  const { gateways, battery, gridMeter } = request.sources;
  const meters = request.sources.meters ?? [];
  const readable = (device: DeviceConfig | null) =>
    device?.edgeOpenemsId && device.componentId ? device : null;
  const grid = readable(gridMeter);
  const ess = readable(battery);

  // Channels per edge; component ids such as `meter0` repeat on every edge,
  // so a channel is always looked up with its edge.
  const channelsByEdge = new Map<string, string[]>();
  const want = (device: DeviceConfig | null, suffixes: string[]) => {
    if (!device) return;
    const channels = channelsByEdge.get(device.edgeOpenemsId) ?? [];
    for (const suffix of suffixes) {
      const channel = `${device.componentId}/${suffix}`;
      if (!channels.includes(channel)) channels.push(channel);
    }
    channelsByEdge.set(device.edgeOpenemsId, channels);
  };
  want(grid, ["VoltageL1", "VoltageL2", "VoltageL3"]);
  want(ess, ["Soc", "BatteryVoltage", "ActivePower"]);
  for (const meter of meters) want(readable(meter), [...PHASES]);

  const edgeIds = [...new Set([
    ...gateways.map((gateway) => gateway.edgeOpenemsId),
    ...channelsByEdge.keys(),
  ])];
  if (edgeIds.length === 0) {
    // Nothing to read: no configuration is resolved, no credential decrypted.
    return { readAt: Date.now(), gateways: [], grid: {}, battery: {}, meters: meters.map((meter) => ({ deviceId: meter.id })) };
  }

  // One deadline for the whole read (#456 review note 4): the configuration
  // read, with its decrypts and any Keycloak token request, as well as the
  // backend's requests, so neither SITE_NOW_TIMEOUT_MS nor the caller's
  // signal (the monitoring job's time bound) can be outrun by a step before
  // the first backend request.
  const deadline = AbortSignal.timeout(SITE_NOW_TIMEOUT_MS);
  const signal = request.signal ? AbortSignal.any([request.signal, deadline]) : deadline;
  const config = await resolveOpenEmsConfig(supabase, request.microgridId, { signal });
  if (!config) {
    throw notConfigured(request.microgridId);
  }
  const client = createOpenEmsClient(config);

  const statuses = await client.getEdgesStatus(edgeIds, { signal });
  const statusAt = Date.now();
  // An edge the answer leaves out counts as offline, as Discover and the
  // edge-status watcher (infrastructure/openems-edge-status.ts) count it; if
  // either starts counting a missing edge as unknown rather than offline,
  // revisit this.
  const online = new Set(
    statuses.filter((status) => status.online === true).map((status) => status.edgeId)
  );

  const values = new Map<string, SiteValue>();
  await Promise.all([...channelsByEdge]
    .filter(([edgeId]) => online.has(edgeId))
    .map(async ([edgeId, channels]) => {
      let answer;
      try {
        answer = await client.getEdgesChannelsValues([edgeId], channels, { signal });
      } catch (error) {
        // The backend's text names its URL; only the code is logged.
        console.warn("MGM site now: OpenEMS values failed", {
          code: error instanceof OpenEmsError ? error.code : "other",
        });
        return;
      }
      const at = Date.now();
      for (const { edgeId: answered, channelAddress, value } of answer) {
        if (answered !== edgeId || !channels.includes(channelAddress)) continue;
        if (typeof value === "number" && Number.isFinite(value)) {
          values.set(`${edgeId}|${channelAddress}`, { value, at });
        }
      }
    }));

  const read = (device: DeviceConfig | null, suffix: string, divisor = 1) => {
    const found = device && values.get(`${device.edgeOpenemsId}|${device.componentId}/${suffix}`);
    return found ? { value: found.value / divisor, at: found.at } : undefined;
  };
  const power = read(ess, "ActivePower");
  /** The highest phase a meter reported, with its time; absent when none did. */
  const highestPhase = (meter: DeviceConfig) => {
    const device = readable(meter);
    return PHASES.map((phase) => read(device, phase, 1000))
      .filter((value): value is SiteValue => value !== undefined)
      .reduce<SiteValue | undefined>((high, value) => (high === undefined || value.value > high.value ? value : high), undefined);
  };
  return {
    readAt: Date.now(),
    gateways: gateways.map((gateway) => ({
      edgeId: gateway.edgeId,
      state: online.has(gateway.edgeOpenemsId) ? "online" : "offline",
      at: statusAt,
    })),
    grid: present({
      l1: read(grid, "VoltageL1", 1000),
      l2: read(grid, "VoltageL2", 1000),
      l3: read(grid, "VoltageL3", 1000),
    }),
    battery: present({
      socPct: read(ess, "Soc"),
      voltageV: read(ess, "BatteryVoltage", 1000),
      powerW: power && {
        ...power,
        direction:
          power.value >= BATTERY_IDLE_W ? "discharging" : power.value <= -BATTERY_IDLE_W ? "charging" : "idle",
      },
    }),
    meters: meters.map((meter) => {
      const voltageV = highestPhase(meter);
      return voltageV ? { deviceId: meter.id, voltageV } : { deviceId: meter.id };
    }),
  };
}

/** `object` without its undefined entries, so an absent value has no key. */
function present<T extends Record<string, unknown>>(object: T): { [K in keyof T]?: Exclude<T[K], undefined> } {
  return Object.fromEntries(
    Object.entries(object).filter(([, value]) => value !== undefined)
  ) as { [K in keyof T]?: Exclude<T[K], undefined> };
}

export function isNoEnergyData(error: unknown): error is OpenEmsError {
  return error instanceof OpenEmsError &&
    error.code === "OPENEMS_HTTP_ERROR" &&
    (error.details as { status?: number } | undefined)?.status === 400 &&
    error.message.includes("Energy values are not available for query");
}

function recordSamples(
  samplesByChannel: Map<string, Map<string, number[]>>,
  channel: string,
  sample: { timestamps: Array<number | string>; data: Record<string, (number | null)[]> },
  timezone: string
) {
  const values = sample.data[channel] ?? [];
  const byDay = samplesByChannel.get(channel) ?? new Map<string, number[]>();
  for (let i = 0; i < sample.timestamps.length; i++) {
    if (!Number.isFinite(values[i])) continue;
    // Invalid instants never provide coverage evidence.
    const timestamp = toEpochMs(sample.timestamps[i]);
    if (timestamp === null) continue;
    const day = dayKeyInZone(timestamp, timezone);
    const bins = byDay.get(day) ?? [];
    bins.push(timestamp);
    byDay.set(day, bins);
  }
  samplesByChannel.set(channel, byDay);
}

function calendarDays(startDate: string, endDate: string): string[] {
  const days: string[] = [];
  const day = new Date(`${startDate}T00:00:00Z`);
  const last = new Date(`${endDate}T00:00:00Z`);
  while (day <= last) {
    if (days.length >= 366) {
      throw new MeteringError(
        "A billing period longer than 366 days cannot be verified against OpenEMS coverage.",
        "METERING_INVALID_DATA",
        422
      );
    }
    days.push(day.toISOString().slice(0, 10));
    day.setUTCDate(day.getUTCDate() + 1);
  }
  return days;
}

function hasPeriodBoundaries(
  byDay: Map<string, number[]> | undefined,
  days: string[],
  timezone: string
): boolean {
  if (!days.length) return false;
  const opening = byDay?.get(days[0]);
  const closing = byDay?.get(days[days.length - 1]);
  if (!opening?.length || !closing?.length) return false;
  const formatter = new Intl.DateTimeFormat("en-GB", {
    timeZone: timezone,
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  });
  // These are the boundary bins of OpenEMS's 15-minute historic query.
  // Its energy query calculates the cumulative register difference; samples
  // here establish that the result does not cover only part of the period.
  return opening.some((timestamp) => formatter.format(timestamp) === "00:00") &&
    closing.some((timestamp) => formatter.format(timestamp) === "23:45");
}

/**
 * A microgrid with no OpenEMS connection stored (resolveOpenEmsConfig found
 * no row, or one with no `ems_type`): the one configuration refusal of this
 * provider that says `no_connection` (MeteringErrorReason). A connection
 * that is stored and cannot be used (a URL or token endpoint MGM refuses, a
 * failed read or decryption) is translated by translateOpenEmsError with no
 * reason.
 */
function notConfigured(microgridId: string): MeteringError {
  return new MeteringError(
    "Metering provider is not configured for this microgrid",
    "METERING_CONFIGURATION",
    503,
    { microgridId, reason: "no_connection" satisfies MeteringErrorReason }
  );
}

/**
 * MGM's pilot database deliberately does not contain the legacy
 * `microgrids.ems_*` credential columns or their decrypt RPCs. When an MGM
 * OpenEMS environment is configured, its exact microgrid binding is checked
 * before any database lookup. A partial configuration or a different
 * microgrid is never allowed to fall back to the database path.
 *
 * The OpenEMS identity configured through these variables must be read-only;
 * this provider only calls historic energy reads, but server code cannot turn
 * a write-capable backend identity into a safe one.
 */
async function resolveOpenEmsConfig(
  supabase: SupabaseClient,
  requestedMicrogridId: string,
  options: { signal?: AbortSignal } = {}
): Promise<OpenEmsClientConfig | null> {
  const microgridId = process.env.MGM_OPENEMS_MICROGRID_ID;
  const url = process.env.MGM_OPENEMS_URL;
  const username = process.env.MGM_OPENEMS_USERNAME;
  const password = process.env.MGM_OPENEMS_PASSWORD;
  const anyPilotConfig = Boolean(microgridId || url || username || password);

  if (!anyPilotConfig) {
    // Compatibility for the inherited legacy schema and its existing tests.
    return options.signal
      ? getMicrogridEmsConfig(supabase, requestedMicrogridId, options)
      : getMicrogridEmsConfig(supabase, requestedMicrogridId);
  }

  if (!microgridId || !url) {
    throw new MeteringError(
      "Pilot OpenEMS configuration is incomplete",
      "METERING_CONFIGURATION",
      503
    );
  }
  if (microgridId !== requestedMicrogridId) {
    throw new MeteringError(
      "Pilot OpenEMS is not configured for this microgrid",
      "METERING_CONFIGURATION",
      403,
      // The environment's connection is another microgrid's, and this one
      // has none: the database path is never read while it is set.
      { microgridId: requestedMicrogridId, reason: "no_connection" satisfies MeteringErrorReason }
    );
  }
  if (Boolean(username) !== Boolean(password)) {
    throw new MeteringError(
      "Pilot OpenEMS credentials are incomplete",
      "METERING_CONFIGURATION",
      503
    );
  }

  return {
    type: "direct_url",
    url,
    ...(username && password ? { username, password } : {}),
  };
}

export function createOpenEmsMeteringProvider(
  supabase: SupabaseClient
): MeteringProvider {
  return new OpenEmsMeteringProvider(supabase);
}

/**
 * The reads whose failures get fixed copy: the operations page's site read,
 * a meter energy series (a tenant's usage), and a site's present values. `log` heads the
 * server log line; `fallback` is the sentence for a failure with no more
 * specific one.
 */
const HISTORY_READS = {
  site: {
    log: "MGM site samples: OpenEMS failed",
    fallback: "OpenEMS could not provide this day's data. Try again shortly.",
  },
  usage: {
    log: "MGM energy series: OpenEMS failed",
    fallback: "OpenEMS could not provide this usage. Try again shortly.",
  },
  now: {
    log: "MGM site now: OpenEMS failed",
    fallback: "OpenEMS could not provide the site's present values. Try again shortly.",
  },
} as const;

/**
 * What a history read says when OpenEMS fails it. The client's own
 * messages name the backend URL and quote its replies, so they go to the
 * server log only; the caller gets a plain sentence per kind of failure,
 * and keeps the MeteringError code and status of `translateOpenEmsError`.
 */
function historyReadMessage(code: string, subject: keyof typeof HISTORY_READS): string {
  switch (code) {
    case "OPENEMS_UNREACHABLE":
      return "OpenEMS did not answer in time. Try again shortly.";
    case "OPENEMS_AUTH_FAILED":
    case "OPENEMS_FORBIDDEN":
      return "OpenEMS refused MGM's sign-in. Check the OpenEMS connection under Setup.";
    case "OPENEMS_NOT_CONFIGURED":
    case "OPENEMS_INVALID_CONFIG":
    case "OPENEMS_INVALID_BACKEND_URL":
    case "OPENEMS_REDIRECT":
      return "The OpenEMS connection for this microgrid is not set up correctly. Check it under Setup.";
    default:
      return HISTORY_READS[subject].fallback;
  }
}

function historyReadError(error: OpenEmsError, subject: keyof typeof HISTORY_READS): MeteringError {
  console.error(HISTORY_READS[subject].log, {
    code: error.code,
    message: error.message,
  });
  const translated = translateOpenEmsError(error);
  // OPENEMS_NOT_CONFIGURED is the client's own word for a microgrid with no
  // connection stored (src/lib/openems/errors.ts), so it says so as
  // notConfigured does; every other configuration code is a stored
  // connection MGM cannot use, and carries no reason.
  const reason: MeteringErrorReason | undefined =
    error.code === "OPENEMS_NOT_CONFIGURED" ? "no_connection" : undefined;
  return new MeteringError(
    historyReadMessage(error.code, subject),
    translated.code,
    translated.statusCode,
    { openemsCode: error.code, ...(reason ? { reason } : {}) }
  );
}

function translateOpenEmsError(error: OpenEmsError): MeteringError {
  if (error.code === "OPENEMS_AUTH_FAILED" || error.code === "OPENEMS_FORBIDDEN") {
    return new MeteringError(error.message, "METERING_UNAUTHORIZED", error.statusCode, error.details);
  }
  if (
    error.code === "OPENEMS_NOT_CONFIGURED" ||
    error.code === "OPENEMS_INVALID_CONFIG" ||
    error.code === "OPENEMS_INVALID_BACKEND_URL"
  ) {
    return new MeteringError(error.message, "METERING_CONFIGURATION", error.statusCode, error.details);
  }
  if (error.code === "DEVICE_INVALID_DATA_SOURCE") {
    return new MeteringError(error.message, "METERING_INVALID_DATA", error.statusCode, error.details);
  }
  return new MeteringError(error.message, "METERING_UNAVAILABLE", error.statusCode, error.details);
}
