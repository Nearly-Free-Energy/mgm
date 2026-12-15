import { describe, expect, it } from "vitest";
import type { ErpnextDoctypeMeta, ErpnextField } from "../client";
import {
  CONNECTION_FINDINGS,
  runConnectionTest,
  verificationOf,
  type ConnectionTestClient,
  type ConnectionTestResult,
} from "../connection-test";
import { ERPNEXT_ERROR_MESSAGES, ErpnextError, isTransient, type ErpnextErrorCode } from "../errors";
import { MGM_INVOICE_SERIES } from "../source-id";

const COMPANY = "Example Company Ltd";

function field(fieldname: string, more: Partial<ErpnextField> = {}): ErpnextField {
  return { fieldname, fieldtype: "Data", unique: false, options: null, isCustom: true, noCopy: false, ...more };
}

const CUSTOMER: ErpnextDoctypeMeta = {
  autoname: "naming_series:",
  fields: [field("customer_name", { isCustom: false }), field("mgm_source_id", { unique: true, noCopy: true })],
};

const INVOICE: ErpnextDoctypeMeta = {
  autoname: "naming_series:",
  fields: [
    field("naming_series", { fieldtype: "Select", isCustom: false, options: `ACC-SINV-.YYYY.-\n${MGM_INVOICE_SERIES}` }),
    field("mgm_source_id", { unique: true, noCopy: true }),
    field("mgm_invoice_number"),
  ],
};

type Books = {
  user?: string;
  companies?: Record<string, unknown>[];
  customer?: ErpnextDoctypeMeta;
  invoice?: ErpnextDoctypeMeta;
  fail?: { at: "loggedUser" | "list" | "Customer" | "Sales Invoice"; code: ErpnextErrorCode; frappeException?: boolean };
};

function books(setup: Books = {}) {
  const calls: string[] = [];
  const signals: (AbortSignal | undefined)[] = [];
  const failAt = (at: string) => {
    if (setup.fail?.at === at) {
      throw new ErpnextError(setup.fail.code, { frappeException: setup.fail.frappeException });
    }
  };
  const client: ConnectionTestClient = {
    async loggedUser(options) {
      calls.push("loggedUser");
      signals.push(options?.signal);
      failAt("loggedUser");
      return setup.user ?? "mgm-integration@example.test";
    },
    async list(doctype, query, options) {
      calls.push(`list ${doctype} ${JSON.stringify(query.filters)}`);
      signals.push(options?.signal);
      failAt("list");
      return setup.companies ?? [{ name: COMPANY }];
    },
    async doctypeMeta(doctype, options) {
      calls.push(`meta ${doctype}`);
      signals.push(options?.signal);
      failAt(doctype);
      return doctype === "Customer" ? (setup.customer ?? CUSTOMER) : (setup.invoice ?? INVOICE);
    },
  };
  return { client, calls, signals };
}

const run = (setup: Books = {}, signal?: AbortSignal) => {
  const b = books(setup);
  return runConnectionTest(b.client, { company: COMPANY, invoiceSeries: MGM_INVOICE_SERIES, signal }).then(
    (result) => ({ result, calls: b.calls, signals: b.signals })
  );
};

