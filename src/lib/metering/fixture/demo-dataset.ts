/**
 * demo-dataset.ts — the synthetic billing demonstration dataset (OSS 14,
 * ADR-005): eight neutral tenants, each with one consumption meter on one
 * synthetic edge. Pure data, no server imports.
 *
 * Everything here is invented. The edge id carries the reserved
 * `SYNTHETIC-EDGE-` prefix, so the fixture provider serves it and never a real
 * meter; the meters carry `SYNTHETIC-METER-` component ids, which is how
 * demo-readings.ts finds each meter's profile.
 * `supabase/scripts/load-synthetic-demo.sql` creates exactly these rows, and
 * `__tests__/demo-dataset.test.ts` fails when the two differ.
 */
import { SYNTHETIC_EDGE_ID_PREFIX } from "../fixture-provider";

/** The demonstration edge's `openems_edge_id`. */
export const DEMO_EDGE_ID = `${SYNTHETIC_EDGE_ID_PREFIX}DEMO-001`;
export const DEMO_COMPONENT_PREFIX = "SYNTHETIC-METER-";

/** The month the demonstration's expected figures are given for (docs/setup.md). */
export const DEMO_PERIOD = {
  startDate: "2026-09-01",
  endDate: "2026-09-30",
  timezone: "Africa/Kampala",
} as const;

/**
 * - `low` / `typical` / `high`: complete data, different daily usage bands.
 * - `interior-gap`: days with no reading in the middle of the month. The
 *   meter is a cumulative register, so the month's usage is still known.
 * - `boundary-gap`: no reading on the closing day. The month's usage cannot
 *   be established; it is null, never zero.
 * - `no-data`: the meter never reported. Null, never zero.
 */
export type DemoProfile =
  | "low"
  | "typical"
  | "high"
  | "interior-gap"
  | "boundary-gap"
  | "no-data";

export type DemoMeter = {
  componentId: string;
  tenantName: string;
  unitLabel: string;
  profile: DemoProfile;
};

const PROFILES: readonly DemoProfile[] = [
  "low",
  "typical",
  "typical",
  "high",
  "typical",
  "interior-gap",
  "boundary-gap",
  "no-data",
];

export const DEMO_METERS: readonly DemoMeter[] = PROFILES.map((profile, index) => {
  const n = String(index + 1).padStart(3, "0");
  return {
    componentId: `${DEMO_COMPONENT_PREFIX}${n}`,
    tenantName: `Synthetic Tenant ${n}`,
    unitLabel: `SYN-${n}`,
    profile,
  };
});

/** Days (inclusive) without a reading for the `interior-gap` meter. */
export const INTERIOR_GAP = { from: "2026-09-10", to: "2026-09-12" } as const;
/** The one day without a reading for the `boundary-gap` meter. */
export const BOUNDARY_GAP_DAY = "2026-09-30";

export function findDemoMeter(componentId: string): DemoMeter | undefined {
  return DEMO_METERS.find((meter) => meter.componentId === componentId);
}
