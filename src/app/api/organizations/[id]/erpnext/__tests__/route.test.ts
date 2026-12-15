/**
 * PUT /api/organizations/[id]/erpnext/connection, POST
 * /api/organizations/[id]/erpnext/test and PUT
 * /api/organizations/[id]/erpnext/mapping (RFC #494 § 4.3, § 7, § 14
 * amendment 10), through the real composer and capability, with the session's
 * authorization, the plugin state, both Supabase clients and the books
 * replaced. What is tested is the order and what leaves: the id and body
 * checked first, the composer's refusals answered as they are, no service
 * client made before the person is authorized, the plugin is on and the
 * connection was read as the person, the secret asked for exactly what was
 * read, the result recorded with the person as the actor (or not at all
 * when the failure says nothing certain), the saved mapping checked only
 * once the connection passes and never recorded, only closed codes
 * answered, and the composition disposed in every outcome. The functions
 * themselves are erpnext_records.test.ts's and erpnext_mapping.test.ts's.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import type { ErpnextDoctypeMeta } from "@/lib/erpnext/client";
import { ErpnextError } from "@/lib/erpnext/errors";
import { MGM_INVOICE_SERIES } from "@/lib/erpnext/source-id";
import { TEST_DEADLINE_MS } from "@/lib/erpnext/capability";

const SECRET_TEXT = "Kato Holdings owes 4,216,800";
const ORG = "660e8400-e29b-41d4-a716-4466554400e1";
const USER = "660e8400-e29b-41d4-a716-4466554400e2";

const mocks = vi.hoisted(() => ({
  authorize: vi.fn(),
  enabled: vi.fn(),
  connectionRead: vi.fn(),
  mappingRead: vi.fn(),
  personRpc: vi.fn(),
  service: vi.fn(),
  serviceRpc: vi.fn(),
  clientMade: vi.fn(),
  books: {
    loggedUser: vi.fn(),
    list: vi.fn(),
    doctypeMeta: vi.fn(),
  },
  disposed: vi.fn(),
}));

vi.mock("@/lib/runtime/scope", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/runtime/scope")>();
  return {
    ...actual,
    authorizeOrganization: (...args: unknown[]) => mocks.authorize(...args),
    openOrganizationScope: async (...args: Parameters<typeof actual.openOrganizationScope>) => {
      const opened = await actual.openOrganizationScope(...args);
      return {
        ...opened,
        dispose: async () => {
          mocks.disposed();
          await opened.dispose();
        },
      };
    },
  };
});
vi.mock("@/lib/plugins/state", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/plugins/state")>();
  return { ...actual, isPluginEnabledForOrg: (...args: unknown[]) => mocks.enabled(...args) };
});
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    from: (table: string) => ({
      select: (columns: string) => ({
        eq: (column: string, value: string) => ({
          maybeSingle: async () => mocks.connectionRead(table, columns, column, value),
        }),
      }),
    }),
    // The mapping is read through its snapshot function, as the person.
    rpc: (fn: string, args: unknown) =>
      fn === "fn_erpnext_mapping_snapshot" ? mocks.mappingRead(args) : mocks.personRpc(fn, args),
  }),
}));
vi.mock("@/lib/supabase/service", () => ({
  createServiceClient: () => {
    mocks.service();
    return { rpc: (fn: string, args: unknown) => mocks.serviceRpc(fn, args) };
  },
}));
vi.mock("@/lib/erpnext/client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/erpnext/client")>();
  return {
    ...actual,
    ErpnextClient: class {
      constructor(connection: unknown, options: unknown) {
        mocks.clientMade(connection, options);
      }
      loggedUser(options: unknown) {
        return mocks.books.loggedUser(options);
      }
      list(doctype: string, query: unknown, options: unknown) {
        return mocks.books.list(doctype, query, options);
      }
      doctypeMeta(doctype: string, options: unknown) {
        return mocks.books.doctypeMeta(doctype, options);
      }
    },
  };
});

import { resetMgmRuntimeForTests } from "@/lib/runtime/root";
import { PUT as save } from "../connection/route";
import { PUT as saveMapping } from "../mapping/route";
import { POST as test, maxDuration } from "../test/route";

const CONNECTION = {
  org_id: ORG,
  base_url: "https://books.example.test",
  company: "Example Company Ltd",
  api_key: "abc123key",
  version: 3,
  verified_at: null,
  verified_version: null,
};

const CUSTOMER: ErpnextDoctypeMeta = {
  autoname: "naming_series:",
  fields: [{ fieldname: "mgm_source_id", fieldtype: "Data", unique: true, options: null, isCustom: true, noCopy: true }],
};
const INVOICE: ErpnextDoctypeMeta = {
  autoname: "naming_series:",
  fields: [
    { fieldname: "naming_series", fieldtype: "Select", unique: false, options: `ACC-SINV-.YYYY.-\n${MGM_INVOICE_SERIES}`, isCustom: false, noCopy: false },
    { fieldname: "mgm_source_id", fieldtype: "Data", unique: true, options: null, isCustom: true, noCopy: true },
    { fieldname: "mgm_invoice_number", fieldtype: "Data", unique: false, options: null, isCustom: true, noCopy: false },
  ],
};

const MG = "660e8400-e29b-41d4-a716-4466554400e3";

/** A saved mapping as fn_erpnext_mapping_snapshot hands it, with its two lists. */
const MAPPING_ROW = {
  version: 2,
  receivable_account: "Debtors - EC",
  income_account: "Sales - EC",
  tax_account: null,
  energy_item: "ELEC",
  service_charge_item: null,
  line_shape: "quantity",
  customer_group: null,
  territory: null,
  customer_contact: false,
  cost_centers: [{ microgrid_id: MG, cost_center: "Site - EC" }],
  tier_items: [],
};

