/**
 * The tutorial's request-scoped capability (docs/build/tutorial.md): the
 * energy a set of meters used over a period, read from whichever metering
 * source serves the microgrid.
 *
 * A domain file: it imports no Cordis (ADR-001 condition 1), which
 * __tests__/lifecycle.test.ts checks.
 */
import type { MeteringProvider, MeteringReadRequest } from "@/lib/metering/types";

export type UsageEstimateScope = {
  organizationId: string;
  userId: string;
};

export type UsageTotal = {
  /** Null when any meter has no reading: a missing reading is never counted as zero. */
  totalKwh: number | null;
  meters: number;
};

export class UsageEstimate {
  private asked = 0;

  constructor(
    readonly scope: UsageEstimateScope,
    private readonly provider: MeteringProvider,
    private readonly isActive: () => boolean,
    /** The organization a microgrid belongs to, or null when the caller cannot see it. */
    private readonly organizationOf: (microgridId: string) => Promise<string | null>
  ) {}

  /** How many totals this request has asked for. One request's count, never another's. */
  get requests(): number {
    return this.asked;
  }

  async total(request: MeteringReadRequest): Promise<UsageTotal> {
    if (!this.isActive()) throw new Error("The request this usage estimate was made for has ended");
    this.asked += 1;
    // The scope's organization is the one access and the gate were checked
    // for. A microgrid of any other organization is refused before a source
    // is asked, in the same words as one the caller cannot see.
    if ((await this.organizationOf(request.microgridId)) !== this.scope.organizationId) {
      throw new Error("This microgrid is not in the organization this request was made for");
    }
    const readings = await this.provider.getReadings(request);
    const missing = readings.some((reading) => reading.usageKwh === null);
    return {
      totalKwh: missing ? null : readings.reduce((sum, reading) => sum + (reading.usageKwh ?? 0), 0),
      meters: readings.length,
    };
  }
}
