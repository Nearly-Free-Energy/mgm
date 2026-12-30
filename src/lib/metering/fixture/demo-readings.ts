/**
 * demo-readings.ts — deterministic billing readings for the demonstration
 * meters (demo-dataset.ts), for the fixture provider's `getReadings`
 * (OSS 14, ADR-005).
 *
 * Pure functions of (seed, meter, day): no I/O and no clock of their own, so
 * the same inputs give the same figures on any machine and docs/setup.md can
 * state the expected September usage. The caller passes the time, which only
 * decides whether a period has ended. Missing data is `null`, never zero.
 *
 * Not meter-energy.ts: that generator keys a day on the microgrid's and the
 * device's UUIDs, which the loader does not pin, so its figures could not be
 * stated in the guide; and it has no meters that are missing by design. The
 * two do not add up to each other: a demonstration tenant's usage view and
 * its bill show different generated figures.
 */
import type { DeviceReading } from "@/lib/adapters/types";
import { addDaysToDateKey, startOfDayInZone } from "@/lib/timezone/day-key";
import { MeteringError } from "../errors";
import type { MeteringReadRequest } from "../types";
import {
  BOUNDARY_GAP_DAY,
  DEMO_COMPONENT_PREFIX,
  INTERIOR_GAP,
  findDemoMeter,
  type DemoMeter,
  type DemoProfile,
} from "./demo-dataset";
import { fnv1a, mulberry32 } from "./random";

/**
 * Changing the seed, or the generator, changes a demonstration bill when its
 * period is still a draft and is generated again. A closed period refuses
 * that, and its bills keep the figures they were closed with.
 */
export const DEMO_READINGS_SEED = "mgm-synthetic-demo-v1";
export const MAX_DEMO_DAYS = 366;

/** Daily usage band per profile, in kWh. */
export const DAILY_KWH_RANGE: Record<DemoProfile, readonly [number, number]> = {
  low: [0.3, 1.2],
  typical: [1.0, 3.5],
  high: [3.0, 8.0],
  "interior-gap": [1.0, 3.5],
  "boundary-gap": [1.0, 3.5],
  "no-data": [1.0, 3.5],
};

const WEEKEND_FACTOR = 1.15;
const DAY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

function invalid(message: string, details?: unknown): MeteringError {
  return new MeteringError(message, "METERING_INVALID_DATA", 400, details);
}

function parseDay(day: string): Date {
  const match = DAY_RE.exec(day);
  if (!match) throw invalid(`Invalid date "${day}"; expected YYYY-MM-DD`);
  const [y, m, d] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const date = new Date(Date.UTC(y, m - 1, d));
  if (date.getUTCFullYear() !== y || date.getUTCMonth() !== m - 1 || date.getUTCDate() !== d) {
    throw invalid(`Invalid calendar date "${day}"`);
  }
  return date;
}

/** Every YYYY-MM-DD from `startDate` to `endDate`, inclusive. */
export function daysInRange(startDate: string, endDate: string): string[] {
  const start = parseDay(startDate);
  const end = parseDay(endDate);
  if (end < start) throw invalid("Period end is before period start", { startDate, endDate });
  const days: string[] = [];
  for (const d = new Date(start); d <= end; d.setUTCDate(d.getUTCDate() + 1)) {
    if (days.length >= MAX_DEMO_DAYS) {
      throw invalid(`Synthetic readings cover at most ${MAX_DEMO_DAYS} days`);
    }
    days.push(d.toISOString().slice(0, 10));
  }
  return days;
}

/** True when the meter has no reading on this day. */
export function readingMissing(meter: DemoMeter, day: string): boolean {
  switch (meter.profile) {
    case "no-data":
      return true;
    case "interior-gap":
      return day >= INTERIOR_GAP.from && day <= INTERIOR_GAP.to;
    case "boundary-gap":
      return day === BOUNDARY_GAP_DAY;
    default:
      return false;
  }
}

/**
 * One day's consumption in integer watt-hours (so sums never drift), for a
 * day the meter reported. Independent of every other day.
 */
export function dailyUsageWh(seed: string, meter: DemoMeter, day: string): number {
  const date = parseDay(day);
  const [min, max] = DAILY_KWH_RANGE[meter.profile];
  const next = mulberry32(fnv1a(`${seed}|${meter.componentId}|${day}`));
  const weekend = date.getUTCDay() === 0 || date.getUTCDay() === 6;
  const kwh = (min + (max - min) * next()) * (weekend ? WEEKEND_FACTOR : 1);
  return Math.round(kwh * 1000);
}

export type DemoPeriodUsage = {
  /** kWh over the inclusive window, or null when it cannot be established. */
  usageKwh: number | null;
  /** Days without a reading inside the window (informational). */
  missingDays: string[];
};

/**
 * Period consumption as a cumulative register would show it: usage between
 * the opening and closing reading. If either boundary day has no reading the
 * result is null (not zero, not an estimate). Interior gaps do not hide
 * consumption, because the register keeps counting through them; this is the
 * boundary rule of openems-provider.ts's complete-period check.
 */
export function periodUsage(
  seed: string,
  meter: DemoMeter,
  startDate: string,
  endDate: string
): DemoPeriodUsage {
  const days = daysInRange(startDate, endDate);
  const missingDays = days.filter((day) => readingMissing(meter, day));
  if (readingMissing(meter, days[0]) || readingMissing(meter, days[days.length - 1])) {
    return { usageKwh: null, missingDays };
  }
  const wh = days.reduce((sum, day) => sum + dailyUsageWh(seed, meter, day), 0);
  return { usageKwh: wh / 1000, missingDays };
}

/** Whether `day`, a local day in `timezone`, is over at `nowMs`. */
export function dayHasEnded(day: string, timezone: string, nowMs: number): boolean {
  return nowMs >= startOfDayInZone(addDaysToDateKey(day, 1), timezone).getTime();
}

export type DemoReadingsOptions = {
  /** The time the readings are asked for at. */
  nowMs: number;
  seed?: string;
};

/**
 * Billing readings for `request`, one per device. Every device must be a
 * demonstration meter (a `SYNTHETIC-METER-` component id from
 * demo-dataset.ts); any other device is refused with 400, so a synthetic edge
 * that is not the loader's has no readings rather than zero ones. The caller
 * (FixtureMeteringProvider) has already refused devices on real edges.
 *
 * A period whose last day has not ended at `nowMs`, in the request's
 * timezone, has no closing reading yet, so every meter's usage is null, as
 * the OpenEMS provider's complete-period check gives for one. That holds
 * whether or not the request sets `requireCompletePeriod`: a generated
 * figure never covers a day that has not happened.
 */
export function generateDemoReadings(
  request: MeteringReadRequest,
  { nowMs, seed = DEMO_READINGS_SEED }: DemoReadingsOptions
): DeviceReading[] {
  // Refuses a malformed or impossible window before the clock is asked.
  daysInRange(request.startDate, request.endDate);
  const ended = dayHasEnded(request.endDate, request.timezone, nowMs);
  return request.devices.map((device) => {
    const meter = findDemoMeter(device.componentId);
    if (!meter) {
      throw invalid(
        `Synthetic billing readings are generated only for the demonstration meters (${DEMO_COMPONENT_PREFIX}*)`,
        { deviceId: device.id, microgridId: request.microgridId }
      );
    }
    return {
      deviceId: device.id,
      usageKwh: ended ? periodUsage(seed, meter, request.startDate, request.endDate).usageKwh : null,
      startDate: request.startDate,
      endDate: request.endDate,
    };
  });
}