/** Books that hold everything MAPPING_ROW names, filtered by name as the books' database would. */
const BOOKS: Record<string, Record<string, unknown>[]> = {
  Company: [{ name: CONNECTION.company, default_currency: "UGX" }],
  Account: [
    { name: "Debtors - EC", company: CONNECTION.company, is_group: 0, disabled: 0, root_type: "Asset", account_type: "Receivable", account_currency: "UGX" },
    { name: "Sales - EC", company: CONNECTION.company, is_group: 0, disabled: 0, root_type: "Income", account_type: "", account_currency: "UGX" },
  ],
  Item: [{ name: "ELEC", disabled: 0, is_sales_item: 1, has_variants: 0, is_stock_item: 0, stock_uom: "kWh" }],
  "Cost Center": [{ name: "Site - EC", company: CONNECTION.company, is_group: 0, disabled: 0 }],
};
async function booksList(doctype: string, query: { filters: Record<string, unknown> }) {
  const filter = query.filters.name;
  const wanted = Array.isArray(filter) ? (filter[1] as string[]) : [filter as string];
  return (BOOKS[doctype] ?? []).filter((row) => wanted.includes(row.name as string));
}

const request = (method: "PUT" | "POST", path: string, body: unknown) =>
  new NextRequest(`http://localhost/api/organizations/${ORG}/erpnext/${path}`, {
    method,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
const runTest = (id = ORG, body: unknown = {}) => test(request("POST", "test", body), { params: Promise.resolve({ id }) });
const runSave = (body: unknown, id = ORG) => save(request("PUT", "connection", body), { params: Promise.resolve({ id }) });

beforeEach(() => {
  vi.clearAllMocks();
  mocks.authorize.mockResolvedValue({ ok: true, user: { id: USER }, roles: [] });
  mocks.enabled.mockResolvedValue(true);
  // No mapping saved unless a test saves one.
  mocks.mappingRead.mockResolvedValue({ data: null, error: null });
  mocks.connectionRead.mockResolvedValue({ data: CONNECTION, error: null });
  mocks.serviceRpc.mockImplementation(async (fn: string) => {
    if (fn === "fn_erpnext_connection_secret") return { data: "s3cret-value", error: null };
    if (fn === "fn_erpnext_connection_verified") return { data: { ...CONNECTION, verified_version: 3, verified_at: "now" }, error: null };
    throw new Error(`unexpected ${fn}`);
  });
  mocks.books.loggedUser.mockResolvedValue("mgm-integration@example.test");
  mocks.books.list.mockResolvedValue([{ name: CONNECTION.company }]);
  mocks.books.doctypeMeta.mockImplementation(async (doctype: string) => (doctype === "Customer" ? CUSTOMER : INVOICE));
});

afterEach(async () => {
  await resetMgmRuntimeForTests();
});

/** Every answer is checked for the books' words. */
async function body(response: Response): Promise<Record<string, unknown>> {
  const text = await response.text();
  expect(text).not.toContain(SECRET_TEXT);
  expect(text).not.toContain("s3cret-value");
  return JSON.parse(text) as Record<string, unknown>;
}

describe("POST /api/organizations/[id]/erpnext/test", () => {
  it("keeps the books' deadline well inside the route's time", () => {
    expect(TEST_DEADLINE_MS + 5_000).toBeLessThanOrEqual(maxDuration * 1000);
  });

  it("checks the id and the body before anything", async () => {
    const bad = await runTest("nope");
    expect(bad.status).toBe(400);
    expect(await body(bad)).toMatchObject({ code: "erpnext_invalid_org", field: "org_id" });
    expect((await runTest(ORG, { org_id: ORG })).status).toBe(400);
    expect(mocks.authorize).not.toHaveBeenCalled();
  });

  it.each([
    ["no session", { ok: false, reason: "unauthenticated" }, 401, "erpnext_unauthenticated"],
    ["another organization's manager", { ok: false, reason: "forbidden" }, 403, "erpnext_forbidden"],
  ])("answers %s as the composer does, before any service client", async (_label, access, status, code) => {
    mocks.authorize.mockResolvedValueOnce(access);
    const res = await runTest();
    expect(res.status).toBe(status);
    expect(await body(res)).toMatchObject({ code });
    expect(mocks.enabled).not.toHaveBeenCalled();
    expect(mocks.service).not.toHaveBeenCalled();
    expect(mocks.clientMade).not.toHaveBeenCalled();
  });

  it("answers the gate's 409 and 503 before any service client", async () => {
    mocks.enabled.mockResolvedValueOnce(false);
    const off = await runTest();
    expect(off.status).toBe(409);
    expect(await body(off)).toMatchObject({ code: "erpnext_disabled" });
    mocks.enabled.mockRejectedValueOnce(new Error("unreadable"));
    const unknown = await runTest();
    expect(unknown.status).toBe(503);
    expect(await body(unknown)).toMatchObject({ code: "erpnext_gate_unavailable" });
    expect(mocks.service).not.toHaveBeenCalled();
  });

  it("refuses with no connection saved before any service client, and disposes", async () => {
    mocks.connectionRead.mockResolvedValue({ data: null, error: null });
    const res = await runTest();
    expect(res.status).toBe(409);
    expect(await body(res)).toMatchObject({ code: "erpnext_not_connected" });
    expect(mocks.connectionRead).toHaveBeenCalledWith(
      "erpnext_connections",
      expect.not.stringContaining("secret"),
      "org_id",
      ORG
    );
    expect(mocks.service).not.toHaveBeenCalled();
    expect(mocks.disposed).toHaveBeenCalledTimes(1);
  });

  it("asks for the secret of exactly what was read, and refuses when it changed meanwhile", async () => {
    mocks.serviceRpc.mockResolvedValueOnce({ data: null, error: null });
    const res = await runTest();
    expect(res.status).toBe(409);
    expect(await body(res)).toMatchObject({ code: "erpnext_connection_changed" });
    expect(mocks.serviceRpc).toHaveBeenCalledWith("fn_erpnext_connection_secret", {
      _org_id: ORG,
      _version: 3,
      _base_url: CONNECTION.base_url,
      _api_key: CONNECTION.api_key,
    });
    expect(mocks.clientMade).not.toHaveBeenCalled();
    expect(mocks.disposed).toHaveBeenCalledTimes(1);
  });

  it("passes books set up for MGM and records the version read as verified, with the person as the actor", async () => {
    const res = await runTest();
    expect(res.status).toBe(200);
    expect(await body(res)).toMatchObject({
      passed: true,
      findings: [],
      recorded: "verified",
      mapping: { state: "not_saved", findings: [], error: null },
      message: "The connection works, and the books are set up for MGM. Save the account mapping next.",
    });
    // The mapping and the connection are read as the person, before any service client.
    expect(mocks.mappingRead).toHaveBeenCalledWith({ _org_id: ORG });
    expect(mocks.connectionRead.mock.calls.map(([table]) => table)).toEqual(["erpnext_connections"]);
    expect(mocks.connectionRead.mock.invocationCallOrder[0]).toBeGreaterThan(mocks.mappingRead.mock.invocationCallOrder[0]);
    expect(mocks.service.mock.invocationCallOrder[0]).toBeGreaterThan(mocks.connectionRead.mock.invocationCallOrder[0]);
    expect(mocks.clientMade).toHaveBeenCalledWith(
      { baseUrl: CONNECTION.base_url, apiKey: CONNECTION.api_key, apiSecret: "s3cret-value" },
      expect.objectContaining({ timeoutMs: expect.any(Number) })
    );
    expect(mocks.serviceRpc).toHaveBeenLastCalledWith("fn_erpnext_connection_verified", {
      _org_id: ORG,
      _version: 3,
      _ok: true,
      _actor: USER,
    });
    // Every call to the books carries the test's deadline.
    expect(mocks.books.loggedUser.mock.calls[0][0]).toEqual({ signal: expect.any(AbortSignal) });
    expect(mocks.disposed).toHaveBeenCalledTimes(1);
  });

  it("answers what is missing as closed codes, and records the connection unverified", async () => {
    mocks.books.loggedUser.mockResolvedValueOnce("Administrator");
    mocks.books.list.mockResolvedValueOnce([{ name: SECRET_TEXT }]);
    mocks.books.doctypeMeta.mockImplementation(async (doctype: string) =>
      doctype === "Customer" ? { autoname: SECRET_TEXT, fields: [] } : INVOICE
    );
    const res = await runTest();
    expect(res.status).toBe(422);
    expect(await body(res)).toMatchObject({
      passed: false,
      code: "erpnext_setup_incomplete",
      findings: ["integration_user_is_administrator", "company_missing", "customer_source_id_missing"],
      recorded: "unverified",
    });
    expect(mocks.serviceRpc).toHaveBeenLastCalledWith("fn_erpnext_connection_verified", {
      _org_id: ORG,
      _version: 3,
      _ok: false,
      _actor: USER,
    });
  });

  it("records a refused key as unverified, and a passing failure not at all", async () => {
    mocks.books.loggedUser.mockRejectedValueOnce(new ErpnextError("erpnext_unauthorized"));
    const refused = await runTest();
    expect(refused.status).toBe(502);
    expect(await body(refused)).toMatchObject({
      code: "erpnext_test_failed",
      reason: "erpnext_unauthorized",
      recorded: "unverified",
    });
    expect(mocks.serviceRpc).toHaveBeenLastCalledWith("fn_erpnext_connection_verified", expect.objectContaining({ _ok: false }));

    mocks.serviceRpc.mockClear();
    mocks.books.loggedUser.mockRejectedValueOnce(new ErpnextError("erpnext_timeout"));
    const slow = await runTest();
    expect(slow.status).toBe(502);
    expect(await body(slow)).toMatchObject({ code: "erpnext_test_failed", reason: "erpnext_timeout", recorded: "unchanged" });
    expect(mocks.serviceRpc.mock.calls.map(([fn]) => fn)).toEqual(["fn_erpnext_connection_secret"]);
    expect(mocks.disposed).toHaveBeenCalledTimes(2);
  });

  it("answers a record refused by the database by its DETAIL, and disposes", async () => {
    mocks.serviceRpc.mockImplementation(async (fn: string) =>
      fn === "fn_erpnext_connection_secret"
        ? { data: "s3cret-value", error: null }
        : { data: null, error: { code: "55000", details: "erpnext_connection_changed", message: SECRET_TEXT } }
    );
    const res = await runTest();
    expect(res.status).toBe(409);
    expect(await body(res)).toMatchObject({ code: "erpnext_connection_changed" });
    expect(mocks.disposed).toHaveBeenCalledTimes(1);
  });

  it("records a 403 or 404 at sign-in as unverified only when Frappe named the exception", async () => {
    for (const code of ["erpnext_forbidden", "erpnext_not_found"] as const) {
      // A firewall's or maintenance page's refusal: nothing recorded.
      mocks.serviceRpc.mockClear();
      mocks.books.loggedUser.mockRejectedValueOnce(new ErpnextError(code));
      const proxied = await runTest();
      expect(proxied.status).toBe(502);
      expect(await body(proxied)).toMatchObject({ code: "erpnext_test_failed", reason: code, recorded: "unchanged" });
      expect(mocks.serviceRpc.mock.calls.map(([fn]) => fn)).toEqual(["fn_erpnext_connection_secret"]);

      // Frappe's own PermissionError or DoesNotExistError: unverified.
      mocks.serviceRpc.mockClear();
      mocks.books.loggedUser.mockRejectedValueOnce(new ErpnextError(code, { frappeException: true }));
      const refused = await runTest();
      expect(refused.status).toBe(502);
      expect(await body(refused)).toMatchObject({ code: "erpnext_test_failed", reason: code, recorded: "unverified" });
      expect(mocks.serviceRpc).toHaveBeenLastCalledWith(
        "fn_erpnext_connection_verified",
        expect.objectContaining({ _ok: false, _actor: USER })
      );
    }
  });

  describe("on something unexpected", () => {
    let logged: ReturnType<typeof vi.spyOn>;
    beforeEach(() => {
      logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
    });
    afterEach(() => {
      logged.mockRestore();
    });

    /** The fixed 503, with only the error's name logged. */
    async function expectUnavailable(res: Response, name: string) {
      expect(res.status).toBe(503);
      expect(await body(res)).toEqual({
        error: "Could not finish testing the ERPNext connection. Retry the request.",
        code: "erpnext_test_unavailable",
      });
      expect(logged).toHaveBeenCalledTimes(1);
      expect(logged).toHaveBeenCalledWith("MGM erpnext connection test failed", { name });
      expect(JSON.stringify(logged.mock.calls)).not.toContain(SECRET_TEXT);
      expect(mocks.disposed).toHaveBeenCalledTimes(1);
    }

    it("answers a service client that cannot be made with a fixed 503, before calling the books", async () => {
      mocks.service.mockImplementationOnce(() => {
        throw new Error(`Missing service role settings ${SECRET_TEXT}`);
      });
      await expectUnavailable(await runTest(), "Error");
      expect(mocks.clientMade).not.toHaveBeenCalled();
    });

    it("answers a step that throws what is not the books' error with a fixed 503, recording nothing", async () => {
      mocks.books.list.mockRejectedValueOnce(new TypeError(`a bug ${SECRET_TEXT}`));
      await expectUnavailable(await runTest(), "TypeError");
      expect(mocks.serviceRpc.mock.calls.map(([fn]) => fn)).toEqual(["fn_erpnext_connection_secret"]);
    });
  });
});

describe("POST /api/organizations/[id]/erpnext/test, with a mapping saved", () => {
  beforeEach(() => {
    mocks.mappingRead.mockResolvedValue({ data: MAPPING_ROW, error: null });
    mocks.books.list.mockImplementation(booksList);
  });

  it("checks the mapping once the connection passes, within the test's deadline, and passes books that hold it", async () => {
    const res = await runTest();
    expect(res.status).toBe(200);
    expect(await body(res)).toMatchObject({
      passed: true,
      recorded: "verified",
      mapping: { state: "checked", findings: [], error: null },
    });
    const doctypes = mocks.books.list.mock.calls.map(([doctype]) => doctype);
    expect(doctypes.sort()).toEqual(["Account", "Company", "Company", "Cost Center", "Item", "UOM"]);
    const signals = new Set(mocks.books.list.mock.calls.map(([, , options]) => (options as { signal: AbortSignal }).signal));
    expect(signals.size).toBe(1);
  });

  it("answers what the books cannot take as 422, keeping the connection verified", async () => {
    mocks.books.list.mockImplementation(async (doctype: string, query: { filters: Record<string, unknown> }) =>
      doctype === "Cost Center" ? [{ name: "Site - EC", company: "Other Ltd", is_group: 0, disabled: 0 }] : booksList(doctype, query)
    );
    const res = await runTest();
    expect(res.status).toBe(422);
    expect(await body(res)).toMatchObject({
      passed: false,
      code: "erpnext_mapping_incomplete",
      recorded: "verified",
      mapping: { state: "checked", findings: [{ field: "cost_center", problem: "wrong_company", microgridId: MG }] },
      error: "The connection works, but the books cannot take what the mapping names for 1 cost centre.",
    });
    expect(mocks.serviceRpc).toHaveBeenLastCalledWith("fn_erpnext_connection_verified", expect.objectContaining({ _ok: true }));
  });

  it("answers a failed mapping check as 502 at the mapping stage, without the books' words", async () => {
    mocks.books.list.mockImplementation(async (doctype: string, query: { filters: Record<string, unknown> }) => {
      if (doctype === "Item") throw new ErpnextError("erpnext_forbidden");
      return booksList(doctype, query);
    });
    const res = await runTest();
    expect(res.status).toBe(502);
    expect(await body(res)).toMatchObject({
      code: "erpnext_test_failed",
      stage: "mapping",
      reason: "erpnext_forbidden",
      recorded: "verified",
    });
  });

  it("records the connection before checking the mapping", async () => {
    await runTest();
    const recorded = mocks.serviceRpc.mock.calls.findIndex(([fn]) => fn === "fn_erpnext_connection_verified");
    const order = mocks.serviceRpc.mock.invocationCallOrder[recorded];
    const mappingCalls = mocks.books.list.mock.calls
      .map(([doctype], i) => ({ doctype, at: mocks.books.list.mock.invocationCallOrder[i] }))
      .filter(({ doctype }) => doctype !== "Company");
    expect(mappingCalls.length).toBeGreaterThan(0);
    for (const { at } of mappingCalls) expect(at).toBeGreaterThan(order);
  });

  it("answers a mapping check stopped by what is not the books' error as 503 at the mapping stage, the connection recorded", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      mocks.books.list.mockImplementation(async (doctype: string, query: { filters: Record<string, unknown> }) => {
        if (doctype === "Cost Center") throw new TypeError(`a bug ${SECRET_TEXT}`);
        return booksList(doctype, query);
      });
      const res = await runTest();
      expect(res.status).toBe(503);
      expect(await body(res)).toEqual({
        passed: false,
        findings: [],
        recorded: "verified",
        mapping: { state: "unavailable", findings: [], error: null },
        error: "The connection works, but the mapping's check stopped on something unexpected. Try again later.",
        code: "erpnext_test_unavailable",
        stage: "mapping",
      });
      expect(mocks.serviceRpc).toHaveBeenLastCalledWith("fn_erpnext_connection_verified", expect.objectContaining({ _ok: true }));
      expect(logged).toHaveBeenCalledWith("MGM erpnext mapping check failed", { name: "TypeError" });
      expect(JSON.stringify(logged.mock.calls)).not.toContain(SECRET_TEXT);
      expect(mocks.disposed).toHaveBeenCalledTimes(1);
    } finally {
      logged.mockRestore();
    }
  });

  it("does not check the mapping when the connection does not pass", async () => {
    mocks.books.loggedUser.mockResolvedValueOnce("Administrator");
    const res = await runTest();
    expect(res.status).toBe(422);
    expect(await body(res)).toMatchObject({ code: "erpnext_setup_incomplete", mapping: { state: "not_reached" } });
    expect(mocks.books.list.mock.calls.map(([doctype]) => doctype)).toEqual(["Company"]);
  });

  it("answers a mapping it cannot read by its DETAIL, before any service client", async () => {
    mocks.mappingRead.mockResolvedValue({ data: null, error: { code: "42501", details: "erpnext_forbidden", message: SECRET_TEXT } });
    const res = await runTest();
    expect(res.status).toBe(403);
    expect(await body(res)).toMatchObject({ code: "erpnext_forbidden" });
    expect(mocks.service).not.toHaveBeenCalled();
    expect(mocks.disposed).toHaveBeenCalledTimes(1);
  });
});

