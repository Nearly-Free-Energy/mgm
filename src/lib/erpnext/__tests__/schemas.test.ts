/**
 * The ERPNext plugin's action bodies: their versions and shapes, which the
 * catalog serves as JSON Schema. A change to a shape is a new version.
 */
import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  SAVE_CONNECTION_BODY_VERSION,
  SaveConnectionBody,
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
