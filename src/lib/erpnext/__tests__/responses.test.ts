/**
 * A failed connection test's `error` is the only thing a person running the
 * action from the GUI sees of it: the host keeps that text, cut to its
 * first 300 characters, and not the `findings` array (failureOf in
 * src/lib/gui/host/client/invoke.ts). So every combination of findings a
 * test can report, alone (422) or before any error (502), must reach the
 * person whole, with each finding's words in it.
 */
import { describe, expect, it } from "vitest";
import { failureOf } from "@/lib/gui/host/client/invoke";
import { CONNECTION_FINDINGS, describeFindings, type ConnectionFinding } from "../connection-test";
import { ERPNEXT_ERROR_MESSAGES, type ErpnextErrorCode } from "../errors";
import { testAnswer } from "../responses";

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
      const { status, body } = testAnswer({ passed: false, findings, error: null, recorded: false });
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
        const { status, body } = testAnswer({ passed: false, findings, error: code, recorded: null });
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
