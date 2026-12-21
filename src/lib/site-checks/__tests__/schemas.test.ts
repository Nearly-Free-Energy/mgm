/**
 * The site checks plugin's action bodies: their versions and shapes, which
 * the catalog serves as JSON Schema. A change to a shape is a new version.
 */
import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  ADD_PHOTO_BODY_VERSION,
  AddPhotoBody,
  IMPORT_CHECKLIST_BODY_VERSION,
  ImportChecklistBody,
  RECORD_RESULT_BODY_VERSION,
  RecordResultBody,
  START_RUN_BODY_VERSION,
  SUBMIT_RUN_BODY_VERSION,
  StartRunBody,
  SubmitRunBody,
} from "../schemas";

const shape = (schema: z.ZodType) => {
  const json = z.toJSONSchema(schema) as { properties?: Record<string, unknown>; required?: string[] };
  return { properties: Object.keys(json.properties ?? {}).sort(), required: [...(json.required ?? [])].sort() };
};
const none = { properties: [], required: [] };

describe("site checks' action bodies", () => {
  it("pins each version's shape", () => {
    expect([IMPORT_CHECKLIST_BODY_VERSION, shape(ImportChecklistBody)]).toEqual([1, none]);
    expect([START_RUN_BODY_VERSION, shape(StartRunBody)]).toEqual([1, { properties: ["title", "version_id"], required: ["version_id"] }]);
    expect([RECORD_RESULT_BODY_VERSION, shape(RecordResultBody)]).toEqual([
      1,
      { properties: ["comment", "reading", "revision", "status"], required: ["comment", "reading", "status"] },
    ]);
    expect([ADD_PHOTO_BODY_VERSION, shape(AddPhotoBody)]).toEqual([1, none]);
    expect([SUBMIT_RUN_BODY_VERSION, shape(SubmitRunBody)]).toEqual([1, none]);
  });

  it("takes a whole line's result and refuses what the database would", () => {
    expect(RecordResultBody.safeParse({ status: "meets", reading: 400, comment: null }).success).toBe(true);
    expect(RecordResultBody.safeParse({ status: "passed", reading: null, comment: null }).success).toBe(false);
    expect(RecordResultBody.safeParse({ status: "meets", reading: Number.POSITIVE_INFINITY, comment: null }).success).toBe(false);
    expect(RecordResultBody.safeParse({ status: "meets", reading: null, comment: "x".repeat(4001) }).success).toBe(false);
    expect(RecordResultBody.safeParse({ status: "meets", reading: null, comment: null, extra: 1 }).success).toBe(false);
    expect(RecordResultBody.safeParse({ status: "meets", reading: null, comment: null, revision: 3 }).success).toBe(true);
    expect(RecordResultBody.safeParse({ status: "meets", reading: null, comment: null, revision: -1 }).success).toBe(false);
    expect(RecordResultBody.safeParse({ status: "meets", reading: null, comment: null, revision: 1.5 }).success).toBe(false);
  });

  it("takes a run's checklist version and an optional title", () => {
    const version_id = "00000000-0000-4000-8000-000000000001";
    expect(StartRunBody.safeParse({ version_id }).success).toBe(true);
    expect(StartRunBody.safeParse({ version_id, title: "Retest" }).success).toBe(true);
    expect(StartRunBody.safeParse({ version_id: "x" }).success).toBe(false);
    expect(StartRunBody.safeParse({ version_id, title: "x".repeat(201) }).success).toBe(false);
  });
});
