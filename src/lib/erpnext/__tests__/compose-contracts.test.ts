/**
 * The ERPNext composers hand the pages billing's and community management's
 * contracts and nothing else of theirs (RFC #494 § 3.2): composeErpnextReader
 * the three reads a page makes, composeErpnext the microgrids alone, each
 * bound to the organization and the person's own client, from a scope into
 * which those plugins load with `contractsOnly`, and gone with the scope.
 * Neither asks billing's or community management's gate.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const ORG = "550e8400-e29b-41d4-a716-446655440000";
const OTHER = "550e8400-e29b-41d4-a716-446655440009";

const seen = vi.hoisted(() => ({ loaded: [] as { name: string; config: unknown }[], services: [] as string[] }));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/auth/access", () => ({
  getCurrentUserRoles: async () => [{ user_id: "user-1", role: "org_manager", scope_type: "org", scope_id: ORG }],
}));
// Wrapped, not replaced: the spy records what each composer loads into its scope.
vi.mock("@/lib/runtime/scope", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/runtime/scope")>();
  return {
    ...actual,
    openOrganizationScope: vi.fn(async (...args: Parameters<typeof actual.openOrganizationScope>) => {
      const scope = await actual.openOrganizationScope(...args);
      const load = scope.load.bind(scope);
      scope.load = (async (plugin: { name: string }, config?: unknown) => {
        seen.loaded.push({ name: plugin.name, config });
        return load(plugin as never, config as never);
      }) as typeof scope.load;
      return scope;
    }),
  };
});

import { resetMgmRuntimeForTests } from "@/lib/runtime/root";
import { composeErpnext, composeErpnextReader } from "../compose";

type Query = { table: string; filters: [string, unknown][]; selected: string };

/** A client whose plugin-state read says on, and whose table reads record their filters and answer `rows`. */
function client(rows: Record<string, unknown[]>, counts: Record<string, number> = {}) {
  const queries: Query[] = [];
  const from = (table: string) => {
    const query: Query = { table, filters: [], selected: "" };
    queries.push(query);
    const builder: Record<string, unknown> = {};
    const chain = (method: string) => (...args: unknown[]) => {
      if (method === "select") query.selected = String(args[0]);
      if (method === "eq" || method === "in") query.filters.push([String(args[0]), args[1]]);
      return builder;
    };
    for (const method of ["select", "eq", "in", "order", "limit", "gte", "gt"]) builder[method] = chain(method);
    builder.then = (resolve: (value: unknown) => unknown) =>
      resolve({ data: rows[table] ?? [], error: null, count: counts[table] ?? null });
    return builder;
  };
  return {
    queries,
    supabase: {
      auth: { getUser: async () => ({ data: { user: { id: "user-1" } } }) },
      rpc: async () => ({ data: true, error: null }),
      from,
    } as never,
  };
}

beforeEach(() => {
  seen.loaded.length = 0;
});

afterEach(async () => {
  await resetMgmRuntimeForTests();
});

describe("composeErpnextReader's contracts", () => {
  it("loads billing and community management for their contracts alone and hands on the page's three reads", async () => {
    const fake = client(
      {
        tenants: [{ id: "t1", microgrid_id: "m1", display_name: "Example Tenant", customer_type: null, tax_id: null, microgrids: { communities: { org_id: ORG } } }],
        microgrids: [{ id: "m1", name: "Hillside", communities: { org_id: ORG } }],
      },
      { microgrids: 1 }
    );
    const composed = await composeErpnextReader({ supabase: fake.supabase, organizationId: ORG });
    expect(composed.ok).toBe(true);
    if (!composed.ok) return;
    const { contracts } = composed.data;
    try {
      expect(seen.loaded).toEqual([
        { name: "community-management", config: { contractsOnly: true } },
        { name: "billing", config: { contractsOnly: true } },
      ]);
      expect(Object.keys(contracts).sort()).toEqual(["customerAccounts", "issuedInvoices", "organizationMicrogrids"]);
      expect(Object.keys(contracts.issuedInvoices)).toEqual(["get"]);
      expect(Object.keys(contracts.customerAccounts)).toEqual(["get"]);
      expect(Object.keys(contracts.organizationMicrogrids)).toEqual(["list"]);

      expect(await contracts.customerAccounts.get(["t1"])).toEqual([
        { tenantId: "t1", microgridId: "m1", name: "Example Tenant", customerType: "residential", taxId: null },
      ]);
      expect(await contracts.organizationMicrogrids.list({ limit: 1 })).toEqual({ microgrids: [{ id: "m1", name: "Hillside" }], total: 1 });
      // Each filtered to the organization in its query, and no contact details read.
      const tenants = fake.queries.find((q) => q.table === "tenants")!;
      expect(tenants.filters).toContainEqual(["microgrids.communities.org_id", ORG]);
      expect(tenants.selected).not.toMatch(/primary_email|primary_phone/);
      expect(fake.queries.find((q) => q.table === "microgrids")!.filters).toContainEqual(["communities.org_id", ORG]);
      // No gate of billing's or community management's was asked: their composers would refuse while off.
    } finally {
      await composed.data.dispose();
    }
    await expect(contracts.organizationMicrogrids.list({ limit: 1 })).rejects.toThrow("scope has ended");
    await expect(contracts.issuedInvoices.get(["b1"])).rejects.toThrow("scope has ended");
  });

  it("refuses a row of another organization rather than labelling with it", async () => {
    const fake = client({ tenants: [{ id: "t9", microgrid_id: "m9", display_name: "Elsewhere", customer_type: null, tax_id: null, microgrids: { communities: { org_id: OTHER } } }] });
    const composed = await composeErpnextReader({ supabase: fake.supabase, organizationId: ORG });
    if (!composed.ok) throw new Error(composed.code);
    try {
      await expect(composed.data.contracts.customerAccounts.get(["t9"])).rejects.toThrow("outside the organization");
    } finally {
      await composed.data.dispose();
    }
  });
});

describe("composeErpnext's contracts", () => {
  it("loads community management for its contracts alone and hands on the microgrids only", async () => {
    const fake = client({ microgrids: [] }, { microgrids: 0 });
    const composed = await composeErpnext({ supabase: fake.supabase, organizationId: ORG });
    expect(composed.ok).toBe(true);
    if (!composed.ok) return;
    try {
      expect(seen.loaded.map((l) => l.name)).toEqual(["erpnext", "community-management"]);
      expect(seen.loaded[1].config).toEqual({ contractsOnly: true });
      expect(Object.keys(composed.data.contracts)).toEqual(["organizationMicrogrids"]);
      expect(await composed.data.contracts.organizationMicrogrids.list({ limit: 501 })).toEqual({ microgrids: [], total: 0 });
    } finally {
      await composed.data.dispose();
    }
  });
});
