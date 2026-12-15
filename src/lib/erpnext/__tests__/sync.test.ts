/**
 * The erpnext-sync job (RFC #494 § 4.4, § 5.3, § 7; § 14 amendments 1, 2,
 * 3, 5 and 8; the decisions of 14 December 2026 on #494, item 4), run with
 * books and a repository faked in memory (./sync-fakes.ts) and the mapping
 * check faked out (its own tests are mapping-check.test.ts):
 *
 *   - a customer created before its invoice, the invoice drafted in MGM's
 *     own naming series, and nothing ever submitted;
 *   - a customer updated only when it carries this tenant's source id, and
 *     its contact details sent only when the mapping turns them on;
 *   - nothing created twice: a document found by its source id, or refused
 *     as a duplicate, is adopted; a recorded name is read back, and one the
 *     books no longer hold blocks the posting;
 *   - a draft whose totals disagree blocked after its name is recorded;
 *   - transient failures retried, a rejection blocking one posting, and the
 *     books refusing the connection or the role releasing the posting and
 *     stopping the organization;
 *   - the deadline releasing what was claimed and not started;
 *   - held and skipped bills; the organization's stops (no mapping, no
 *     secret, a mapping the books cannot use, the plugin off);
 *   - the cut-over, the caps and the scan's cursor; a run's outcome.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../mapping-check", async (original) => ({
  ...(await original<typeof import("../mapping-check")>()),
  checkMapping: vi.fn(),
}));

import type { CustomerAccount } from "@/lib/community-management/customer-accounts";
import type { IssuedInvoice, IssuedInvoiceQuery } from "@/lib/billing/issued-invoices";
import { checkMapping } from "../mapping-check";
import { ErpnextError } from "../errors";
import { MGM_INVOICE_SERIES, SOURCE_ID_FIELD, sourceId } from "../source-id";
import { ErpnextSync, SYNC_LIMITS } from "../sync";
import { runErpnextSync } from "../sync-run";
import { ErpnextSyncError, type DueOrganization } from "../sync-repository";
import {
  FakeBooks,
  FakeRepository,
  MAPPING,
  ORG,
  account,
  billId,
  dueOrganization,
  invoice,
  tenantId,
} from "./sync-fakes";

const check = vi.mocked(checkMapping);

function harness(options: {
  bills?: IssuedInvoice[];
  accounts?: CustomerAccount[];
  org?: Partial<DueOrganization>;
  deadline?: number;
  now?: () => number;
} = {}) {
  const bills = options.bills ?? [invoice(1)];
  const accounts = options.accounts ?? bills.map((b) => account(Number(b.tenantId.slice(-12))));
  const repo = new FakeRepository([dueOrganization(options.org)]);
  if (options.org?.cutoverDate !== undefined) repo.cutover = options.org.cutoverDate;
  if (options.org?.invoicesMode === "off") repo.invoicesOn = false;
  for (const bill of bills) repo.bills.set(bill.id, { tenantId: bill.tenantId, issueDate: bill.issueDate });
  const books = new FakeBooks();
  const issuedInvoices = {
    list: vi.fn(async (query: IssuedInvoiceQuery) =>
      bills
        .filter((b) => b.issueDate !== null && b.issueDate >= query.issuedOnOrAfter && (!query.afterId || b.id > query.afterId))
        .sort((a, b) => (a.id < b.id ? -1 : 1))
        .slice(0, query.limit)
    ),
    get: vi.fn(async (ids: readonly string[]) => bills.filter((b) => ids.includes(b.id))),
  };
  const customerAccounts = {
    get: vi.fn(async (ids: readonly string[], opts: { withContact?: boolean } = {}) =>
      accounts
        .filter((a) => ids.includes(a.tenantId))
        .map((a) => {
          const { contact, ...rest } = a;
          return opts.withContact ? { ...rest, contact: contact ?? { email: null, phone: null } } : rest;
        })
    ),
  };
  const run = () =>
    runErpnextSync({
      repository: repo,
      withOrganization: async (organizationId, work) => {
        await work({ issuedInvoices, customerAccounts, sync: new ErpnextSync(repo, organizationId, () => true) });
        return { ok: true };
      },
      deadline: options.deadline ?? Number.MAX_SAFE_INTEGER,
      now: options.now,
      makeClient: () => books,
      billUrl: (bill) => `https://mgm.example.test/microgrids/${bill.microgridId}/billing/${bill.period.id}`,
    });
  return { repo, books, run, issuedInvoices, customerAccounts };
}

const lastMark = (repo: FakeRepository) => repo.marks[repo.marks.length - 1];

beforeEach(() => {
  check.mockResolvedValue({ findings: [], companyCurrency: "UGX" });
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  vi.clearAllMocks();
  vi.restoreAllMocks();
});

describe("a customer and its invoice", () => {
  it("creates the customer, then drafts its invoice in MGM's own series, and submits nothing", async () => {
    const { repo, books, run, issuedInvoices } = harness();
    const result = await run();

    expect(result.outcome).toBe("succeeded");
    expect(issuedInvoices.list).toHaveBeenCalledWith({ issuedOnOrAfter: "2026-12-01", limit: SYNC_LIMITS.SCAN_PAGE });
    const [customer] = books.all("Customer");
    expect(customer).toMatchObject({ customer_name: "Tenant 1", [SOURCE_ID_FIELD]: sourceId(ORG, "customer", tenantId(1)) });
    const [draft] = books.all("Sales Invoice");
    expect(draft).toMatchObject({
      naming_series: MGM_INVOICE_SERIES,
      customer: "Tenant 1",
      docstatus: 0,
      [SOURCE_ID_FIELD]: sourceId(ORG, "sales_invoice", billId(1)),
    });
    expect(draft.name).toMatch(/^MGM-2026-/);
    expect(String(draft.remarks)).toContain("https://mgm.example.test/microgrids/");
    expect(repo.posting("customer", tenantId(1))).toMatchObject({ status: "posted", remoteName: "Tenant 1" });
    expect(repo.posting("sales_invoice", billId(1))).toMatchObject({ status: "drafted", remoteName: draft.name, createVersion: 1 });
    expect(books.count("submit")).toBe(0);
    expect(result.counts).toMatchObject({ organizations: 1, customers_created: 1, invoices_drafted: 1, claimed: 2 });
    expect(lastMark(repo)).toEqual({ code: null, scanAfterId: null });
  });

  it("sends a customer's contact details only when the mapping turns them on (§ 14 amendment 3)", async () => {
    const contact = { email: "t1@test.local", phone: "+256700000001" };
    const off = harness({ accounts: [account(1, { contact })] });
    await off.run();
    expect(off.customerAccounts.get).toHaveBeenCalledWith([tenantId(1)], { withContact: false });
    expect(off.books.all("Customer")[0]).not.toHaveProperty("email_id");
    expect(off.books.all("Customer")[0]).not.toHaveProperty("mobile_no");

    const on = harness({ accounts: [account(1, { contact })] });
    on.repo.mapping = { ...MAPPING, customerContact: true };
    await on.run();
    expect(on.customerAccounts.get).toHaveBeenCalledWith([tenantId(1)], { withContact: true });
    expect(on.books.all("Customer")[0]).toMatchObject({ email_id: contact.email, mobile_no: contact.phone });
  });

  it("adopts its own customer found by source id, and updates only what changed", async () => {
    const { repo, books, run } = harness();
    books.put("Customer", {
      name: "CUST-0001",
      customer_name: "An old name",
      customer_type: "Individual",
      tax_id: "",
      [SOURCE_ID_FIELD]: sourceId(ORG, "customer", tenantId(1)),
    });
    const result = await run();
    expect(books.count("insertDraft", "Customer")).toBe(0);
    expect(books.calls.find((c) => c.method === "update")).toMatchObject({ name: "CUST-0001", fields: { customer_name: "Tenant 1" } });
    expect(repo.posting("customer", tenantId(1))).toMatchObject({ status: "posted", remoteName: "CUST-0001" });
    expect(books.all("Sales Invoice")[0]).toMatchObject({ customer: "CUST-0001" });
    expect(result.counts).toMatchObject({ customers_adopted: 1, customers_updated: 1 });
  });

  it("never updates a customer that does not carry this tenant's source id (§ 14 amendment 2)", async () => {
    const { repo, books, run } = harness({ org: { invoicesMode: "off" } });
    // A customer staff linked the tenant to: the posting names it, its source id is not this tenant's.
    books.put("Customer", { name: "Linked Co", customer_name: "Linked Company Ltd", customer_type: "Company" });
    repo.add("customer", tenantId(1), { remoteName: "Linked Co" });
    await run();
    expect(books.count("update")).toBe(0);
    expect(books.count("insertDraft")).toBe(0);
    expect(books.all("Customer")[0]).toMatchObject({ customer_name: "Linked Company Ltd" });
    expect(repo.posting("customer", tenantId(1))).toMatchObject({ status: "posted" });
  });

  it("refreshes the customer before its invoice is created; a refused update does not stop the invoice", async () => {
    const { repo, books, run } = harness({ accounts: [account(1, { name: "Renamed Tenant" })] });
    books.put("Customer", { name: "CUST-1", customer_name: "Tenant 1", customer_type: "Individual", tax_id: "", [SOURCE_ID_FIELD]: sourceId(ORG, "customer", tenantId(1)) });
    repo.add("customer", tenantId(1), { status: "posted", remoteName: "CUST-1" });
    repo.add("sales_invoice", billId(1), { customerPostingId: `customer:${tenantId(1)}` });
    books.fail("update", "erpnext_rejected", { times: 1 });
    const result = await run();
    expect(result.counts).toMatchObject({ customers_update_failed: 1, invoices_drafted: 1 });
    expect(repo.posting("sales_invoice", billId(1))).toMatchObject({ status: "drafted" });
  });

  it("blocks the customer the books no longer hold, and has its invoices wait for it", async () => {
    const { repo, books, run } = harness({ bills: [invoice(1), invoice(2, { tenantId: tenantId(1) })] });
    repo.add("customer", tenantId(1), { status: "posted", remoteName: "Gone" });
    repo.add("sales_invoice", billId(1), { customerPostingId: `customer:${tenantId(1)}` });
    const result = await run();
    expect(books.count("insertDraft")).toBe(0);
    // Both invoices were in one claim; the customer is blocked once.
    expect(repo.posting("customer", tenantId(1))).toMatchObject({ status: "blocked", lastCode: "remote_missing", remoteName: "Gone" });
    for (const n of [1, 2]) {
      expect(repo.posting("sales_invoice", billId(n))).toMatchObject({ status: "pending", attempts: 0, lastCode: "customer_missing", claimedBy: false });
    }
    expect(result.counts).toMatchObject({ blocked: 1, released: 2 });
    // Not claimed again while the customer is blocked.
    const reads = books.count("getDoc", "Customer");
    await run();
    expect(books.count("getDoc", "Customer")).toBe(reads);

    // Once the customer is posted again, the invoices go on by themselves.
    books.put("Customer", { name: "Back", customer_name: "Tenant 1", customer_type: "Individual", tax_id: "", [SOURCE_ID_FIELD]: sourceId(ORG, "customer", tenantId(1)) });
    Object.assign(repo.posting("customer", tenantId(1))!, { status: "posted", remoteName: "Back", lastCode: null });
    await run();
    expect(repo.posting("sales_invoice", billId(1))).toMatchObject({ status: "drafted" });
    expect(repo.posting("sales_invoice", billId(2))).toMatchObject({ status: "drafted" });
  });
});

describe("nothing is created twice", () => {
  it("adopts a document the books refuse as a duplicate", async () => {
    const { repo, books, run } = harness({ org: { invoicesMode: "off" } });
    const source = sourceId(ORG, "customer", tenantId(1));
    books.put("Customer", { name: "CUST-RACE", customer_name: "Tenant 1", customer_type: "Individual", tax_id: "", [SOURCE_ID_FIELD]: source });
    // Not there when first looked for; there when the insert is tried.
    vi.spyOn(books, "findBySourceId").mockResolvedValueOnce(null);
    const result = await run();
    expect(books.count("insertDraft")).toBe(1);
    expect(repo.posting("customer", tenantId(1))).toMatchObject({ status: "posted", remoteName: "CUST-RACE" });
    expect(result.counts.customers_adopted).toBe(1);
  });

  it("blocks a duplicate it cannot find again", async () => {
    const { repo, books, run } = harness({ org: { invoicesMode: "off" } });
    books.fail("insertDraft", "erpnext_duplicate", { times: 1 });
    await run();
    expect(repo.posting("customer", tenantId(1))).toMatchObject({ status: "blocked", lastCode: "duplicate_unresolved" });
  });

  it("reads a recorded name back and never creates it again; a name the books no longer hold blocks the posting", async () => {
    const kept = harness({ org: { invoicesMode: "off" } });
    kept.books.put("Customer", { name: "CUST-9", customer_name: "Tenant 1", customer_type: "Individual", tax_id: "", [SOURCE_ID_FIELD]: sourceId(ORG, "customer", tenantId(1)) });
    kept.repo.add("customer", tenantId(1), { remoteName: "CUST-9", createVersion: 1 });
    await kept.run();
    expect(kept.books.count("insertDraft")).toBe(0);
    expect(kept.books.count("findBySourceId")).toBe(0);
    expect(kept.repo.posting("customer", tenantId(1))).toMatchObject({ status: "posted" });

    const gone = harness();
    gone.repo.add("customer", tenantId(1), { status: "posted", remoteName: "CUST-1" });
    gone.books.put("Customer", { name: "CUST-1", customer_name: "Tenant 1", customer_type: "Individual", tax_id: "", [SOURCE_ID_FIELD]: sourceId(ORG, "customer", tenantId(1)) });
    gone.repo.add("sales_invoice", billId(1), { customerPostingId: `customer:${tenantId(1)}`, remoteName: "MGM-2026-00009", createVersion: 1 });
    await gone.run();
    expect(gone.books.count("insertDraft")).toBe(0);
    expect(gone.repo.posting("sales_invoice", billId(1))).toMatchObject({ status: "blocked", lastCode: "remote_missing" });
  });

  it("after a create of unknown result, looks first and adopts what the books hold", async () => {
    const { repo, books, run } = harness();
    repo.add("customer", tenantId(1), { status: "posted", remoteName: "Tenant 1" });
    books.put("Customer", { name: "Tenant 1", customer_name: "Tenant 1", customer_type: "Individual", tax_id: "", [SOURCE_ID_FIELD]: sourceId(ORG, "customer", tenantId(1)) });
    repo.add("sales_invoice", billId(1), { customerPostingId: `customer:${tenantId(1)}`, createVersion: 1 });
    books.put("Sales Invoice", {
      name: "MGM-2026-00042",
      docstatus: 0,
      currency: "UGX",
      net_total: 6000,
      total_taxes_and_charges: 1080,
      grand_total: 7080,
      [SOURCE_ID_FIELD]: sourceId(ORG, "sales_invoice", billId(1)),
    });
    const result = await run();
    expect(books.count("insertDraft")).toBe(0);
    expect(repo.posting("sales_invoice", billId(1))).toMatchObject({ status: "drafted", remoteName: "MGM-2026-00042" });
    expect(result.counts.invoices_adopted).toBe(1);
  });

  it("adopts, and does not block, a document whose insert timed out once the same secret is saved and tested again (D4)", async () => {
    for (const elsewhere of [false, true]) {
      const { repo, books, run } = harness({ org: { invoicesMode: "off" } });
      // The books create the customer, but the answer never arrives.
      const insert = books.insertDraft.bind(books);
      vi.spyOn(books, "insertDraft").mockImplementationOnce(async (doctype, fields) => {
        await insert(doctype, fields);
        throw new ErpnextError("erpnext_timeout");
      });
      const first = await run();
      expect(first.counts).toMatchObject({ retried: 1 });
      expect(repo.posting("customer", tenantId(1))).toMatchObject({ status: "pending", remoteName: null, createVersion: 1 });

      // The same secret saved again adds 1 to the version; a test verifies it.
      repo.connectionVersion = 2;
      const books2 = elsewhere ? { baseUrl: "https://other.example.test", company: repo.connectionBooks.company } : repo.connectionBooks;
      repo.connectionBooks = books2;
      Object.assign(repo.orgs[0], { connectionVersion: 2, baseUrl: books2.baseUrl });
      const second = await run();
      if (elsewhere) {
        // Sent to other books: whether it reached the books meant is not known.
        expect(repo.posting("customer", tenantId(1))).toMatchObject({ status: "blocked", lastCode: "connection_changed", remoteName: null });
        expect(second.counts).toMatchObject({ blocked: 1, customers_adopted: 0 });
      } else {
        expect(repo.posting("customer", tenantId(1))).toMatchObject({ status: "posted", remoteName: "Tenant 1", createVersion: 2 });
        expect(second.counts).toMatchObject({ customers_adopted: 1, customers_created: 0, blocked: 0 });
      }
      expect(books.count("insertDraft")).toBe(1);
      expect(books.all("Customer")).toHaveLength(1);
    }
  });

  it.each(["customer", "sales_invoice"] as const)(
    "records the %s a create of unknown result left in the books before blocking it whose record is gone",
    async (kind) => {
      const { repo, books, run, issuedInvoices, customerAccounts } = harness();
      const recordId = kind === "customer" ? tenantId(1) : billId(1);
      if (kind === "customer") {
        customerAccounts.get.mockResolvedValue([]);
      } else {
        issuedInvoices.get.mockResolvedValue([]);
        repo.add("customer", tenantId(1), { status: "posted", remoteName: "Tenant 1" });
      }
      const posting = repo.add(kind, recordId, {
        createVersion: 1,
        customerPostingId: kind === "sales_invoice" ? `customer:${tenantId(1)}` : null,
      });
      const doctype = kind === "customer" ? "Customer" : "Sales Invoice";
      books.put(doctype, { name: "LEFT-1", docstatus: 0, [SOURCE_ID_FIELD]: sourceId(ORG, kind, recordId) });
      await run();
      expect(posting).toMatchObject({ status: "blocked", lastCode: "source_missing", remoteName: "LEFT-1" });
      expect(books.count("insertDraft")).toBe(0);

      // With no create of unknown result, nothing is looked for.
      const plain = harness();
      if (kind === "customer") plain.customerAccounts.get.mockResolvedValue([]);
      else {
        plain.issuedInvoices.get.mockResolvedValue([]);
        plain.repo.add("customer", tenantId(1), { status: "posted", remoteName: "Tenant 1" });
      }
      const other = plain.repo.add(kind, recordId, { customerPostingId: kind === "sales_invoice" ? `customer:${tenantId(1)}` : null });
      await plain.run();
      expect(other).toMatchObject({ status: "blocked", lastCode: "source_missing", remoteName: null });
      expect(plain.books.count("findBySourceId", doctype)).toBe(0);
    }
  );

  it("counts an invoice someone submitted in the books as posted, and a cancelled one as needing attention (D8)", async () => {
    for (const [docstatus, status, code] of [
      [1, "posted", null],
      [2, "blocked", "remote_cancelled"],
    ] as const) {
      const { repo, books, run } = harness();
      repo.add("customer", tenantId(1), { status: "posted", remoteName: "Tenant 1" });
      repo.add("sales_invoice", billId(1), { customerPostingId: `customer:${tenantId(1)}`, remoteName: "MGM-2026-00007" });
      books.put("Sales Invoice", {
        name: "MGM-2026-00007",
        docstatus,
        currency: "UGX",
        net_total: 6000,
        total_taxes_and_charges: 1080,
        grand_total: 7080,
        [SOURCE_ID_FIELD]: sourceId(ORG, "sales_invoice", billId(1)),
      });
      await run();
      expect(repo.posting("sales_invoice", billId(1))).toMatchObject({ status, lastCode: code });
    }
  });
});

describe("what the books answer", () => {
  it("blocks a draft whose totals disagree, after its name is recorded", async () => {
    const { repo, books, run } = harness();
    books.skewNextInvoice = 1;
    await run();
    const posting = repo.posting("sales_invoice", billId(1))!;
    expect(posting).toMatchObject({ status: "blocked", lastCode: "total_mismatch" });
    expect(posting.remoteName).toBe(books.all("Sales Invoice")[0].name);
    expect(books.count("submit")).toBe(0);
  });

  it("retries a transient failure, and takes no invoice whose customer is not recorded", async () => {
    const { repo, books, run } = harness();
    books.fail("findBySourceId", "erpnext_timeout", { doctype: "Customer", times: 1 });
    const result = await run();
    expect(repo.posting("customer", tenantId(1))).toMatchObject({ status: "pending", attempts: 1, lastCode: "erpnext_timeout" });
    expect(repo.posting("sales_invoice", billId(1))).toMatchObject({ status: "pending", attempts: 0 });
    expect(result.counts).toMatchObject({ retried: 1, claimed: 1 });
    expect(lastMark(repo)?.code).toBe("erpnext_timeout");
  });

  it("stops the organization when the books stop answering after the mapping check, releasing the rest of the claim", async () => {
    const bills = [1, 2, 3, 4, 5].map((n) => invoice(n));
    const { repo, books, run } = harness({ bills, org: { invoicesMode: "off" } });
    const find = books.findBySourceId.bind(books);
    let calls = 0;
    vi.spyOn(books, "findBySourceId").mockImplementation(async (doctype, source) => {
      calls += 1;
      if (calls === 2) throw new ErpnextError("erpnext_timeout");
      return find(doctype, source);
    });
    const result = await run();
    expect(repo.postings.map((p) => [p.status, p.attempts, p.lastCode])).toEqual([
      ["posted", 1, null],
      ["pending", 1, "erpnext_timeout"],
      ["pending", 0, null],
      ["pending", 0, null],
      ["pending", 0, null],
    ]);
    expect(result.counts).toMatchObject({ claimed: 5, customers_created: 1, retried: 1, released_unstarted: 3 });
    expect(calls).toBe(2);
    expect(lastMark(repo)?.code).toBe("erpnext_timeout");
  });

  it("blocks the one posting the books reject, no longer a create of unknown result, and goes on with the next", async () => {
    const { repo, books, run } = harness({ bills: [invoice(1), invoice(2)], org: { invoicesMode: "off" } });
    books.fail("insertDraft", "erpnext_rejected", { doctype: "Customer", times: 1 });
    await run();
    // The books created nothing, so the create's connection version is cleared with the block.
    expect(repo.posting("customer", tenantId(1))).toMatchObject({ status: "blocked", lastCode: "erpnext_rejected", createVersion: null });
    expect(repo.posting("customer", tenantId(2))).toMatchObject({ status: "posted" });
  });

  it.each(["erpnext_forbidden", "erpnext_bad_response", "erpnext_unauthorized", "erpnext_not_found"] as const)(
    "on %s settles the posting to wait with its attempt counted, leaves the others untouched and stops the organization",
    async (code) => {
      const { repo, books, run } = harness({ bills: [invoice(1), invoice(2), invoice(3)], org: { invoicesMode: "off" } });
      books.fail("insertDraft", code, { doctype: "Customer" });
      const result = await run();
      expect(books.count("insertDraft")).toBe(1);
      const [first, ...rest] = repo.postings;
      expect(first).toMatchObject({ status: "pending", attempts: 1, lastCode: code, claimedBy: false });
      for (const posting of rest) expect(posting).toMatchObject({ status: "pending", attempts: 0, claimedBy: false });
      expect(lastMark(repo)?.code).toBe(code);
      expect(result.counts).toMatchObject({ released: 1, failed: 0 });
      expect(result.outcome).toBe("succeeded");
    }
  );

  it("fails, after its 8th attempt, a posting the books always refuse for the organization, so it stops the organization no longer", async () => {
    const { repo, books, run } = harness({ bills: [invoice(1)], org: { invoicesMode: "off" } });
    repo.add("customer", tenantId(1), { attempts: 7 });
    books.fail("getDoc", "erpnext_forbidden", { doctype: "Customer" });
    repo.postings[0].remoteName = "CUST-HIDDEN";
    const result = await run();
    expect(repo.posting("customer", tenantId(1))).toMatchObject({ status: "failed", attempts: 8, lastCode: "erpnext_forbidden" });
    expect(result.counts).toMatchObject({ failed: 1, released: 0 });
  });

  it("blocks, and does not stop the organization for, a recorded invoice whose docstatus Frappe never answers", async () => {
    const { repo, books, run } = harness();
    repo.add("customer", tenantId(1), { status: "posted", remoteName: "Tenant 1" });
    books.put("Customer", { name: "Tenant 1", customer_name: "Tenant 1", customer_type: "Individual", tax_id: "", [SOURCE_ID_FIELD]: sourceId(ORG, "customer", tenantId(1)) });
    repo.add("sales_invoice", billId(1), { customerPostingId: `customer:${tenantId(1)}`, remoteName: "MGM-2026-00007" });
    books.put("Sales Invoice", {
      name: "MGM-2026-00007",
      docstatus: 7,
      currency: "UGX",
      net_total: 6000,
      total_taxes_and_charges: 1080,
      grand_total: 7080,
      [SOURCE_ID_FIELD]: sourceId(ORG, "sales_invoice", billId(1)),
    });
    await run();
    expect(repo.posting("sales_invoice", billId(1))).toMatchObject({ status: "blocked", lastCode: "erpnext_rejected" });
    expect(lastMark(repo)?.code).toBeNull();
  });
});

describe("the run's limits", () => {
  it("at the deadline, releases what it claimed and did not start, attempts not counted", async () => {
    let t = 0;
    const { repo, run } = harness({ bills: [invoice(1), invoice(2), invoice(3)], org: { invoicesMode: "off" }, deadline: 100, now: () => t });
    const settle = repo.settle.bind(repo);
    vi.spyOn(repo, "settle").mockImplementation(async (id, s) => {
      t = 200;
      return settle(id, s);
    });
    const result = await run();
    expect(repo.postings.map((p) => [p.status, p.attempts, p.claimedBy])).toEqual([
      ["posted", 1, false],
      ["pending", 0, false],
      ["pending", 0, false],
    ]);
    expect(result.counts).toMatchObject({ claimed: 3, released_unstarted: 2 });
    expect(lastMark(repo)?.code).toBe("incomplete");
  });

  it("when the database says something changed just before a create, releases the posting and creates nothing", async () => {
    const { repo, books, run } = harness({ org: { invoicesMode: "off" } });
    repo.beginCreateAnswer = "stale";
    await run();
    expect(books.count("insertDraft")).toBe(0);
    expect(repo.posting("customer", tenantId(1))).toMatchObject({ status: "pending", attempts: 0 });
    expect(lastMark(repo)?.code).toBe("stale");
  });

  it("claims five at a time, at most fifty of an organization, and keeps the scan's place", async () => {
    const bills = Array.from({ length: 2001 }, (_, i) => invoice(i + 1));
    const { repo, run, issuedInvoices } = harness({ bills, org: { invoicesMode: "off" } });
    const claim = vi.spyOn(repo, "claim");
    const result = await run();
    expect(issuedInvoices.list).toHaveBeenCalledTimes(SYNC_LIMITS.SCAN_PAGES);
    expect(result.counts).toMatchObject({ bills_scanned: 2000, scan_truncated: 1, customers_enqueued: 2000, customers_created: 50 });
    expect(claim.mock.calls.every(([, , , , limit]) => limit <= SYNC_LIMITS.CLAIM)).toBe(true);
    expect(lastMark(repo)).toEqual({ code: "incomplete", scanAfterId: billId(2000) });

    // The next run goes on from there.
    repo.orgs[0] = { ...repo.orgs[0], scanAfterId: billId(2000) };
    issuedInvoices.list.mockClear();
    await run();
    expect(issuedInvoices.list.mock.calls[0][0]).toMatchObject({ afterId: billId(2000) });
  });
});

describe("held, skipped and the organization's stops", () => {
  it("holds a bill not yet numbered or with no cost centre, and skips one with nothing to charge", async () => {
    const empty = invoice(2, { lines: [], serviceCharge: 0, net: 0, tax: 0, total: 0 });
    const unnumbered = invoice(1, { readiness: "not_issued", number: null });
    const { repo, run } = harness({ bills: [unnumbered, empty] });
    await run();
    expect(repo.posting("sales_invoice", billId(1))).toMatchObject({ status: "held", lastCode: "invoice_not_issued", attempts: 0 });
    expect(repo.posting("sales_invoice", billId(2))).toMatchObject({ status: "skipped", lastCode: "invoice_empty" });

    const unmapped = harness();
    unmapped.repo.mapping = { ...MAPPING, costCenters: {} };
    await unmapped.run();
    expect(unmapped.repo.posting("sales_invoice", billId(1))).toMatchObject({ status: "held", lastCode: "cost_center_unmapped" });
  });

  it("stops before the books when no mapping is saved, or the secret no longer matches", async () => {
    const noMapping = harness();
    noMapping.repo.mapping = null;
    await noMapping.run();
    expect(lastMark(noMapping.repo)?.code).toBe("mapping_required");

    const noSecret = harness();
    noSecret.repo.secret = null;
    await noSecret.run();
    expect(lastMark(noSecret.repo)?.code).toBe("connection_changed");
    expect(check).not.toHaveBeenCalled();
    for (const h of [noMapping, noSecret]) {
      expect(h.books.calls).toEqual([]);
      expect(h.repo.postings.every((p) => p.attempts === 0)).toBe(true);
    }
  });

  it("claims nothing when the mapping check finds something or fails", async () => {
    check.mockResolvedValueOnce({ findings: [{ field: "energy_item", problem: "missing" }], companyCurrency: "UGX" });
    const invalid = harness();
    const result = await invalid.run();
    expect(lastMark(invalid.repo)?.code).toBe("mapping_invalid");
    expect(result.counts.organizations_mapping_invalid).toBe(1);

    check.mockResolvedValueOnce({ findings: [], companyCurrency: null, error: { code: "erpnext_unauthorized" } });
    const refused = harness();
    await refused.run();
    expect(lastMark(refused.repo)?.code).toBe("erpnext_unauthorized");
    for (const h of [invalid, refused]) {
      expect(h.books.calls).toEqual([]);
      expect(h.repo.postings.every((p) => p.attempts === 0 && p.status === "pending")).toBe(true);
    }
  });

  it("claims nothing when mgm_source_id is no longer a unique Data field on Customer or Sales Invoice, or the check fails (D35)", async () => {
    const changes: [string, { fieldtype: string; unique: boolean } | null][] = [
      ["Customer", { fieldtype: "Data", unique: false }],
      ["Sales Invoice", null],
      ["Sales Invoice", { fieldtype: "Int", unique: true }],
    ];
    for (const [doctype, field] of changes) {
      const h = harness();
      h.books.sourceIdField[doctype] = field;
      const result = await h.run();
      expect(lastMark(h.repo)?.code, doctype).toBe("source_id_invalid");
      expect(result.counts).toMatchObject({ organizations_source_id_invalid: 1, claimed: 0 });
      expect(h.books.calls.every((c) => c.method === "doctypeMeta")).toBe(true);
      expect(h.repo.postings.every((p) => p.attempts === 0 && p.status === "pending")).toBe(true);
    }

    const down = harness();
    down.books.fail("doctypeMeta", "erpnext_unavailable", { doctype: "Customer" });
    await down.run();
    expect(lastMark(down.repo)?.code).toBe("erpnext_unavailable");
    expect(down.books.count("insertDraft")).toBe(0);
    expect(down.repo.postings.every((p) => p.attempts === 0 && p.status === "pending")).toBe(true);

    // Set up as the connection test wants it, the run checks both doctypes and goes on.
    const ok = harness();
    await ok.run();
    expect(ok.books.calls.filter((c) => c.method === "doctypeMeta").map((c) => c.doctype)).toEqual(["Customer", "Sales Invoice"]);
    expect(ok.repo.posting("sales_invoice", billId(1))).toMatchObject({ status: "drafted" });
  });

  it("records nothing for an organization whose plugin went off before the secret was read", async () => {
    const h = harness();
    h.repo.secretError = new ErpnextSyncError("off", "erpnext_disabled");
    const result = await h.run();
    expect(h.repo.marks).toEqual([]);
    expect(result.counts).toMatchObject({ organizations: 0, organizations_skipped: 1 });
  });

  it("holds, counted, the invoices of a customer that needs a person, and takes them again once it is posted (D32)", async () => {
    const { repo, books, run } = harness({ bills: [invoice(1), invoice(2, { tenantId: tenantId(1) })] });
    repo.add("customer", tenantId(1), { status: "blocked", lastCode: "erpnext_rejected" });
    for (const n of [1, 2]) repo.add("sales_invoice", billId(n), { customerPostingId: `customer:${tenantId(1)}` });
    const result = await run();
    for (const n of [1, 2]) {
      expect(repo.posting("sales_invoice", billId(n))).toMatchObject({ status: "held", lastCode: "customer_blocked", attempts: 0 });
    }
    expect(result.counts).toMatchObject({ held: 2, invoices_customer_blocked: 2, claimed: 0 });
    expect(books.count("insertDraft")).toBe(0);

    // Held, they are not taken again while the customer still needs a person.
    const second = await run();
    expect(second.counts).toMatchObject({ held: 0, claimed: 0 });

    // A failed customer holds them as well; once posted again (a person's retry), they go on by themselves.
    Object.assign(repo.posting("customer", tenantId(1))!, { status: "failed", lastCode: "attempts_exhausted" });
    await run();
    expect(repo.posting("sales_invoice", billId(1))).toMatchObject({ status: "held", lastCode: "customer_blocked" });
    books.put("Customer", { name: "Tenant 1", customer_name: "Tenant 1", customer_type: "Individual", tax_id: "", [SOURCE_ID_FIELD]: sourceId(ORG, "customer", tenantId(1)) });
    Object.assign(repo.posting("customer", tenantId(1))!, { status: "posted", remoteName: "Tenant 1", lastCode: null });
    await run();
    for (const n of [1, 2]) expect(repo.posting("sales_invoice", billId(n))).toMatchObject({ status: "drafted" });
  });

  it("skips, counted, an invoice whose bill the cut-over moved past, and takes it again if the cut-over moves back (D33)", async () => {
    const { repo, books, run } = harness({ bills: [invoice(1), invoice(2, { issueDate: "2026-12-05" })] });
    repo.add("customer", tenantId(1), { status: "posted", remoteName: "Tenant 1" });
    repo.add("customer", tenantId(2), { status: "posted", remoteName: "Tenant 2" });
    books.put("Customer", { name: "Tenant 1", customer_name: "Tenant 1", customer_type: "Individual", tax_id: "", [SOURCE_ID_FIELD]: sourceId(ORG, "customer", tenantId(1)) });
    repo.add("sales_invoice", billId(1), { customerPostingId: `customer:${tenantId(1)}` });
    repo.add("sales_invoice", billId(2), { customerPostingId: `customer:${tenantId(2)}`, status: "held", lastCode: "cost_center_unmapped" });
    // The cut-over moved later than both bills since they were enqueued.
    repo.cutover = "2026-12-10";
    repo.orgs[0] = { ...repo.orgs[0], cutoverDate: "2026-12-10" };
    const result = await run();
    for (const n of [1, 2]) {
      expect(repo.posting("sales_invoice", billId(n))).toMatchObject({ status: "skipped", lastCode: "before_cutover", attempts: 0 });
    }
    expect(result.counts).toMatchObject({ skipped: 2, invoices_before_cutover: 2, claimed: 0 });
    expect(books.count("insertDraft")).toBe(0);

    // Moved back, the first bill is taken again and drafted; the second is still before it.
    repo.cutover = "2026-12-01";
    repo.orgs[0] = { ...repo.orgs[0], cutoverDate: "2026-12-01" };
    repo.bills.set(billId(2), { tenantId: tenantId(2), issueDate: "2026-11-30" });
    await run();
    expect(repo.posting("sales_invoice", billId(1))).toMatchObject({ status: "drafted" });
    expect(repo.posting("sales_invoice", billId(2))).toMatchObject({ status: "skipped", lastCode: "before_cutover" });
  });

  it("looks for an invoice sent before whose bill is now before the cut-over, and skips it at begin_create when the books hold none (D33)", async () => {
    const { repo, books, run } = harness();
    repo.add("customer", tenantId(1), { status: "posted", remoteName: "Tenant 1" });
    books.put("Customer", { name: "Tenant 1", customer_name: "Tenant 1", customer_type: "Individual", tax_id: "", [SOURCE_ID_FIELD]: sourceId(ORG, "customer", tenantId(1)) });
    repo.add("sales_invoice", billId(1), { customerPostingId: `customer:${tenantId(1)}`, createVersion: 1 });
    repo.cutover = "2026-12-10";
    const result = await run();
    expect(books.count("findBySourceId", "Sales Invoice")).toBe(1);
    expect(books.count("insertDraft")).toBe(0);
    expect(repo.posting("sales_invoice", billId(1))).toMatchObject({ status: "skipped", lastCode: "before_cutover", claimedBy: false });
    expect(result.counts).toMatchObject({ claimed: 1, skipped: 1, invoices_before_cutover: 1 });
    expect(lastMark(repo)?.code).toBeNull();
  });

  it("leaves out a bill issued before the cut-over", async () => {
    const h = harness({ bills: [invoice(1, { issueDate: "2026-11-30" }), invoice(2)] });
    const result = await h.run();
    expect(h.repo.posting("customer", tenantId(1))).toBeUndefined();
    expect(h.repo.posting("sales_invoice", billId(2))).toMatchObject({ status: "drafted" });
    expect(result.counts.bills_scanned).toBe(1);
  });
});

describe("a run", () => {
  it("fails when it cannot read what is due", async () => {
    const h = harness();
    vi.spyOn(h.repo, "due").mockRejectedValueOnce(new ErpnextSyncError("down", null));
    expect(await h.run()).toMatchObject({ outcome: "failed", errorCode: "due_failed" });
  });

  it("fails when an organization's part throws, releasing what it claimed and recording the failure", async () => {
    const h = harness({ bills: [invoice(1), invoice(2)], org: { invoicesMode: "off" } });
    vi.spyOn(h.repo, "recordRemote").mockRejectedValueOnce(new ErpnextSyncError("refused", "worker_lease_not_live"));
    const result = await h.run();
    expect(result).toMatchObject({ outcome: "failed", errorCode: "organization_failed" });
    expect(result.counts.organizations_failed).toBe(1);
    expect(lastMark(h.repo)?.code).toBe("organization_failed");
    expect(h.repo.posting("customer", tenantId(2))).toMatchObject({ attempts: 0, claimedBy: false });
  });

  it("settles a posting MGM's own step fails for with mgm_error, goes on with the rest, and succeeds (D34)", async () => {
    const h = harness({ bills: [invoice(1), invoice(2), invoice(3)], org: { invoicesMode: "off" } });
    // A reader's refusal for the first posting, a database function's for the second.
    h.customerAccounts.get.mockRejectedValueOnce(new ErpnextSyncError("reader refused", null));
    vi.spyOn(h.repo, "recordRemote").mockRejectedValueOnce(new ErpnextSyncError("refused", "erpnext_remote_conflict"));
    const result = await h.run();
    expect(result.outcome).toBe("succeeded");
    expect(h.repo.posting("customer", tenantId(1))).toMatchObject({ status: "pending", attempts: 1, lastCode: "mgm_error", claimedBy: false });
    expect(h.repo.posting("customer", tenantId(2))).toMatchObject({ status: "pending", attempts: 1, lastCode: "mgm_error", claimedBy: false });
    expect(h.repo.posting("customer", tenantId(3))).toMatchObject({ status: "posted" });
    expect(result.counts).toMatchObject({ posting_errors: 2, retried: 2, organizations: 1, organizations_failed: 0 });
    expect(lastMark(h.repo)?.code).toBeNull();
  });

  it("fails a posting MGM's own step fails for after its 8th attempt, and still fails the organization when its lease has gone or the settle is refused (D34)", async () => {
    const h = harness({ bills: [invoice(1)], org: { invoicesMode: "off" } });
    h.repo.add("customer", tenantId(1), { attempts: 7 });
    h.customerAccounts.get.mockRejectedValueOnce(new Error("bug"));
    const result = await h.run();
    expect(h.repo.posting("customer", tenantId(1))).toMatchObject({ status: "failed", attempts: 8, lastCode: "mgm_error" });
    expect(result.counts).toMatchObject({ posting_errors: 1, failed: 1 });
    expect(result.outcome).toBe("succeeded");

    const refused = harness({ bills: [invoice(1)], org: { invoicesMode: "off" } });
    refused.customerAccounts.get.mockRejectedValueOnce(new ErpnextSyncError("refused", null));
    vi.spyOn(refused.repo, "settle").mockRejectedValueOnce(new ErpnextSyncError("refused", "erpnext_posting_settled"));
    const failed = await refused.run();
    expect(failed).toMatchObject({ outcome: "failed", errorCode: "organization_failed" });
    expect(lastMark(refused.repo)?.code).toBe("organization_failed");
  });

  it("skips an organization whose scope was not opened, or past the deadline", async () => {
    const h = harness();
    const result = await runErpnextSync({
      repository: h.repo,
      withOrganization: async () => ({ ok: false, reason: "plugin_off" }),
      deadline: Number.MAX_SAFE_INTEGER,
    });
    expect(result).toMatchObject({ outcome: "succeeded", counts: { organizations: 0, organizations_skipped: 1 } });
    const late = await runErpnextSync({
      repository: h.repo,
      withOrganization: async () => {
        throw new Error("never opened");
      },
      deadline: 0,
    });
    expect(late.counts.organizations_skipped).toBe(1);
  });
});