describe("runConnectionTest", () => {
  it("passes books set up for MGM, reading in order and writing nothing", async () => {
    const controller = new AbortController();
    const { result, calls, signals } = await run({}, controller.signal);
    expect(result).toEqual({ findings: [] });
    expect(calls).toEqual([
      "loggedUser",
      `list Company {"name":"${COMPANY}"}`,
      "meta Customer",
      "meta Sales Invoice",
    ]);
    // Every call ends at the test's deadline.
    expect(signals.every((s) => s === controller.signal)).toBe(true);
  });

  it("finds an integration user that is the administrator, and goes on", async () => {
    const { result, calls } = await run({ user: "Administrator" });
    expect(result).toEqual({ findings: ["integration_user_is_administrator"] });
    expect(calls).toHaveLength(4);
  });

  it.each([
    ["no company", []],
    ["a company whose name differs in case", [{ name: COMPANY.toUpperCase() }]],
    ["two companies", [{ name: COMPANY }, { name: COMPANY }]],
  ])("finds the company missing for %s", async (_label, companies) => {
    const { result } = await run({ companies });
    expect(result.findings).toEqual(["company_missing"]);
  });

  it.each<[string, Books, string[]]>([
    ["no source id on Customer", { customer: { autoname: null, fields: [] } }, ["customer_source_id_missing"]],
    [
      "a Customer source id that is not Data",
      { customer: { autoname: null, fields: [field("mgm_source_id", { fieldtype: "Int", unique: true })] } },
      ["customer_source_id_missing"],
    ],
    [
      "a Customer source id that is not unique",
      { customer: { autoname: null, fields: [field("mgm_source_id")] } },
      ["customer_source_id_not_unique"],
    ],
    [
      "no source id on Sales Invoice",
      { invoice: { ...INVOICE, fields: INVOICE.fields.filter((f) => f.fieldname !== "mgm_source_id") } },
      ["invoice_source_id_missing"],
    ],
    [
      "a Sales Invoice source id that is not unique",
      {
        invoice: {
          ...INVOICE,
          fields: INVOICE.fields.map((f) => (f.fieldname === "mgm_source_id" ? { ...f, unique: false } : f)),
        },
      },
      ["invoice_source_id_not_unique"],
    ],
    [
      "no invoice number field",
      { invoice: { ...INVOICE, fields: INVOICE.fields.filter((f) => f.fieldname !== "mgm_invoice_number") } },
      ["invoice_number_missing"],
    ],
    [
      "a series list without MGM's",
      {
        invoice: {
          ...INVOICE,
          fields: INVOICE.fields.map((f) => (f.fieldname === "naming_series" ? { ...f, options: "ACC-SINV-.YYYY.-\nMGM-" } : f)),
        },
      },
      ["invoice_naming_series_missing"],
    ],
    [
      "no naming series field",
      { invoice: { ...INVOICE, fields: INVOICE.fields.filter((f) => f.fieldname !== "naming_series") } },
      ["invoice_naming_series_missing"],
    ],
    ["invoices not named by series", { invoice: { ...INVOICE, autoname: "hash" } }, ["invoice_naming_series_missing"]],
    [
      "nothing set up",
      { user: "Administrator", companies: [], customer: { autoname: null, fields: [] }, invoice: { autoname: null, fields: [] } },
      [
        "integration_user_is_administrator",
        "company_missing",
        "customer_source_id_missing",
        "invoice_source_id_missing",
        "invoice_number_missing",
        "invoice_naming_series_missing",
      ],
    ],
  ])("finds %s", async (_label, setup, findings) => {
    const { result } = await run(setup);
    expect(result).toEqual({ findings });
  });

  it("reads the series with spaces around each line", async () => {
    const invoice = {
      ...INVOICE,
      fields: INVOICE.fields.map((f) => (f.fieldname === "naming_series" ? { ...f, options: ` ${MGM_INVOICE_SERIES} \r` } : f)),
    };
    expect((await run({ invoice })).result).toEqual({ findings: [] });
  });

  it.each<[Books["fail"] & object, string, number]>([
    [{ at: "loggedUser", code: "erpnext_unauthorized" }, "login", 1],
    [{ at: "loggedUser", code: "erpnext_timeout" }, "login", 1],
    [{ at: "list", code: "erpnext_forbidden" }, "setup", 2],
    [{ at: "Customer", code: "erpnext_unavailable" }, "setup", 3],
    [{ at: "Sales Invoice", code: "erpnext_bad_response" }, "setup", 4],
  ])("stops at the first failed call: %o", async (fail, step, callCount) => {
    const { result, calls } = await run({ fail, user: "Administrator" });
    expect(result.error).toEqual({ code: fail.code, step, frappeException: false });
    expect(calls).toHaveLength(callCount);
    // What was found before the failure is kept.
    expect(result.findings).toEqual(step === "login" ? [] : ["integration_user_is_administrator"]);
  });

  it("carries whether Frappe named the exception", async () => {
    const { result } = await run({ fail: { at: "loggedUser", code: "erpnext_forbidden", frappeException: true } });
    expect(result.error).toEqual({ code: "erpnext_forbidden", step: "login", frappeException: true });
  });

  it("does not swallow what is not the books' error", async () => {
    const b = books();
    b.client.list = async () => {
      throw new TypeError("a bug");
    };
    await expect(runConnectionTest(b.client, { company: COMPANY, invoiceSeries: MGM_INVOICE_SERIES })).rejects.toThrow(
      TypeError
    );
  });

  it("names every finding in words of its own", () => {
    expect(Object.keys(CONNECTION_FINDINGS).sort()).toEqual([
      "company_missing",
      "customer_source_id_missing",
      "customer_source_id_not_unique",
      "integration_user_is_administrator",
      "invoice_naming_series_missing",
      "invoice_number_missing",
      "invoice_source_id_missing",
      "invoice_source_id_not_unique",
    ]);
  });
});

describe("verificationOf", () => {
  const codes = Object.keys(ERPNEXT_ERROR_MESSAGES) as ErpnextErrorCode[];

  it("records a pass as verified and a finding as not", () => {
    expect(verificationOf({ findings: [] })).toBe(true);
    expect(verificationOf({ findings: ["company_missing"] })).toBe(false);
    // A finding read before a passing failure is still certain.
    expect(
      verificationOf({
        findings: ["integration_user_is_administrator"],
        error: { code: "erpnext_timeout", step: "setup", frappeException: false },
      })
    ).toBe(false);
  });

  const atLogin = (code: ErpnextErrorCode, frappeException: boolean): ConnectionTestResult => ({
    findings: [],
    error: { code, step: "login", frappeException },
  });

  it("records a refused key or an address MGM will not call, at sign-in, as not verified", () => {
    for (const code of ["erpnext_unauthorized", "erpnext_url_refused"] as const) {
      expect(verificationOf(atLogin(code, true)), code).toBe(false);
      expect(verificationOf(atLogin(code, false)), code).toBe(false);
    }
  });

  it("records a 403 or 404 at sign-in as not verified only when Frappe named the exception", () => {
    for (const code of ["erpnext_forbidden", "erpnext_not_found"] as const) {
      // Frappe's PermissionError or DoesNotExistError: the books' own refusal.
      expect(verificationOf(atLogin(code, true)), code).toBe(false);
      // A firewall, bot check or maintenance page in front of the books.
      expect(verificationOf(atLogin(code, false)), code).toBeNull();
    }
  });

  it("records nothing for a failure that says nothing certain about the setup", () => {
    const definite = new Set(["erpnext_unauthorized", "erpnext_url_refused"]);
    const definiteFromFrappe = new Set(["erpnext_forbidden", "erpnext_not_found"]);
    for (const code of codes) {
      if (!definite.has(code) && !definiteFromFrappe.has(code)) {
        expect(verificationOf(atLogin(code, true)), code).toBeNull();
        expect(verificationOf(atLogin(code, false)), code).toBeNull();
      }
      if (isTransient(code)) expect(definite.has(code) || definiteFromFrappe.has(code)).toBe(false);
      for (const frappeException of [true, false]) {
        expect(verificationOf({ findings: [], error: { code, step: "setup", frappeException } }), code).toBeNull();
      }
    }
  });
});
