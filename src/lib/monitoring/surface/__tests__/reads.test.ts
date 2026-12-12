/**
 * Whether a microgrid has a gateway, as Monitoring's pages and the
 * monitoring.checking watcher read it (../reads.ts, MON 6 #473): at least
 * one edges row, the test MON 5's fn_monitoring_due takes a microgrid by,
 * and not whether its metering backend is configured (microgrids.ems_type),
 * which is Metering's to answer when the check reads it. The client is
 * replaced by one that answers the rows given and records the query.
 */
import { describe, expect, it } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { readMicrogrid, readOrganizationMicrogrids } from "../reads";

type Row = Record<string, unknown>;

/** A client whose microgrids query answers `rows`, recording the select and each referenced-table limit. */
function client(rows: Row[]) {
  const seen = { select: "", limits: [] as unknown[] };
  const chain = {
    select(columns: string) {
      seen.select = columns;
      return chain;
    },
    eq: () => chain,
    order: () => chain,
    limit(count: number, options?: unknown) {
      seen.limits.push([count, options]);
      return chain;
    },
    maybeSingle: async () => ({ data: rows[0] ?? null, error: null }),
    then: (resolve: (value: { data: Row[]; error: null }) => unknown) => resolve({ data: rows, error: null }),
  };
  return { supabase: { from: () => chain } as unknown as SupabaseClient, seen };
}

const MG = "0e730000-0000-4000-8002-0000000000bb";
const row = (over: Row): Row => ({ id: MG, name: "Site", timezone: "Africa/Kampala", created_at: "2026-11-01T08:00:00Z", ...over });

describe("whether a microgrid has a gateway", () => {
  it("is an edges row, whatever the backend's configuration: one with a backend and no gateway has none, and one with a gateway and no backend has one", async () => {
    // A configured backend with no gateway: fn_monitoring_due never takes it.
    const configured = client([row({ ems_type: "direct_url", edges: [] })]);
    expect(await readMicrogrid(configured.supabase, MG)).toMatchObject({ hasGateway: false });
    // A gateway with no backend configured: fn_monitoring_due takes it (and the site read skips it as not configured).
    const gateway = client([row({ ems_type: null, edges: [{ id: "edge-1" }] })]);
    expect(await readMicrogrid(gateway.supabase, MG)).toMatchObject({ hasGateway: true });
  });

  it("reads at most one edge of each microgrid, and no backend column", async () => {
    const one = client([row({ edges: [{ id: "edge-1" }] }), row({ id: "other", edges: null })]);
    expect((await readOrganizationMicrogrids(one.supabase, "org")).map((m) => m.hasGateway)).toEqual([true, false]);
    expect(one.seen.select).toMatch(/\bedges\(id\)/);
    expect(one.seen.select).not.toMatch(/ems_/);
    expect(one.seen.limits).toEqual([[1, { referencedTable: "edges" }]]);
  });
});
