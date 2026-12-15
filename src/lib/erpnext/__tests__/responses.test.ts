/**
 * A failed connection test's `error` is the only thing a person running the
 * action from the GUI sees of it: the host keeps that text, cut to its
 * first 300 characters, and not the `findings` array (failureOf in
 * src/lib/gui/host/client/invoke.ts). So every combination of findings a
 * test can report, alone (422) or before any error (502), must reach the
 * person whole, with each finding's words in it; and so must every set of
 * mapping fields a check can find, at their largest counts.
 */
import { describe, expect, it } from "vitest";
import { failureOf } from "@/lib/gui/host/client/invoke";
import { CONNECTION_FINDINGS, describeFindings, type ConnectionFinding } from "../connection-test";
import type { MappingTestAnswer } from "../capability";
import { ERPNEXT_ERROR_MESSAGES, type ErpnextErrorCode } from "../errors";
import {
  MAPPING_FIELDS,
  MAPPING_FIELD_WORDS,
  describeMappingFindings,
  type MappingField,
  type MappingFinding,
} from "../mapping-check";
import { WHOLE_UNIT_HINT, mappingSavedAnswer, testAnswer } from "../responses";

const NOT_REACHED: MappingTestAnswer = { state: "not_reached", findings: [], error: null };

/** Every set of findings runConnectionTest can report, in its order: at most one of each doctype's source id pair. */
function reportable(): ConnectionFinding[][] {
  const out: ConnectionFinding[][] = [];
  const either = <T,>(...options: T[][]) => options;
  for (const admin of either<ConnectionFinding>([], ["integration_user_is_administrator"]))
    for (const company of either<ConnectionFinding>([], ["company_missing"]))
      for (const customer of either<ConnectionFinding>([], ["customer_source_id_missing"], ["customer_source_id_not_unique"]))
        for (const invoice of either<ConnectionFinding>([], ["invoice_source_id_missing"], ["invoice_source_id_not_unique"]))
          for (const number of either<ConnectionFinding>([], ["invoice_number_missing"]))
            for (const series of either<ConnectionFinding>([], ["invoice_naming_series_missing"]))
              out.push([...admin, ...company, ...customer, ...invoice, ...number, ...series]);
  return out;
}

function keptByHost(status: number, body: Record<string, unknown>): string {
  const kept = failureOf(status, body);
  expect(kept.message).toBe(body.error);
  return kept.message;
}

function expectEveryFinding(text: string, findings: ConnectionFinding[]) {
  for (const finding of findings) expect(text).toContain(CONNECTION_FINDINGS[finding].words);
}

describe("a failed connection test's error", () => {
  const sets = reportable();

  it("reaches the person whole for every set of findings a test can report", () => {
    expect(sets).toHaveLength(144);
    for (const findings of sets.filter((s) => s.length > 0)) {
      const { status, body } = testAnswer({ passed: false, findings, error: null, recorded: false, mapping: NOT_REACHED });
      expect(status).toBe(422);
      expect(body.code).toBe("erpnext_setup_incomplete");
      const text = keptByHost(status, body);
      expect(text.length).toBeLessThanOrEqual(300);
      expectEveryFinding(text, findings);
    }
  });

  it("reaches the person whole with any error after the findings that can precede one, the books' error first", () => {
    // The Sales Invoice findings are read from the test's last call, so a
    // failed call never follows them (runConnectionTest); if the test ever
    // calls the books after reading them, take this filter out.
    const beforeAnError = sets.filter((s) => !s.some((f) => CONNECTION_FINDINGS[f].of === "Sales Invoice"));
    expect(beforeAnError).toHaveLength(12);
    for (const code of Object.keys(ERPNEXT_ERROR_MESSAGES) as ErpnextErrorCode[]) {
      for (const findings of beforeAnError) {
        const { status, body } = testAnswer({ passed: false, findings, error: code, recorded: null, mapping: NOT_REACHED });
        expect(status).toBe(502);
        const text = keptByHost(status, body);
        expect(text.startsWith(ERPNEXT_ERROR_MESSAGES[code])).toBe(true);
        expectEveryFinding(text, findings);
      }
    }
  });

  it("names each doctype once, with all it needs", () => {
    expect(
      describeFindings([
        "integration_user_is_administrator",
        "company_missing",
        "customer_source_id_not_unique",
        "invoice_source_id_missing",
        "invoice_number_missing",
        "invoice_naming_series_missing",
      ])
    ).toBe(
      "Use an integration user's key, not Administrator's. That user reads no company of exactly this name. " +
        "Customer needs mgm_source_id marked unique. " +
        "Sales Invoice needs a Data field mgm_source_id, a field mgm_invoice_number and MGM's naming series."
    );
    expect(describeFindings(["invoice_number_missing", "invoice_naming_series_missing"])).toBe(
      "Sales Invoice needs a field mgm_invoice_number and MGM's naming series."
    );
    expect(describeFindings([])).toBe("");
  });
});

