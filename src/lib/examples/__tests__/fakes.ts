/**
 * Stand-ins for the database in the example's tests. Each fake client
 * answers the three reads the runtime makes through a caller's client the
 * way the database would for one signed-in person: who they are
 * (`auth.getUser`), their role rows (`user_roles`) and whether a plugin is
 * on for an organization (`mgm_plugin_enabled_for_org`). It also answers the
 * two reads the example's capability makes to find a microgrid's
 * organization (`microgrids`, then `communities`), with only the microgrids
 * the person can see, each in its real organization. Everything that reads
 * them is MGM's real code or the example's.
 */
import { vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";

export const ORG_A = "550e8400-e29b-41d4-a716-44665544000a";
export const ORG_B = "550e8400-e29b-41d4-a716-44665544000b";
export const MICROGRID_A = "550e8400-e29b-41d4-a716-4466554400a1";
export const MICROGRID_B = "550e8400-e29b-41d4-a716-4466554400b1";

const COMMUNITY_A = "550e8400-e29b-41d4-a716-4466554400ac";
const COMMUNITY_B = "550e8400-e29b-41d4-a716-4466554400bc";
/** Where each microgrid really is, whoever asks. */
const PLACES = [
  { microgridId: MICROGRID_A, communityId: COMMUNITY_A, organizationId: ORG_A },
  { microgridId: MICROGRID_B, communityId: COMMUNITY_B, organizationId: ORG_B },
] as const;

export type FakePerson = {
  /** Null: nobody is signed in. */
  userId: string | null;
  /** The organization this person manages. */
  organizationId: string;
  /** The microgrids row-level security would show this person. */
  microgrids: readonly string[];
  /** What the plugin-state read answers; "unreadable" makes it fail. */
  pluginState?: boolean | "unreadable";
};

export type FakeClient = SupabaseClient & {
  person: FakePerson;
  rpc: ReturnType<typeof vi.fn>;
};

export function fakeClient(person: FakePerson): FakeClient {
  const roles = person.userId
    ? [{ user_id: person.userId, role: "org_manager", scope_type: "org", scope_id: person.organizationId }]
    : [];
  const client = {
    person,
    auth: {
      getUser: async () => ({ data: { user: person.userId ? { id: person.userId } : null }, error: null }),
    },
    from: (table: string) => {
      if (table === "user_roles") {
        return { select: () => ({ eq: () => ({ returns: async () => ({ data: roles, error: null }) }) }) };
      }
      // Row-level security, stood in for: a row is there only for a microgrid the person can see.
      const visible = PLACES.filter((place) => person.microgrids.includes(place.microgridId));
      const row = (data: object | undefined) => ({ maybeSingle: async () => ({ data: data ?? null, error: null }) });
      if (table === "microgrids") {
        return {
          select: () => ({
            eq: (_column: string, id: string) => {
              const place = visible.find((candidate) => candidate.microgridId === id);
              return row(place && { id: place.microgridId, community_id: place.communityId });
            },
          }),
        };
      }
      if (table === "communities") {
        return {
          select: () => ({
            eq: (_column: string, id: string) => {
              const place = visible.find((candidate) => candidate.communityId === id);
              return row(place && { id: place.communityId, org_id: place.organizationId });
            },
          }),
        };
      }
      throw new Error(`The fake client has no table ${table}`);
    },
    rpc: vi.fn(async (name: string) => {
      if (name !== "mgm_plugin_enabled_for_org") throw new Error(`The fake client has no function ${name}`);
      const state = person.pluginState ?? true;
      return state === "unreadable" ? { data: null, error: { message: "down" } } : { data: state, error: null };
    }),
  };
  return client as unknown as FakeClient;
}

/** The selector the tests register the flat-rate source with: it serves the microgrids the caller can see. */
export async function servesVisibleMicrogrids(supabase: SupabaseClient, microgridId: string): Promise<boolean> {
  return (supabase as FakeClient).person.microgrids.includes(microgridId);
}

export function readRequest(microgridId: string, deviceIds: readonly string[] = ["meter-1", "meter-2"]) {
  return {
    microgridId,
    devices: deviceIds.map((id) => ({ id, edgeOpenemsId: "edge0", componentId: "meter0" })),
    startDate: "2026-09-01",
    endDate: "2026-09-30",
    timezone: "Africa/Kampala",
  };
}
