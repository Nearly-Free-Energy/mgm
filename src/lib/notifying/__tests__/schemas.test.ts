/**
 * Notifying's action bodies (NTF 3, #470): their versions and shapes, which
 * the catalog serves as JSON Schema. A change to a shape is a new version.
 */
import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  SEND_TEST_BODY_VERSION,
  SUBSCRIBE_BODY_VERSION,
  SendTestBody,
  SubscribeBody,
  UNSUBSCRIBE_BODY_VERSION,
  UnsubscribeBody,
} from "../schemas";

const shape = (schema: z.ZodType) => {
  const json = z.toJSONSchema(schema) as { properties?: Record<string, unknown>; required?: string[] };
  return { properties: Object.keys(json.properties ?? {}).sort(), required: [...(json.required ?? [])].sort() };
};

describe("Notifying's action bodies", () => {
  it("pins each version's shape", () => {
    expect([SUBSCRIBE_BODY_VERSION, shape(SubscribeBody)]).toEqual([
      1,
      { properties: ["channel", "minimum_severity", "topic"], required: ["channel", "minimum_severity", "topic"] },
    ]);
    expect([UNSUBSCRIBE_BODY_VERSION, shape(UnsubscribeBody)]).toEqual([1, { properties: ["channel", "topic"], required: ["channel", "topic"] }]);
    expect([SEND_TEST_BODY_VERSION, shape(SendTestBody)]).toEqual([1, { properties: [], required: [] }]);
  });

  it("holds the topic and channel to the registries' id shapes and the severity to the ladder, and refuses other keys", () => {
    expect(SubscribeBody.safeParse({ topic: "monitoring.incident", channel: "email", minimum_severity: "warn" }).success).toBe(true);
    expect(SubscribeBody.safeParse({ topic: "Monitoring", channel: "email", minimum_severity: "warn" }).success).toBe(false);
    expect(SubscribeBody.safeParse({ topic: "monitoring.incident", channel: "E-mail", minimum_severity: "warn" }).success).toBe(false);
    expect(SubscribeBody.safeParse({ topic: "monitoring.incident", channel: "email", minimum_severity: "loud" }).success).toBe(false);
    expect(UnsubscribeBody.safeParse({ topic: "monitoring.incident", channel: "email", user_id: "x" }).success).toBe(false);
    expect(SendTestBody.safeParse({ to: "someone@example.test" }).success).toBe(false);
  });
});