/** The findings of one set of fields: tier items and cost centres at their largest counts. */
function findingsOf(fields: MappingField[]): MappingFinding[] {
  return fields.flatMap((field): MappingFinding[] => {
    if (field === "tier_item") return Array.from({ length: 20 }, (_, n) => ({ field, problem: "missing", tier: n + 1 }));
    if (field === "cost_center") {
      return Array.from({ length: 500 }, (_, n) => ({ field, problem: "is_group", microgridId: `mg-${n}` }));
    }
    return [{ field, problem: "missing" }];
  });
}

describe("a test's mapping part", () => {
  const passedConnection = { findings: [] as ConnectionFinding[], error: null, recorded: true };

  it("reaches the person whole for every set of fields a check can find, each named", () => {
    const sets = Array.from({ length: 2 ** MAPPING_FIELDS.length - 1 }, (_, n) =>
      MAPPING_FIELDS.filter((_, i) => (n + 1) & (2 ** i))
    );
    expect(sets).toHaveLength(1023);
    for (const fields of sets) {
      const mapping: MappingTestAnswer = { state: "checked", findings: findingsOf(fields), error: null };
      const { status, body } = testAnswer({ ...passedConnection, passed: false, mapping });
      expect(status).toBe(422);
      expect(body).toMatchObject({ code: "erpnext_mapping_incomplete", recorded: "verified", mapping });
      const text = keptByHost(status, body);
      expect(text.length).toBeLessThanOrEqual(300);
      for (const field of fields) {
        const words = MAPPING_FIELD_WORDS[field];
        expect(text).toContain(words.many ?? words.one);
      }
    }
    // With an item whose kWh unit must be a whole number, the hint too, still whole.
    const every = findingsOf([...MAPPING_FIELDS]);
    every.push({ field: "energy_item", problem: "whole_unit" });
    const { status, body } = testAnswer({ ...passedConnection, passed: false, mapping: { state: "checked", findings: every, error: null } });
    const text = keptByHost(status, body);
    expect(text.endsWith(WHOLE_UNIT_HINT.trim())).toBe(true);
    expect(text.length).toBeLessThanOrEqual(300);
    const plain = testAnswer({ ...passedConnection, passed: false, mapping: { state: "checked", findings: findingsOf(["energy_item"]), error: null } });
    expect(keptByHost(plain.status, plain.body)).not.toContain("whole number");
  });

  it("names each field once, in field order, with counts", () => {
    expect(
      describeMappingFindings([
        { field: "cost_center", problem: "missing", microgridId: "b" },
        { field: "receivable_account", problem: "wrong_type" },
        { field: "tier_item", problem: "disabled", tier: 2 },
        { field: "cost_center", problem: "disabled", microgridId: "a" },
      ])
    ).toBe("the receivable account, 1 tier item and 2 cost centres");
    expect(describeMappingFindings([])).toBe("");
  });

  it("answers a failed mapping check as the books' error, at the mapping stage, recording the connection as it was", () => {
    for (const code of Object.keys(ERPNEXT_ERROR_MESSAGES) as ErpnextErrorCode[]) {
      const mapping: MappingTestAnswer = { state: "checked", findings: [], error: code };
      const { status, body } = testAnswer({ ...passedConnection, passed: false, mapping });
      expect(status).toBe(502);
      expect(body).toMatchObject({ code: "erpnext_test_failed", stage: "mapping", reason: code, recorded: "verified" });
      const text = keptByHost(status, body);
      expect(text.startsWith(ERPNEXT_ERROR_MESSAGES[code])).toBe(true);
    }
  });

  it("says, on a pass, whether the mapping was checked or is still to be saved", () => {
    const checked = testAnswer({ ...passedConnection, passed: true, mapping: { state: "checked", findings: [], error: null } });
    expect(checked).toMatchObject({ status: 200, body: { passed: true, recorded: "verified" } });
    expect(checked.body.message).toContain("hold everything the mapping names");
    const unsaved = testAnswer({ ...passedConnection, passed: true, mapping: { state: "not_saved", findings: [], error: null } });
    expect(unsaved.body.message).toContain("Save the account mapping next");
  });

  it("answers a saved mapping's version and counts", () => {
    expect(mappingSavedAnswer({ version: 2, costCenters: 3, tierItems: 0 })).toEqual({
      status: 200,
      body: {
        version: 2,
        cost_centers: 3,
        tier_items: 0,
        message: "Saved. Test the connection to check the mapping against the books.",
      },
    });
  });
});
