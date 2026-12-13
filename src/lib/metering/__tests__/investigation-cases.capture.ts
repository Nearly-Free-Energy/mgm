/**
 * How an investigation case is rebuilt from its pins, shared by the
 * regeneration test (investigation-cases.test.ts) and the investigator's
 * tests (src/lib/operations/investigator/__tests__): the stubs below stand in
 * for the installation docs/investigation-cases.md §1 describes, which
 * supabase/scripts/seed-investigation-cases.sql writes. Each restates §1 or
 * another file, and says which. The seed's static test
 * (fixture/__tests__/seed-investigation-cases.test.ts) compares the seed with
 * `case-ids.ts` and `CASE_VARIANTS`, which these stubs read, so the devices
 * here and the seeded ones come from one list.
 *
 * A test that captures a case fakes the clock at `CASE_NOW` first (only
 * `Date`, as the regeneration test does).
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { validateTimezone } from "@/lib/validation/timezone";
import { MeteringCapability } from "../capability";
import { FixtureMeteringProvider } from "../fixture-provider";
import { MeteringRegistry } from "../registry";
import type { ManagedDevice, MeteringRepository, MeteringScope } from "../repository";
import type { SiteDayCapture, SiteDayWindow } from "../site-day-evidence";
import {
  CASE_DEVICES,
  CASE_ORG_A,
  CASE_ORG_B,
  CASE_COMMUNITY_A,
  CASE_COMMUNITY_B,
  caseDeviceId,
  caseEdgeId,
  caseMicrogridId,
} from "../fixture/case-ids";
import { syntheticSupports } from "../fixture/plugin";
import { generateSiteSamples } from "../fixture/site-samples";
import { MeteringProviderFactories } from "@/lib/runtime/services";
import { CASE_VARIANTS, type InvestigationCase } from "./investigation-cases.pins";

/** After every pinned date, so each is a finished day in its zone. */
export const CASE_NOW = new Date("2026-11-25T00:00:00Z");

/** The microgrid number (hexadecimal) a case microgrid's UUID ends in. */
function microgridNumber(microgridId: string): string | null {
  const nn = microgridId.slice(-2);
  return CASE_VARIANTS[nn] && caseMicrogridId(nn) === microgridId ? nn : null;
}

const orgOf = (nn: string) => (CASE_VARIANTS[nn].org === "B" ? CASE_ORG_B : CASE_ORG_A);

/**
 * The microgrid's devices as `getManagedDevices` would map §1's rows: every
 * device on the microgrid's synthetic edge, and a legacy row's NULL
 * component id read as "" (infrastructure/supabase-repository.ts, the
 * `openems_component_id ?? ""` mapping). If that mapping changes, revisit.
 * A device on any other edge would be refused by `FixtureMeteringProvider`
 * with METERING_INVALID_DATA 400, which is not what any case expects.
 */
function managedDevices(nn: string): ManagedDevice[] {
  const variant = CASE_VARIANTS[nn];
  return CASE_DEVICES.filter((d) => !variant.omit.includes(d.dd)).map((d) => ({
    id: caseDeviceId(nn, d.dd),
    name: `Device ${d.dd}`,
    edgeId: `edge-${nn}`,
    deviceType: d.type,
    edgeOpenemsId: caseEdgeId(nn),
    componentId: variant.legacy.includes(d.dd) ? "" : d.componentId,
  }));
}

/**
 * The tenant-linked meters on any pinned date. Restates
 * `getHouseMeterIds` (infrastructure/supabase-repository.ts): links whose
 * role is in `HOUSE_METER_ROLES` and whose period contains the day. §1
 * "Devices" links devices 11 to 13 as primary consumption meters from
 * 2026-01-01, open-ended, so every pinned date has all three. If the role
 * filter or §1's links change, revisit.
 */
function houseMeterIds(nn: string): string[] {
  const variant = CASE_VARIANTS[nn];
  return CASE_DEVICES.filter((d) => d.tenantLinked && !variant.omit.includes(d.dd)).map((d) =>
    caseDeviceId(nn, d.dd)
  );
}

