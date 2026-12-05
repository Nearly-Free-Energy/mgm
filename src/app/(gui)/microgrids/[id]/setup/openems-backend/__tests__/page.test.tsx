// Setup > OpenEMS Backend — server component test for its in-page path.
//
// #238: the page drew the Edges list's path (EDGE · Edges) although it is the
// microgrid's connection, not an edge page. It now ends at the microgrid.

import { describe, it, expect, vi } from "vitest";

vi.mock("@/lib/gui/host/server/tenant-pages", () => ({ keepTenantOnlyToTenantPages: async () => {} }));
vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("NEXT_NOT_FOUND");
  },
}));
vi.mock("@/lib/auth/access", () => ({ currentUserCanAccessMicrogrid: vi.fn().mockResolvedValue(true) }));
vi.mock("@/lib/plugins/state", () => ({ isMeteringEnabled: vi.fn().mockResolvedValue(true) }));
vi.mock("@/lib/openems/config", () => ({ getEmsSecretForMicrogrid: vi.fn().mockResolvedValue(null) }));
vi.mock("@/lib/hierarchy", () => ({ getHierarchyLevels: vi.fn().mockResolvedValue([]) }));
vi.mock("@/components/ui/hierarchy-nav", () => ({ HierarchyNav: () => null }));
vi.mock("../openems-backend-shell", () => ({ OpenemsBackendShell: () => null }));

const MICROGRID = {
  id: "mg-1",
  name: "Kasana East",
  ems_type: null,
  ems_backend_url: null,
  ems_aws_region: null,
  ems_aws_access_key_id: null,
  ems_basic_auth_username: null,
  ems_known_edge_ids: [],
  ems_last_discover_at: null,
  ems_last_discover_status: null,
  ems_last_discover_error: null,
  ems_last_discover_count: null,
};

// Every query chain answers the microgrid row to maybeSingle, and a zero count otherwise.
function query(): Record<string, unknown> {
  return new Proxy({} as Record<string, unknown>, {
    get(_target, prop) {
      if (prop === "maybeSingle") return () => Promise.resolve({ data: MICROGRID, error: null });
      if (prop === "then") {
        return (resolve: (value: unknown) => unknown) => Promise.resolve({ data: [], count: 0, error: null }).then(resolve);
      }
      return () => query();
    },
  });
}

vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({ from: () => query(), rpc: async () => ({ data: [], error: null }) }),
}));

import OpenemsBackendPage from "../page";
import { getHierarchyLevels } from "@/lib/hierarchy";

describe("OpenemsBackendPage", () => {
  it("ends its in-page path at the microgrid, not at the Edges list (#238)", async () => {
    await OpenemsBackendPage({ params: Promise.resolve({ id: "mg-1" }) });
    expect(getHierarchyLevels).toHaveBeenCalledWith(expect.anything(), { kind: "microgrid", microgridId: "mg-1" });
  });
});