describe("PUT /api/organizations/[id]/erpnext/mapping", () => {
  const GOOD = {
    receivable_account: "Debtors - EC",
    income_account: "Sales - EC",
    tax_account: " ",
    energy_item: "ELEC",
    line_shape: "amount",
    cost_centers: [{ microgrid_id: MG, cost_center: "Site - EC" }],
    tier_items: [{ tier: 1, item: "ELEC-T1" }],
  };
  const runSaveMapping = (payload: unknown, id = ORG) =>
    saveMapping(request("PUT", "mapping", payload), { params: Promise.resolve({ id }) });

  beforeEach(() => {
    mocks.personRpc.mockResolvedValue({ data: { ...MAPPING_ROW, org_id: ORG, version: 3 }, error: null });
  });

  it("checks the id and the body before anything", async () => {
    expect((await runSaveMapping(GOOD, "nope")).status).toBe(400);
    expect((await runSaveMapping({ ...GOOD, org_id: ORG })).status).toBe(400);
    expect((await runSaveMapping({ ...GOOD, line_shape: "both" })).status).toBe(400);
    expect((await runSaveMapping({ ...GOOD, tier_items: [{ tier: 21, item: "X" }] })).status).toBe(400);
    expect(mocks.authorize).not.toHaveBeenCalled();
  });

  it("saves the whole mapping with the person's own client, blank names as none, and calls neither the service role nor the books", async () => {
    const res = await runSaveMapping(GOOD);
    expect(res.status).toBe(200);
    expect(await body(res)).toEqual({
      version: 3,
      cost_centers: 1,
      tier_items: 1,
      message: "Saved. Test the connection to check the mapping against the books.",
    });
    expect(mocks.personRpc).toHaveBeenCalledWith("fn_erpnext_save_mapping", {
      _org_id: ORG,
      _receivable_account: "Debtors - EC",
      _income_account: "Sales - EC",
      _tax_account: null,
      _energy_item: "ELEC",
      _service_charge_item: null,
      _line_shape: "amount",
      _customer_group: null,
      _territory: null,
      _customer_contact: false,
      _cost_centers: [{ microgrid_id: MG, cost_center: "Site - EC" }],
      _tier_items: [{ tier: 1, item: "ELEC-T1" }],
    });
    expect(mocks.service).not.toHaveBeenCalled();
    expect(mocks.clientMade).not.toHaveBeenCalled();
    expect(mocks.disposed).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["a microgrid of another organization", "22023", "erpnext_microgrid_not_in_org", 400, "cost_centers"],
    ["a name the database refuses", "22023", "erpnext_invalid_energy_item", 400, "energy_item"],
    ["no connection saved", "55000", "erpnext_not_connected", 409, undefined],
  ])("answers %s by its DETAIL, never the database's words", async (_label, code, detail, status, field) => {
    mocks.personRpc.mockResolvedValueOnce({ data: null, error: { code, details: detail, message: SECRET_TEXT } });
    const res = await runSaveMapping(GOOD);
    expect(res.status).toBe(status);
    const answer = await body(res);
    expect(answer).toMatchObject({ code: detail });
    expect(answer.field).toBe(field);
    expect(mocks.disposed).toHaveBeenCalledTimes(1);
  });

  it("answers the composer's refusals, and the plugin turned off since composing, before writing", async () => {
    mocks.authorize.mockResolvedValueOnce({ ok: false, reason: "forbidden" });
    expect((await runSaveMapping(GOOD)).status).toBe(403);
    mocks.enabled.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    const off = await runSaveMapping(GOOD);
    expect(off.status).toBe(409);
    expect(await body(off)).toMatchObject({ code: "erpnext_disabled" });
    expect(mocks.personRpc).not.toHaveBeenCalled();
  });
});

