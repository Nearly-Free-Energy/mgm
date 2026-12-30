/**
 * The ERPNext pages' loaders, watcher and prepare steps, with the composers
 * replaced, and with them the contracts they hand on: which composer each
 * uses (the reader, which asks no gate, except the mapping page's gated
 * one), the labels read through billing's and community management's
 * contracts alone, the refusals mapped to fixed copy, the composition
 * disposed in every outcome, the postings' query passed on, and the mapping
 * page reading the books' lists only once a connection is saved.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createFmt } from "@/lib/gui/fmt";
import type { SurfaceRequest } from "@/lib/gui/surface";

const mocks = vi.hoisted(() => ({
  reader: vi.fn(),
  gated: vi.fn(),
  disposed: vi.fn(),
  microgrids: vi.fn(),
  bills: vi.fn(),
  tenants: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("../../compose", () => ({
  composeErpnextReader: (...args: unknown[]) => mocks.reader(...args),
  composeErpnext: (...args: unknown[]) => mocks.gated(...args),
}));

import { loadAttentionSignals } from "../attention-signals";
import { loadMapping } from "../mapping";
import { loadPostings } from "../postings";
import { prepareRetryPosting } from "../prepare-retry";
import { prepareSaveSelection } from "../prepare-selection";
import { loadSetup } from "../setup";

const ORG = "0e740000-0000-4000-8000-000000000001";
const POSTING = "0e740000-0000-4000-8008-000000000001";
const NOW = new Date("2026-12-15T09:00:00Z");
const CONNECTION = {
  org_id: ORG,
  base_url: "https://books.example.test",
  company: "Example Energy Ltd",
  api_key: "k",
  version: 1,
  verified_at: "2026-12-14T10:00:00Z",
  verified_version: 1,
  customers_mode: "on",
  invoices_mode: "off",
  cutover_date: "2026-12-01",
  verified: true,
};
const COUNTS = { attention: 1, attentionByKind: { customer: 1, sales_invoice: 0 }, waiting: 0, recorded: 0, skipped: 0, named: 0, waitingBefore: 0 };

const req = (search = ""): SurfaceRequest =>
  ({
    supabase: {} as never,
    user: { id: "u", email: "m@example.test" },
    roles: [],
    organizationId: ORG,
    params: { id: ORG },
    search: new URLSearchParams(search),
    locale: "en-GB",
    now: NOW,
    fmt: createFmt({ locale: "en-GB" }),
  }) as unknown as SurfaceRequest;

let erpnext: Record<string, ReturnType<typeof vi.fn>>;

beforeEach(() => {
  vi.clearAllMocks();
  erpnext = {
    readSetup: vi.fn(async () => ({ ok: true, data: { connection: CONNECTION, mapping: null, sync: null } })),
    countPostings: vi.fn(async () => ({ ok: true, data: COUNTS })),
    listPostings: vi.fn(async () => ({ ok: true, data: { postings: [], customers: {}, next: null } })),
    getPosting: vi.fn(async () => ({
      ok: true,
      data: {
        id: POSTING,
        kind: "customer",
        source_id: "t",
        status: "blocked",
        attempt_count: 1,
        next_retry_at: null,
        last_error_code: "remote_missing",
        remote_doctype: "Customer",
        remote_name: "CUST-1",
        connection_version: null,
        create_base_url: null,
        create_company: null,
        customer_posting_id: null,
        updated_at: "2026-12-15T08:00:00Z",
        retried_at: null,
      },
    })),
    listBookOptions: vi.fn(async () => ({ ok: true, data: { error: { code: "erpnext_timeout" } } })),
  };
  const contracts = {
    issuedInvoices: { get: mocks.bills },
    customerAccounts: { get: mocks.tenants },
    organizationMicrogrids: { list: mocks.microgrids },
  };
  const composed = { ok: true, data: { erpnext, contracts, dispose: async () => mocks.disposed() } };
  mocks.reader.mockResolvedValue(composed);
  mocks.gated.mockResolvedValue(composed);
  mocks.microgrids.mockResolvedValue({ microgrids: [{ id: "0e740000-0000-4000-8002-000000000001", name: "Hillside" }], total: 612 });
  mocks.bills.mockResolvedValue([]);
  mocks.tenants.mockResolvedValue([{ tenantId: "t", microgridId: "m", name: "Example Tenant", customerType: "residential", taxId: null }]);
});

describe("the ERPNext pages' loaders", () => {
  it("the setup page reads through the reader, which asks no gate, and disposes it", async () => {
    const loaded = await loadSetup(req());
    expect(loaded.ok).toBe(true);
    // Every microgrid is counted, through community management's contract, not only the first page the mapping lists.
    expect(mocks.microgrids).toHaveBeenCalledWith({ limit: 1 });
    expect(mocks.reader).toHaveBeenCalledTimes(1);
    expect(mocks.gated).not.toHaveBeenCalled();
    expect(mocks.disposed).toHaveBeenCalledTimes(1);
  });

  it("maps a refusal to fixed copy, and disposes on a failed read", async () => {
    mocks.reader.mockResolvedValueOnce({ ok: false, status: 403, code: "erpnext_forbidden", message: "db words" });
    expect(await loadSetup(req())).toEqual({ ok: false, status: 403, message: "You do not have access to this organization's ERPNext setup." });
    erpnext.countPostings.mockResolvedValueOnce({ ok: false, status: 503, code: "erpnext_unavailable", message: "x" });
    expect(await loadSetup(req())).toMatchObject({ ok: false, status: 503 });
    expect(mocks.disposed).toHaveBeenCalledTimes(1);
    mocks.microgrids.mockRejectedValueOnce(new Error("down"));
    expect(await loadSetup(req())).toMatchObject({ ok: false, status: 503 });
    expect(mocks.disposed).toHaveBeenCalledTimes(2);
  });

  it("the mapping page uses the gated composer, answers its 409, and reads the lists only with a connection", async () => {
    mocks.gated.mockResolvedValueOnce({ ok: false, status: 409, code: "erpnext_disabled", message: "off" });
    expect(await loadMapping(req())).toMatchObject({ ok: false, status: 409 });
    expect(mocks.reader).not.toHaveBeenCalled();

    const loaded = await loadMapping(req());
    expect(loaded.ok).toBe(true);
    // The microgrids through community management's contract: the 500 the mapping takes, and one more to tell there are more.
    expect(mocks.microgrids).toHaveBeenCalledWith({ limit: 501 });
    expect(erpnext.listBookOptions).toHaveBeenCalledTimes(1);
    expect(loaded.ok && (loaded.model.ext?.data as { read: { state: string } }).read.state).toBe("failed");
    erpnext.readSetup.mockResolvedValueOnce({ ok: true, data: { connection: null, mapping: null, sync: null } });
    await loadMapping(req());
    expect(erpnext.listBookOptions).toHaveBeenCalledTimes(1);
    expect(mocks.disposed).toHaveBeenCalledTimes(2);
  });

  it("the mapping page says a connection changed while its lists were read, rather than that none is saved", async () => {
    erpnext.listBookOptions.mockResolvedValueOnce({ ok: false, status: 409, code: "erpnext_connection_changed", message: "x" } as never);
    const loaded = await loadMapping(req());
    expect(loaded.ok).toBe(true);
    if (!loaded.ok) return;
    expect((loaded.model.ext?.data as { read: { state: string } }).read.state).toBe("failed");
    expect(loaded.model.notice?.text).toContain("The connection changed while its lists were read.");
    expect(loaded.model.notice?.text).not.toContain("Save the connection");
    expect(loaded.model.actions).toHaveLength(1);
  });

  it("the postings page passes its filter and cursor on, and a malformed one as the first page of attention", async () => {
    await loadPostings(req(`show=waiting&after=${encodeURIComponent(`2026-12-15T08:00:00.123456+00:00~${POSTING}`)}`));
    expect(erpnext.listPostings).toHaveBeenLastCalledWith({
      show: "waiting",
      after: { updatedAt: "2026-12-15T08:00:00.123456+00:00", id: POSTING },
      limit: 50,
    });
    // An empty page asks the contracts for nothing.
    expect(mocks.bills).not.toHaveBeenCalled();
    expect(mocks.tenants).not.toHaveBeenCalled();
    await loadPostings(req("show=nope&after=junk"));
    expect(erpnext.listPostings).toHaveBeenLastCalledWith({ show: "attention", after: null, limit: 50 });
    expect(mocks.reader).toHaveBeenCalledTimes(2);
    expect(mocks.disposed).toHaveBeenCalledTimes(2);
  });

  it("the postings page labels its rows through the contracts: the bills, then their tenants and the customers", async () => {
    const BILL = "0e740000-0000-4000-8007-000000000001";
    const posting = (over: Record<string, unknown>) => ({
      id: POSTING,
      kind: "customer",
      source_id: "t",
      status: "posted",
      attempt_count: 1,
      next_retry_at: null,
      last_error_code: null,
      remote_doctype: "Customer",
      remote_name: "CUST-1",
      connection_version: 1,
      create_base_url: null,
      create_company: null,
      customer_posting_id: null,
      updated_at: "2026-12-15T08:00:00Z",
      retried_at: null,
      ...over,
    });
    erpnext.listPostings.mockResolvedValueOnce({
      ok: true,
      data: {
        postings: [posting({}), posting({ id: "0e740000-0000-4000-8008-000000000002", kind: "sales_invoice", source_id: BILL, remote_doctype: "Sales Invoice" })],
        customers: {},
        next: null,
      },
    });
    mocks.bills.mockResolvedValueOnce([{ id: BILL, number: "INV-2026-00001", issueDate: "2026-12-10", tenantId: "t2" }]);
    const loaded = await loadPostings(req());
    expect(loaded.ok).toBe(true);
    expect(mocks.bills).toHaveBeenCalledWith([BILL]);
    expect(mocks.tenants).toHaveBeenCalledWith(["t", "t2"]);
    // A failed contract read is the page's fixed refusal, and the composition is disposed.
    mocks.bills.mockRejectedValueOnce(new Error("db words"));
    erpnext.listPostings.mockResolvedValueOnce({ ok: true, data: { postings: [posting({ kind: "sales_invoice", source_id: BILL })], customers: {}, next: null } });
    expect(await loadPostings(req())).toMatchObject({ ok: false, status: 503 });
    expect(mocks.disposed).toHaveBeenCalledTimes(2);
  });

  it("the watcher counts the waiting postings of the kinds that are on, from a day ago, and throws on a failed read", async () => {
    await loadAttentionSignals(req());
    expect(erpnext.countPostings).toHaveBeenCalledWith({ waitingBefore: "2026-12-14T09:00:00.000Z", waitingKinds: ["customer"] });
    erpnext.readSetup.mockResolvedValueOnce({ ok: false, status: 503, code: "erpnext_unavailable", message: "x" });
    await expect(loadAttentionSignals(req())).rejects.toThrow("erpnext.attention: erpnext_unavailable");
    expect(mocks.disposed).toHaveBeenCalledTimes(2);
  });
});

describe("the ERPNext actions' steps", () => {
  it("the selection's step reads the selection as it stands, then the form's values", async () => {
    const first = await prepareSaveSelection(req(), { params: { id: ORG }, body: undefined });
    expect(first.ok && first.model.warnings).toEqual([
      "With invoices off, MGM records as customers only the tenants of bills issued on or after the cut-over date.",
    ]);
    const withValues = await prepareSaveSelection(req(), {
      params: { id: ORG },
      body: { customers_mode: "on", invoices_mode: "draft", cutover_date: "2026-12-01" },
    });
    expect(withValues.ok && withValues.model.facts.map((f) => f.value.text)).toEqual(["On", "Drafts", "1 Dec 2026"]);
    expect(withValues.ok && withValues.model.warnings[0]).toContain("drafts a sales invoice");
    const moved = await prepareSaveSelection(req(), {
      params: { id: ORG },
      body: { customers_mode: "on", invoices_mode: "off", cutover_date: "2026-11-01" },
    });
    expect(moved.ok && moved.model.facts.map((f) => [f.label, f.value.text])).toEqual([
      ["Customers", "On"],
      ["Invoices", "Off"],
      ["Cut-over date now", "1 Dec 2026"],
      ["New cut-over date", "1 Nov 2026"],
    ]);
    expect(mocks.disposed).toHaveBeenCalledTimes(3);
  });

  it("the retry's step warns that a merged customer is created again, and refuses an unknown posting", async () => {
    const step = await prepareRetryPosting(req(), { params: { id: ORG, postingId: POSTING } });
    expect(step.ok && step.model.facts[0].value.text).toBe("Customer · Example Tenant");
    expect(step.ok && step.model.warnings.join(" ")).toContain("a second customer is created for the same tenant");
    // No mapping is saved in this fixture.
    expect(step.ok && step.model.warnings.at(-1)).toBe("Nothing is recorded until the account mapping is saved.");
    erpnext.getPosting.mockResolvedValueOnce({ ok: true, data: null });
    expect(await prepareRetryPosting(req(), { params: { id: ORG, postingId: POSTING } })).toMatchObject({ ok: false, status: 404 });
    expect(await prepareRetryPosting(req(), { params: { id: ORG, postingId: "nope" } })).toMatchObject({ ok: false, status: 404 });
  });
});

describe("the posting entity's organization", () => {
  it("reads the posting's organization with the person's own client, and nothing for an id that is not one", async () => {
    const { postingOrganization } = await import("../entities");
    const eq = vi.fn(() => ({ maybeSingle: async () => ({ data: { org_id: ORG }, error: null }) }));
    const from = vi.fn(() => ({ select: () => ({ eq }) }));
    const request = { supabase: { from } } as never;
    expect(await postingOrganization(request, POSTING)).toBe(ORG);
    expect(from).toHaveBeenCalledWith("erpnext_postings");
    expect(eq).toHaveBeenCalledWith("id", POSTING);
    expect(await postingOrganization(request, "not-an-id")).toBeNull();
    expect(from).toHaveBeenCalledTimes(1);
  });
});
