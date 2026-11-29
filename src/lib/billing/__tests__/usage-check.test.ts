/**
 * The far-above-usual check on typed readings: more than ten times the
 * tenant's largest earlier bill when there is one above zero, else the top
 * tier's start; nothing flagged with neither.
 */
import { describe, expect, it } from "vitest";
import { FAR_ABOVE_FACTOR, farAboveUsual, topTierStart, usageDigest } from "../usage-check";

const TIERS = [
  { min_kwh: 1, max_kwh: 15 },
  { min_kwh: 16, max_kwh: null },
];

describe("topTierStart", () => {
  it("takes the largest min_kwh, else the largest finite max_kwh, else none", () => {
    expect(topTierStart(TIERS)).toBe(16);
    expect(topTierStart([...TIERS].reverse())).toBe(16);
    expect(topTierStart([{ min_kwh: "16", max_kwh: null }, { min_kwh: "1", max_kwh: "15" }])).toBe(16);
    expect(topTierStart([{ min_kwh: 0, max_kwh: 30 }, { min_kwh: 0, max_kwh: null }])).toBe(30);
    expect(topTierStart([{ min_kwh: "x", max_kwh: "y" }])).toBeNull();
    expect(topTierStart([{ min_kwh: 0, max_kwh: null }])).toBeNull();
    expect(topTierStart([])).toBeNull();
  });
});

describe("farAboveUsual", () => {
  it("flags usage more than ten times the top tier's start", () => {
    expect(FAR_ABOVE_FACTOR).toBe(10);
    expect(farAboveUsual(160, TIERS, null)).toBe(false);
    expect(farAboveUsual(160.001, TIERS, null)).toBe(true);
  });

  it("uses the tenant's largest earlier bill when there is one, and the tier mark only without it", () => {
    expect(farAboveUsual(100, TIERS, 5)).toBe(true);
    expect(farAboveUsual(100, TIERS, 50)).toBe(false);
    // A shop that always uses far more than the top tier's start is not warned on every bill.
    expect(farAboveUsual(320, TIERS, 300)).toBe(false);
    expect(farAboveUsual(1234567, TIERS, 1234.567)).toBe(true);
    // An earlier bill of zero is no mark: the tier's is used.
    expect(farAboveUsual(200, TIERS, 0)).toBe(true);
  });

  it("flags nothing with no mark above zero, or a usage that is not a number", () => {
    expect(farAboveUsual(1_000_000, [], null)).toBe(false);
    expect(farAboveUsual(1_000_000, [{ min_kwh: 0, max_kwh: null }], 0)).toBe(false);
    expect(farAboveUsual(Number.NaN, TIERS, 10)).toBe(false);
  });
});

describe("usageDigest", () => {
  const ids = { periodId: "p1", tenantId: "t1" };
  it("is the same for the same period, tenant and usage to 3 places, and differs otherwise", () => {
    expect(usageDigest(ids, 2000)).toMatch(/^v1:[0-9a-f]{64}$/);
    expect(usageDigest(ids, 2000)).toBe(usageDigest(ids, 2000.0004));
    expect(usageDigest(ids, 2000)).not.toBe(usageDigest(ids, 2000.001));
    expect(usageDigest(ids, 2000)).not.toBe(usageDigest({ ...ids, tenantId: "t2" }, 2000));
    expect(usageDigest(ids, 2000)).not.toBe(usageDigest({ ...ids, periodId: "p2" }, 2000));
  });
});