function stubRepository(): MeteringRepository {
  const unused = () => {
    throw new Error("Not used by a site day read");
  };
  return {
    getAuthenticatedUserId: async () => "investigations-manager",
    getUserRoles: async () => [],
    // §1's plugin states, which the seed writes: metering is on in
    // organization A and off in B, so the capability's own `requirePlugin`
    // (capability.ts) refuses C14. If §1's states change, revisit.
    isPluginEnabled: async (organizationId) => organizationId !== CASE_ORG_B,
    // §1's ownership: 0a is organization B's, every other microgrid A's.
    // Without it every read is the capability's scope mismatch (403), since
    // a case's scope is its microgrid's organization.
    getMicrogridOrganization: async (microgridId) => {
      const nn = microgridNumber(microgridId);
      if (!nn) return null;
      const orgId = orgOf(nn);
      return {
        microgridId,
        communityId: orgId === CASE_ORG_B ? CASE_COMMUNITY_B : CASE_COMMUNITY_A,
        orgId,
      };
    },
    getTenantOrganization: unused,
    getDeviceOrganization: unused,
    getStoredConnection: unused,
    // The zone as stored, unvalidated, as the repository returns it: 06's
    // `Not/AZone` reaches the capability, which falls back to UTC (C10). If
    // the repository starts validating zones, revisit.
    getMicrogridTimezone: async (microgridId) => {
      const nn = microgridNumber(microgridId);
      return nn ? CASE_VARIANTS[nn].zone : null;
    },
    getManagedDevices: async (microgridId) => {
      const nn = microgridNumber(microgridId);
      return nn ? managedDevices(nn) : [];
    },
    getHouseMeterIds: async (microgridId) => {
      const nn = microgridNumber(microgridId);
      return nn ? houseMeterIds(nn) : [];
    },
    getMicrogridEdges: unused,
    getKnownEdgeIds: unused,
    getAssignmentLinks: unused,
    insertMeterReading: unused,
    findMeterReadingAt: unused,
  };
}

/**
 * A client whose `edges` read answers as `syntheticSupports` reads it
 * (fixture/plugin.ts: `from("edges").select("openems_edge_id")
 * .eq("microgrid_id", id)`): the microgrid's synthetic edge and any extra
 * edge of its variant. If that query changes, revisit.
 */
function edgesClient(): SupabaseClient {
  return {
    from: (table: string) => {
      if (table !== "edges") throw new Error(`Unexpected table ${table}`);
      return {
        select: () => ({
          eq: async (_column: string, microgridId: string) => {
            const nn = microgridNumber(microgridId);
            const ids = nn ? [caseEdgeId(nn), ...CASE_VARIANTS[nn].extraEdges] : [];
            return { data: ids.map((openems_edge_id) => ({ openems_edge_id })), error: null };
          },
        }),
      };
    },
  } as unknown as SupabaseClient;
}

/**
 * One capability per case, wired as compose.ts wires it: provider selection
 * is the root registry's `select` with the request's client, here a
 * `MeteringProviderFactories` holding the OpenEMS fallback and the synthetic
 * provider with its real `syntheticSupports`, as the platform plugins
 * register them (providers-plugin.ts, fixture/plugin.ts). If compose.ts
 * stops binding `meteringProviders.select`, revisit.
 */
export function capabilityFor(c: InvestigationCase): MeteringCapability {
  const client = edgesClient();
  const factories = new MeteringProviderFactories();
  factories.register(
    "openems",
    () => {
      throw new Error("No case is read from OpenEMS");
    },
    { fallback: true }
  );
  const synthetic = () =>
    new FixtureMeteringProvider([], { siteSamples: (request) => generateSiteSamples(request) });
  factories.register("synthetic", synthetic, { supports: syntheticSupports });

  const registry = new MeteringRegistry();
  registry.register("synthetic", synthetic());
  const scope: MeteringScope = {
    organizationId: orgOf(c.microgrid),
    userId: "investigations-manager",
    roles: [],
  };
  return new MeteringCapability(
    stubRepository(),
    scope,
    registry,
    {
      testStored: async () => ({ ok: true, edgeCount: 0, edges: [] }),
      testCandidate: async () => ({ ok: true, edgeCount: 0, edges: [] }),
      discover: async () => [],
    },
    () => true,
    (microgridId) => factories.select(client, microgridId)
  );
}

/**
 * The window creation would have recorded for the case's operation
 * (evidence §3 O2): its date, in the microgrid's stored zone when valid,
 * else UTC as a fallback. It stands in for the operation's window, which
 * A2-11's step passes; if creation's zone rule changes, revisit.
 */
export function RECORDED_WINDOW(c: InvestigationCase): SiteDayWindow {
  const zone = CASE_VARIANTS[c.microgrid].zone;
  return validateTimezone(zone)
    ? { date: c.date, tz: "UTC", zone: "fallback" }
    : { date: c.date, tz: zone, zone: "microgrid" };
}

/** The case's capture, as the operations step would store it: its read through `captureSiteDay`, in the window creation would record. */
export async function captureCase(c: InvestigationCase): Promise<SiteDayCapture> {
  return capabilityFor(c).captureSiteDay(
    { microgrid_id: caseMicrogridId(c.microgrid), date: c.date },
    RECORDED_WINDOW(c)
  );
}
