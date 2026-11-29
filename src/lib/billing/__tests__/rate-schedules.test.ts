/**
 * sameSchedule (#310): whether a sent rate schedule is the stored newest
 * version already, so the routes store nothing. Tier key order does not
 * matter; a tier key on one side only, a different figure or order of
 * tiers, or a stored description does. Numeric columns are compared as
 * numbers, as PostgREST may answer them as strings.
 */
import { describe, expect, it } from "vitest";
import { sameSchedule, type SentSchedule } from "../rate-schedules";

const SENT: SentSchedule = {
  tiers: [
    { label: "Tier 1", min_kwh: 1, max_kwh: 50, rate_per_kwh: 500 },
    { label: "Tier 2", min_kwh: 51, max_kwh: null, rate_per_kwh: 800 },
  ],
  service_charge: 2000,
  tax_rate: 0.18,
};
const stored = (o: Record<string, unknown> = {}) => ({
  tiers: SENT.tiers.map((t) => ({ ...t })),
  service_charge: 2000,
  tax_rate: 0.18,
  service_charge_description: null,
  ...o,
});

describe("sameSchedule", () => {
  it("matches the same figures", () => {
    expect(sameSchedule(stored(), SENT)).toBe(true);
  });

  it("ignores the order of a tier's keys", () => {
    const reordered = SENT.tiers.map((t) => ({ rate_per_kwh: t.rate_per_kwh, max_kwh: t.max_kwh, min_kwh: t.min_kwh, label: t.label }));
    expect(sameSchedule(stored({ tiers: reordered }), SENT)).toBe(true);
  });

  it("compares numeric columns stored as strings by value", () => {
    expect(sameSchedule(stored({ service_charge: "2000.00", tax_rate: "0.1800" }), SENT)).toBe(true);
    expect(sameSchedule(stored({ service_charge: "2000.01" }), SENT)).toBe(false);
  });

  it("does not match when a label is on one side only", () => {
    const unlabelled: SentSchedule = { ...SENT, tiers: [{ min_kwh: 1, max_kwh: 50, rate_per_kwh: 500 }, SENT.tiers[1]] };
    expect(sameSchedule(stored(), unlabelled)).toBe(false);
    const storedUnlabelled = stored({ tiers: [{ min_kwh: 1, max_kwh: 50, rate_per_kwh: 500 }, { ...SENT.tiers[1] }] });
    expect(sameSchedule(storedUnlabelled, SENT)).toBe(false);
    expect(sameSchedule(storedUnlabelled, unlabelled)).toBe(true);
  });

  it("does not match a stored tier with an extra key", () => {
    expect(sameSchedule(stored({ tiers: [{ ...SENT.tiers[0], colour: "red" }, { ...SENT.tiers[1] }] }), SENT)).toBe(false);
  });

  it("does not match a different figure, tier count or tier order", () => {
    expect(sameSchedule(stored({ tax_rate: 0 }), SENT)).toBe(false);
    expect(sameSchedule(stored({ tiers: [{ ...SENT.tiers[0], rate_per_kwh: 501 }, { ...SENT.tiers[1] }] }), SENT)).toBe(false);
    expect(sameSchedule(stored({ tiers: [{ ...SENT.tiers[0] }] }), SENT)).toBe(false);
    expect(sameSchedule(stored({ tiers: [{ ...SENT.tiers[1] }, { ...SENT.tiers[0] }] }), SENT)).toBe(false);
    expect(sameSchedule(stored({ tiers: null }), SENT)).toBe(false);
    expect(sameSchedule(stored({ tiers: [null, { ...SENT.tiers[1] }] }), SENT)).toBe(false);
  });

  it("does not match a version with a service charge description, which the routes never set", () => {
    expect(sameSchedule(stored({ service_charge_description: "Meter rental" }), SENT)).toBe(false);
    expect(sameSchedule(stored({ service_charge_description: undefined }), SENT)).toBe(true);
  });
});
