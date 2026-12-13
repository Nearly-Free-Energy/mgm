/**
 * The flat-rate metering source of the plugin tutorial (docs/build/tutorial.md).
 *
 * It answers the same energy for every meter on every day, so its tests need
 * no backend. It is an example: nothing loads it into the runtime root
 * (PLATFORM_PLUGINS in src/lib/runtime/root.ts), and no installation reads a
 * meter through it. If it is ever added there, revisit this comment and the
 * tutorial, which both say it is not.
 *
 * A domain file: it imports no Cordis (ADR-001 condition 1), which
 * __tests__/lifecycle.test.ts checks.
 */
import type { DeviceReading } from "@/lib/adapters/types";
import { MeteringError } from "@/lib/metering/errors";
import type { MeteringProvider, MeteringReadRequest } from "@/lib/metering/types";

/** The name the source registers under in the metering provider registry. */
export const FLAT_RATE_PROVIDER = "example-flat-rate";

const DATE_KEY = /^\d{4}-\d{2}-\d{2}$/;
const DAY_MS = 24 * 60 * 60 * 1000;

/** The whole days from `startDate` to `endDate`, both counted. */
export function wholeDays(startDate: string, endDate: string): number {
  if (!DATE_KEY.test(startDate) || !DATE_KEY.test(endDate)) {
    throw new MeteringError("A reading's dates are written YYYY-MM-DD", "METERING_INVALID_DATA", 400);
  }
  const start = Date.parse(`${startDate}T00:00:00Z`);
  const end = Date.parse(`${endDate}T00:00:00Z`);
  if (Number.isNaN(start) || Number.isNaN(end) || end < start) {
    throw new MeteringError("A reading's end date is on or after its start date", "METERING_INVALID_DATA", 400);
  }
  return Math.round((end - start) / DAY_MS) + 1;
}

export class FlatRateMeteringProvider implements MeteringProvider {
  /** Its figures are generated, not measured, so a view can label them. */
  readonly synthetic = true as const;

  constructor(private readonly kwhPerDay: number) {
    if (!Number.isFinite(kwhPerDay) || kwhPerDay < 0) {
      throw new Error("The flat-rate source needs a daily energy of zero or more");
    }
  }

  async getReadings(request: MeteringReadRequest): Promise<DeviceReading[]> {
    const days = wholeDays(request.startDate, request.endDate);
    return request.devices.map((device) => ({
      deviceId: device.id,
      usageKwh: days * this.kwhPerDay,
      startDate: request.startDate,
      endDate: request.endDate,
    }));
  }
}
