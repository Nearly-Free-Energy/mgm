/**
 * The ERPNext plugin's action bodies: their versions and shapes, which the
 * catalog serves as JSON Schema. A change to a shape is a new version.
 */
import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  SAVE_CONNECTION_BODY_VERSION,
  SAVE_MAPPING_BODY_VERSION,
  SaveConnectionBody,
  SaveMappingBody,
  TEST_CONNECTION_BODY_VERSION,
  TestConnectionBody,
} from "../schemas";

const shape = (schema: z.ZodType) => {
  const json = z.toJSONSchema(schema) as {
    properties?: Record<string, { writeOnly?: boolean }>;
    required?: string[];
  };
  return {
    properties: Object.keys(json.properties ?? {}).sort(),
    required: [...(json.required ?? [])].sort(),
    writeOnly: Object.entries(json.properties ?? {})
      .filter(([, p]) => p.writeOnly === true)
      .map(([k]) => k),
  };
};

describe("ERPNext's action bodies", () => {
  it("pins each version's shape, with the secret optional and write-only", () => {
    expect([SAVE_CONNECTION_BODY_VERSION, shape(SaveConnectionBody)]).toEqual([
      1,
      {
        properties: ["api_key", "api_secret", "base_url", "company"],
        required: ["api_key", "base_url", "company"],
        writeOnly: ["api_secret"],
      },
    ]);
    expect([TEST_CONNECTION_BODY_VERSION, shape(TestConnectionBody)]).toEqual([
      1,
      { properties: [], required: [], writeOnly: [] },
    ]);
    expect([SAVE_MAPPING_BODY_VERSION, shape(SaveMappingBody)]).toEqual([
      1,
      {
        properties: [
          "cost_centers",
          "customer_contact",
          "customer_group",
          "energy_item",
          "income_account",
          "line_shape",
          "receivable_account",
          "service_charge_item",
          "tax_account",
          "territory",
          "tier_items",
        ],
        required: ["cost_centers", "energy_item", "income_account", "line_shape", "receivable_account", "tier_items"],
        writeOnly: [],
      },
    ]);
  });

  it("takes a mapping's names as text, its lists as rows within their bounds, and refuses other keys", () => {
    const MG = "11111111-1111-4111-8111-111111111111";
    const good = {
      receivable_account: "Debtors - EE",
      income_account: "Sales - EE",
      energy_item: "ELEC",
      line_shape: "quantity",
      cost_centers: [{ microgrid_id: MG, cost_center: "Site - EE" }],
      tier_items: [{ tier: 1, item: "ELEC-T1" }],
    };
    expect(SaveMappingBody.safeParse(good).success).toBe(true);
    expect(SaveMappingBody.safeParse({ ...good, tax_account: "", customer_contact: true, cost_centers: [], tier_items: [] }).success).toBe(true);
    for (const bad of [
      { ...good, line_shape: "both" },
      { ...good, line_shape: undefined },
      { ...good, cost_centers: undefined },
      { ...good, energy_item: "e".repeat(141) },
      { ...good, customer_contact: "yes" },
      { ...good, org_id: MG },
      { ...good, cost_centers: [{ microgrid_id: "mg-1", cost_center: "Site" }] },
      { ...good, cost_centers: [{ microgrid_id: MG, cost_center: "Site", extra: 1 }] },
      { ...good, cost_centers: Array.from({ length: 501 }, () => ({ microgrid_id: MG, cost_center: "C" })) },
      { ...good, tier_items: [{ tier: 0, item: "X" }] },
      { ...good, tier_items: [{ tier: 21, item: "X" }] },
      { ...good, tier_items: [{ tier: 1.5, item: "X" }] },
      { ...good, tier_items: Array.from({ length: 21 }, (_, n) => ({ tier: (n % 20) + 1, item: "X" })) },
    ]) {
      expect(SaveMappingBody.safeParse(bad).success, JSON.stringify(bad).slice(0, 120)).toBe(false);
    }
  });

  it("takes the connection's values as text and refuses other keys", () => {
    const good = { base_url: "https://books.example.test", company: "Example Company Ltd", api_key: "k" };
    expect(SaveConnectionBody.safeParse(good).success).toBe(true);
    expect(SaveConnectionBody.safeParse({ ...good, api_secret: "s" }).success).toBe(true);
    expect(SaveConnectionBody.safeParse({ ...good, company: 3 }).success).toBe(false);
    expect(SaveConnectionBody.safeParse({ ...good, verified_version: 1 }).success).toBe(false);
    expect(SaveConnectionBody.safeParse({ ...good, api_secret: "s".repeat(201) }).success).toBe(false);
    expect(TestConnectionBody.safeParse({ org_id: "x" }).success).toBe(false);
  });
});
