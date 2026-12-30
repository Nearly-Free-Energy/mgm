import { readFileSync } from "node:fs";
import * as path from "node:path";
import { describe, expect, it } from "vitest";
import { isSyntheticEdgeId } from "../../fixture-provider";
import {
  DEMO_COMPONENT_PREFIX,
  DEMO_EDGE_ID,
  DEMO_METERS,
  findDemoMeter,
} from "../demo-dataset";

const ROOT = path.resolve(__dirname, "../../../../..");
const SQL = readFileSync(path.join(ROOT, "supabase/scripts/load-synthetic-demo.sql"), "utf8");
const REHEARSAL = readFileSync(path.join(ROOT, "supabase/scripts/rehearse-synthetic-demo.sql"), "utf8");
const TYPES = readFileSync(path.join(ROOT, "src/lib/types/database.gen.ts"), "utf8");

/** The column names of a table's generated Insert type. */
function insertColumns(table: string): string[] {
  const block = new RegExp(`\\n      ${table}: \\{[\\s\\S]*?Insert: \\{([\\s\\S]*?)\\n        \\}`).exec(TYPES)?.[1];
  if (!block) throw new Error(`no Insert type for ${table}`);
  return [...block.matchAll(/^\s+(\w+)\??:/gm)].map((match) => match[1]);
}

describe("the synthetic billing demonstration dataset", () => {
  it("uses only obviously synthetic identifiers and names", () => {
    expect(isSyntheticEdgeId(DEMO_EDGE_ID)).toBe(true);
    for (const meter of DEMO_METERS) {
      expect(meter.componentId.startsWith(DEMO_COMPONENT_PREFIX)).toBe(true);
      expect(meter.tenantName).toMatch(/^Synthetic Tenant \d{3}$/);
      expect(meter.unitLabel).toMatch(/^SYN-\d{3}$/);
    }
    expect(new Set(DEMO_METERS.map((m) => m.componentId)).size).toBe(DEMO_METERS.length);
  });

  it("covers complete and missing-data cases", () => {
    const profiles = new Set(DEMO_METERS.map((m) => m.profile));
    for (const p of ["typical", "interior-gap", "boundary-gap", "no-data"]) {
      expect(profiles.has(p as never)).toBe(true);
    }
    expect(findDemoMeter("SYNTHETIC-METER-001")).toBeDefined();
    expect(findDemoMeter("meter1")).toBeUndefined();
  });

  it("the loader and its rehearsal create and check exactly this dataset", () => {
    for (const sql of [SQL, REHEARSAL]) {
      expect(sql).toContain(`'${DEMO_EDGE_ID}'`);
      expect(sql).toContain(`'${DEMO_COMPONENT_PREFIX}'`);
    }
    expect(SQL).toContain(`FOR i IN 1..${DEMO_METERS.length} LOOP`);
    expect(REHEARSAL).toContain(`generate_series(1, ${DEMO_METERS.length})`);
    expect(SQL).toContain("'Synthetic Tenant ' || v_n");
    expect(SQL).toContain("'SYN-' || v_n");
    // The guard keys on the edge prefix, so a renamed microgrid cannot load twice.
    expect(DEMO_EDGE_ID.startsWith("SYNTHETIC-EDGE-DEMO-")).toBe(true);
    expect(SQL).toContain("LIKE 'SYNTHETIC-EDGE-DEMO-%'");
  });

  it("the loader writes only columns the current schema has", () => {
    for (const match of SQL.matchAll(/INSERT INTO public\.(\w+) \(([^)]*)\)/g)) {
      const columns = insertColumns(match[1]);
      for (const column of match[2].split(",").map((c) => c.trim())) {
        expect(columns, `${match[1]}.${column}`).toContain(column);
      }
    }
    expect([...SQL.matchAll(/INSERT INTO public\.(\w+)/g)].map((m) => m[1])).toEqual([
      "communities",
      "community_payment_overrides",
      "microgrids",
      "edges",
      "devices",
      "tenants",
      "tenant_devices",
    ]);
  });

  it("the loader needs explicit confirmation, refuses live payments and ERPNext books, and writes no billing", () => {
    expect(SQL).toContain("<> 'load-synthetic-demo'");
    expect(SQL).toMatch(/NOT disabled AND NOT sandbox/);
    expect(SQL).toMatch(/FROM public\.erpnext_connections\s+WHERE org_id = v_org AND \(customers_mode <> 'off' OR invoices_mode <> 'off'\)/);
    expect(SQL).not.toMatch(/INSERT INTO (public\.)?(billing_|tariff|rate_schedules|meter_readings)/);
  });
});
