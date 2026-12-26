/**
 * PUT /api/organizations/[id]/erpnext/selection, POST
 * /api/organizations/[id]/erpnext/postings/[postingId]/retry and GET
 * /api/organizations/[id]/erpnext/postings/[postingId]/document (RFC #494
 * § 6.3; ADR-012 D15, D19, D20), through the real composers and
 * capability, with the session's authorization, the plugin state and the
 * person's Supabase client replaced. What is tested: the ids and body
 * checked first, the composers' refusals answered as they are, each write
 * calling its function with the caller's own client and answering closed
 * codes, the document link reading stored rows only (no gate asked, no
 * service client), and each composition disposed.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const ORG = "660e8400-e29b-41d4-a716-4466554400e1";
const USER = "660e8400-e29b-41d4-a716-4466554400e2";
const POSTING = "660e8400-e29b-41d4-a716-4466554400e4";

const mocks = vi.hoisted(() => ({
  authorize: vi.fn(),
  enabled: vi.fn(),
  read: vi.fn(),
  rpc: vi.fn(),
  service: vi.fn(),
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

/** A query builder that records its table and filters, and answers what `mocks.read` gives for them. */
function query(table: string) {
  const filters: Record<string, unknown> = {};
  const builder: Record<string, unknown> = {};
  const chain = (name: string) => (...args: unknown[]) => {
    if (name === "eq") filters[args[0] as string] = args[1];
    return builder;
  };
  for (const name of ["select", "eq", "in", "not", "or", "order", "limit", "returns", "lt"]) builder[name] = chain(name);
  builder.maybeSingle = async () => mocks.read(table, filters);
  builder.then = (resolve: (v: unknown) => unknown, reject: (e: unknown) => unknown) =>
    Promise.resolve(mocks.read(table, filters)).then(resolve, reject);
  return builder;
}

vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({ from: (table: string) => query(table), rpc: (fn: string, args: unknown) => mocks.rpc(fn, args) }),
}));
vi.mock("@/lib/supabase/service", () => ({
  createServiceClient: () => {
    mocks.service();
    throw new Error("no service client on these routes");
  },
}));

import { resetMgmRuntimeForTests } from "@/lib/runtime/root";
import { PUT as saveSelection } from "../selection/route";
import { POST as retry } from "../postings/[postingId]/retry/route";
import { GET as openDocument } from "../postings/[postingId]/document/route";

const CONNECTION = {
  org_id: ORG,
  base_url: "https://books.example.test",
  company: "Example Company Ltd",
  api_key: "abc123key",
  version: 3,
  verified_at: "2026-12-14T10:00:00Z",
  verified_version: 3,
  customers_mode: "on",
  invoices_mode: "draft",
  cutover_date: "2026-12-01",
};

const RECORDED = {
  id: POSTING,
  kind: "sales_invoice",
  source_id: "660e8400-e29b-41d4-a716-4466554400e5",
  status: "drafted",
  attempt_count: 1,
  next_retry_at: null,
  last_error_code: null,
  remote_doctype: "Sales Invoice",
  remote_name: "MGM-2026-00012",
  connection_version: 3,
  create_base_url: CONNECTION.base_url,
  create_company: CONNECTION.company,
  customer_posting_id: null,
  updated_at: "2026-12-14T10:15:00.123456+00:00",
  retried_at: null,
};

