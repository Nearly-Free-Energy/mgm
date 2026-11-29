/**
 * The far-above-usual check on typed readings: more than ten times the
 * smaller of the top tier's start and the tenant's largest earlier bill,
 * each used only when above zero; nothing flagged with neither.
 */
import { describe, expect, it } from "vitest";
import { FAR_ABOVE_FACTOR, farAboveUsual, topTierStart } from "../usage-check";

const TIERS = [
  { min_kwh: 1, max_kwh: 15 },
  { min_kwh: 16, max_kwh: null },
];

describe("topTierStart", () => {
  it("takes the last tier's min_kwh, else the last finite max_kwh, else none", () => {
    expect(topTierStart(TIERS)).toBe(16);
    expect(topTierStart([{ min_kwh: 0, max_kwh: 30 }, { min_kwh: 0, max_kwh: null }])).toBe(30);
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

  it("uses the smaller of the tier mark and the tenant's largest earlier bill", () => {
    expect(farAboveUsual(100, TIERS, 5)).toBe(true);
    expect(farAboveUsual(100, TIERS, 50)).toBe(false);
    expect(farAboveUsual(1234567, [{ min_kwh: 0, max_kwh: null }], 1234.567)).toBe(true);
  });

  it("flags nothing with no mark above zero, or a usage that is not a number", () => {
    expect(farAboveUsual(1_000_000, [], null)).toBe(false);
    expect(farAboveUsual(1_000_000, [{ min_kwh: 0, max_kwh: null }], 0)).toBe(false);
    expect(farAboveUsual(Number.NaN, TIERS, 10)).toBe(false);
  });
});