describe("PUT /api/organizations/[id]/erpnext/connection", () => {
  const GOOD = {
    base_url: "https://books.example.test",
    company: "Example Company Ltd",
    api_key: "abc123key",
    api_secret: "s3cret-value",
  };

  beforeEach(() => {
    mocks.personRpc.mockResolvedValue({ data: { ...CONNECTION, version: 4 }, error: null });
  });

  it("checks the id and the body before anything", async () => {
    expect((await runSave(GOOD, "nope")).status).toBe(400);
    expect((await runSave({ ...GOOD, org_id: ORG })).status).toBe(400);
    expect((await runSave({ ...GOOD, company: 3 })).status).toBe(400);
    expect(mocks.authorize).not.toHaveBeenCalled();
  });

  it("saves with the person's own client, never the service role, and never answers the secret", async () => {
    const res = await runSave(GOOD);
    expect(res.status).toBe(200);
    expect(await body(res)).toEqual({
      base_url: CONNECTION.base_url,
      company: CONNECTION.company,
      version: 4,
      verified: false,
      message: "Saved. Test the connection before ERPNext records anything.",
    });
    expect(mocks.personRpc).toHaveBeenCalledWith("fn_erpnext_save_connection", {
      _org_id: ORG,
      _base_url: GOOD.base_url,
      _company: GOOD.company,
      _api_key: GOOD.api_key,
      _api_secret: GOOD.api_secret,
    });
    expect(mocks.service).not.toHaveBeenCalled();
    expect(mocks.disposed).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["left out", {}],
    ["blank", { api_secret: "" }],
  ])("sends no secret when it is %s, so the saved one is kept", async (_label, secret) => {
    const rest = { base_url: GOOD.base_url, company: GOOD.company, api_key: GOOD.api_key };
    await runSave({ ...rest, ...secret });
    expect(mocks.personRpc).toHaveBeenCalledWith("fn_erpnext_save_connection", {
      _org_id: ORG,
      _base_url: GOOD.base_url,
      _company: GOOD.company,
      _api_key: GOOD.api_key,
    });
  });

  it("answers a refusal by its DETAIL with its field, never the database's words", async () => {
    mocks.personRpc.mockResolvedValueOnce({
      data: null,
      error: { code: "22023", details: "erpnext_secret_required", message: SECRET_TEXT },
    });
    const res = await runSave(GOOD);
    expect(res.status).toBe(400);
    expect(await body(res)).toEqual({
      error: "Enter the API secret for this address.",
      code: "erpnext_secret_required",
      field: "api_secret",
    });
    expect(mocks.disposed).toHaveBeenCalledTimes(1);
  });

  it("answers the plugin turned off since composing with the gate's 409", async () => {
    mocks.enabled.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    const res = await runSave(GOOD);
    expect(res.status).toBe(409);
    expect(await body(res)).toMatchObject({ code: "erpnext_disabled" });
    expect(mocks.personRpc).not.toHaveBeenCalled();
  });
});