const json = (method: "PUT" | "POST", path: string, body: unknown) =>
  new NextRequest(`http://localhost/api/organizations/${ORG}/erpnext/${path}`, {
    method,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
const runSelection = (body: unknown, id = ORG) => saveSelection(json("PUT", "selection", body), { params: Promise.resolve({ id }) });
const runRetry = (postingId = POSTING, body: unknown = {}) =>
  retry(json("POST", `postings/${postingId}/retry`, body), { params: Promise.resolve({ id: ORG, postingId }) });
const runDocument = (postingId = POSTING, headers: Record<string, string> = {}) =>
  openDocument(new NextRequest(`http://localhost/api/organizations/${ORG}/erpnext/postings/${postingId}/document`, { headers }), {
    params: Promise.resolve({ id: ORG, postingId }),
  });
const PAGE = { Accept: "text/html,application/xhtml+xml,*/*;q=0.8" };

let posting: Record<string, unknown> | null;
let connection: Record<string, unknown> | null;

beforeEach(() => {
  vi.clearAllMocks();
  posting = RECORDED;
  connection = CONNECTION;
  mocks.authorize.mockResolvedValue({ ok: true, user: { id: USER }, roles: [] });
  mocks.enabled.mockResolvedValue(true);
  // The mapping is read through fn_erpnext_mapping_snapshot (20261214120000): none saved.
  mocks.rpc.mockResolvedValue({ data: null, error: null });
  mocks.read.mockImplementation(async (table: string, filters: Record<string, unknown>) => {
    if (table === "erpnext_postings") return { data: filters.id === POSTING ? posting : null, error: null };
    if (table === "erpnext_connections") return { data: connection, error: null };
    return { data: null, error: null };
  });
});

afterEach(async () => {
  await resetMgmRuntimeForTests();
});

describe("PUT /api/organizations/[id]/erpnext/selection", () => {
  it("refuses a malformed id and an unknown field before anything else", async () => {
    expect((await runSelection({ customers_mode: "on", invoices_mode: "off" }, "not-a-uuid")).status).toBe(400);
    const unknown = await runSelection({ customers_mode: "on", invoices_mode: "off", post: true });
    expect(unknown.status).toBe(400);
    expect(mocks.authorize).not.toHaveBeenCalled();
  });

  it("answers the composer's refusals: no access, and the plugin off", async () => {
    mocks.authorize.mockResolvedValueOnce({ ok: false, reason: "forbidden" });
    expect((await runSelection({ customers_mode: "on", invoices_mode: "off" })).status).toBe(403);
    mocks.enabled.mockResolvedValueOnce(false);
    const off = await runSelection({ customers_mode: "on", invoices_mode: "off" });
    expect([off.status, (await off.json()).code]).toEqual([409, "erpnext_disabled"]);
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it("saves the selection with the caller's own client, leaving out a date not given, and asks for the signals again", async () => {
    // With both kinds off, the only selection the function saves without a date (D2).
    mocks.rpc.mockResolvedValue({ data: { ...CONNECTION, customers_mode: "off", invoices_mode: "off", cutover_date: null }, error: null });
    const response = await runSelection({ customers_mode: "off", invoices_mode: "off" });
    expect(mocks.rpc).toHaveBeenCalledWith("fn_erpnext_save_selection", {
      _org_id: ORG,
      _customers_mode: "off",
      _invoices_mode: "off",
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      customers_mode: "off",
      invoices_mode: "off",
      cutover_date: null,
      message: "Saved. MGM records nothing in ERPNext now.",
      signals: true,
    });
    expect(mocks.disposed).toHaveBeenCalledTimes(1);
    expect(mocks.service).not.toHaveBeenCalled();
  });

  it("passes a cut-over date, and maps the function's refusal by its DETAIL", async () => {
    mocks.rpc.mockResolvedValue({ data: null, error: { code: "55000", details: "erpnext_mapping_required", message: "db words" } });
    const response = await runSelection({ customers_mode: "on", invoices_mode: "draft", cutover_date: "2026-12-01" });
    expect(mocks.rpc).toHaveBeenCalledWith("fn_erpnext_save_selection", expect.objectContaining({ _cutover_date: "2026-12-01" }));
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: "Save the ERPNext account mapping first.", code: "erpnext_mapping_required" });
  });
});

describe("POST /api/organizations/[id]/erpnext/postings/[postingId]/retry", () => {
  it("refuses a malformed posting id and a body that is not empty", async () => {
    const bad = await runRetry("nope");
    expect([bad.status, (await bad.json()).code]).toEqual([400, "erpnext_invalid_posting"]);
    expect((await runRetry(POSTING, { force: true })).status).toBe(400);
    expect(mocks.authorize).not.toHaveBeenCalled();
  });

  it("retries the posting with the caller's own client and says what it waits for", async () => {
    mocks.rpc.mockResolvedValue({ data: [{ outcome: "retried", status: "pending", waits_for: "customer" }], error: null });
    const response = await runRetry();
    expect(mocks.rpc).toHaveBeenCalledWith("fn_erpnext_retry_posting", { _org_id: ORG, _posting_id: POSTING });
    expect(await response.json()).toEqual({
      status: "pending",
      retried: true,
      waits_for: "customer",
      message: "Queued. It waits until its customer is recorded in ERPNext.",
      signals: true,
    });
    mocks.rpc.mockResolvedValue({ data: [{ outcome: "unchanged", status: "pending", waits_for: null }], error: null });
    expect(await (await runRetry()).json()).toMatchObject({ retried: false, message: "Already waiting for the next run." });
    mocks.rpc.mockResolvedValue({ data: [{ outcome: "unchanged", status: "pending", waits_for: "backoff" }], error: null });
    expect(await (await runRetry()).json()).toMatchObject({
      retried: false,
      waits_for: "backoff",
      message: "Already waiting. Its last try failed, so the job tries it again later, within 12 hours.",
    });
    expect(mocks.service).not.toHaveBeenCalled();
  });

  it("answers the function's refusals with closed codes", async () => {
    mocks.rpc.mockResolvedValue({ data: null, error: { code: "55000", details: "erpnext_retry_other_books", message: "db words" } });
    const response = await runRetry();
    const answer = await response.json();
    expect([response.status, answer.code]).toEqual([409, "erpnext_retry_other_books"]);
    expect(JSON.stringify(answer)).not.toContain("db words");
    mocks.rpc.mockResolvedValue({ data: null, error: { code: "P0002", details: "erpnext_retry_not_found", message: "x" } });
    expect((await runRetry()).status).toBe(404);
    mocks.enabled.mockResolvedValueOnce(false);
    expect((await runRetry()).status).toBe(409);
  });
});

describe("GET /api/organizations/[id]/erpnext/postings/[postingId]/document", () => {
  it("sends the browser to the document in the books, with no referrer and no caching", async () => {
    const response = await runDocument();
    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe("https://books.example.test/app/sales-invoice/MGM-2026-00012");
    expect(response.headers.get("referrer-policy")).toBe("no-referrer");
    expect(response.headers.get("cache-control")).toBe("no-store");
    // The reader's scope, which holds billing's and community management's contracts, is disposed.
    expect(mocks.disposed).toHaveBeenCalledTimes(1);
  });

  it("encodes the document's name, and reads while ERPNext is off, asking no gate", async () => {
    posting = { ...RECORDED, kind: "customer", remote_doctype: "Customer", remote_name: "Kato / Sons & Co" };
    mocks.enabled.mockResolvedValue(false);
    const response = await runDocument();
    expect(response.headers.get("location")).toBe("https://books.example.test/app/customer/Kato%20%2F%20Sons%20%26%20Co");
    expect(mocks.enabled).not.toHaveBeenCalled();
    expect(mocks.service).not.toHaveBeenCalled();
  });

  it("answers 404 for another organization's posting, one with no name, and one the books no longer hold", async () => {
    for (const p of [null, { ...RECORDED, remote_doctype: null, remote_name: null }, { ...RECORDED, status: "blocked", last_error_code: "remote_missing" }]) {
      posting = p;
      const response = await runDocument();
      expect([response.status, (await response.json()).code]).toEqual([404, "erpnext_document_not_recorded"]);
    }
  });

  it("answers 409 for an address the books' URL check refuses, 400 for a malformed id, and the reader's refusals", async () => {
    connection = { ...CONNECTION, base_url: "http://books.example.test" };
    expect((await runDocument()).status).toBe(409);
    expect((await runDocument("x")).status).toBe(400);
    mocks.authorize.mockResolvedValueOnce({ ok: false, reason: "forbidden" });
    expect((await runDocument()).status).toBe(403);
    mocks.authorize.mockResolvedValueOnce({ ok: false, reason: "unauthenticated" });
    expect((await runDocument()).status).toBe(401);
  });

  it("sends a page navigation it refuses back to the page that explains it, never to a page of JSON", async () => {
    posting = { ...RECORDED, status: "blocked", last_error_code: "remote_missing" };
    const gone = await runDocument(POSTING, PAGE);
    expect(gone.status).toBe(303);
    expect(gone.headers.get("location")).toBe(`http://localhost/organizations/${ORG}/erpnext/postings?show=attention`);
    expect(gone.headers.get("cache-control")).toBe("no-store");
    posting = RECORDED;
    connection = { ...CONNECTION, base_url: "http://books.example.test" };
    expect((await runDocument(POSTING, PAGE)).headers.get("location")).toBe(`http://localhost/organizations/${ORG}/erpnext`);
    mocks.authorize.mockResolvedValueOnce({ ok: false, reason: "unauthenticated" });
    const signedOut = await runDocument(POSTING, PAGE);
    expect([signedOut.status, signedOut.headers.get("location")]).toEqual([303, `http://localhost/organizations/${ORG}/erpnext/postings?show=attention`]);
    // A malformed id names no page.
    expect((await runDocument("x", PAGE)).status).toBe(400);
  });
});
