/**
 * Fakes for the erpnext-sync job's tests: books that keep documents in
 * memory and answer as Frappe's REST API does for the calls the job makes,
 * and a repository that keeps one organization's postings in memory with
 * the rules of migration 20261215100000's functions, simplified to what a
 * unit test needs. The database's own rules are tested against the
 * database in src/lib/supabase/__tests__/erpnext_sync.test.ts.
 */
import type { IssuedInvoice } from "@/lib/billing/issued-invoices";
import type { CustomerAccount } from "@/lib/community-management/customer-accounts";
import type { ErpnextDoc, ErpnextDoctypeMeta } from "../client";
import { ErpnextError, type ErpnextErrorCode } from "../errors";
import type { StoredMapping } from "../mapping";
import { SOURCE_ID_FIELD, type PostingKind } from "../source-id";
import type { SyncStateCode } from "../sync-codes";
import type {
  BeginCreateAnswer,
  ClaimRow,
  CustomerMissingAnswer,
  DueOrganization,
  ErpnextSyncRepository,
  PostingStatus,
  RecordRemoteAnswer,
  Settlement,
} from "../sync-repository";

export const ORG = "0a000000-0000-4000-8000-000000000001";
export const MG = "0a000000-0000-4000-8000-0000000000a1";
export const tenantId = (n: number) => `0a000000-0000-4000-8001-${String(n).padStart(12, "0")}`;
export const billId = (n: number) => `0a000000-0000-4000-8002-${String(n).padStart(12, "0")}`;

export const MAPPING: StoredMapping = {
  version: 3,
  receivableAccount: "Debtors - EC",
  incomeAccount: "Sales - EC",
  taxAccount: "VAT - EC",
  energyItem: "ELEC",
  serviceChargeItem: "SERVICE",
  lineShape: "quantity",
  customerGroup: null,
  territory: null,
  customerContact: false,
  costCenters: { [MG]: "Site - EC" },
  tierItems: {},
};

export function account(n: number, extra: Partial<CustomerAccount> = {}): CustomerAccount {
  return { tenantId: tenantId(n), microgridId: MG, name: `Tenant ${n}`, customerType: "residential", taxId: null, ...extra };
}

/** 10 kWh at 500 = 5,000; + 1,000 service = 6,000 net; 18% = 1,080; 7,080. */
export function invoice(n: number, extra: Partial<IssuedInvoice> = {}): IssuedInvoice {
  return {
    id: billId(n),
    readiness: "ready",
    number: `RCA-2026-${String(n).padStart(5, "0")}`,
    issueDate: "2026-12-01",
    dueDate: "2026-12-09",
    tenantId: tenantId(n),
    microgridId: MG,
    communityId: "0a000000-0000-4000-8000-0000000000c1",
    period: { id: "0a000000-0000-4000-8000-0000000000d1", startDate: "2026-11-01", endDate: "2026-11-30" },
    currency: "UGX",
    lines: [{ tier: 1, label: "T1", quantityKwh: 10, ratePerKwh: 500, amount: 5000 }],
    serviceCharge: 1000,
    net: 6000,
    tax: 1080,
    taxRatePct: 18,
    total: 7080,
    ...extra,
  };
}

type Call = { method: string; doctype: string; name?: string; fields?: Record<string, unknown> };

/** Books in memory. `fail` makes the next calls of a method (or of a method on a doctype) refuse with a code. */
export class FakeBooks {
  readonly docs = new Map<string, Map<string, ErpnextDoc>>();
  readonly calls: Call[] = [];
  readonly failures: { method: string; doctype?: string; code: ErpnextErrorCode; times: number }[] = [];
  /** Changes the totals of the next Sales Invoice inserted, as books whose rounding differs would. */
  skewNextInvoice = 0;
  private counter = 0;

  fail(method: string, code: ErpnextErrorCode, options: { doctype?: string; times?: number } = {}): this {
    this.failures.push({ method, code, doctype: options.doctype, times: options.times ?? Infinity });
    return this;
  }

  put(doctype: string, doc: ErpnextDoc): ErpnextDoc {
    if (!this.docs.has(doctype)) this.docs.set(doctype, new Map());
    this.docs.get(doctype)!.set(doc.name, doc);
    return doc;
  }

  all(doctype: string): ErpnextDoc[] {
    return [...(this.docs.get(doctype)?.values() ?? [])];
  }

  private check(method: string, doctype: string): void {
    const failure = this.failures.find((f) => f.method === method && (!f.doctype || f.doctype === doctype) && f.times > 0);
    if (failure) {
      failure.times -= 1;
      throw new ErpnextError(failure.code);
    }
  }

  async getDoc(doctype: string, name: string): Promise<ErpnextDoc> {
    this.calls.push({ method: "getDoc", doctype, name });
    this.check("getDoc", doctype);
    const doc = this.docs.get(doctype)?.get(name);
    if (!doc) throw new ErpnextError("erpnext_not_found");
    return { ...doc };
  }

  async findBySourceId(doctype: string, source: string): Promise<ErpnextDoc | null> {
    this.calls.push({ method: "findBySourceId", doctype });
    this.check("findBySourceId", doctype);
    const doc = this.all(doctype).find((d) => d[SOURCE_ID_FIELD] === source);
    return doc ? { ...doc } : null;
  }

  async insertDraft(doctype: string, fields: Record<string, unknown>): Promise<ErpnextDoc> {
    this.calls.push({ method: "insertDraft", doctype, fields });
    this.check("insertDraft", doctype);
    if (this.all(doctype).some((d) => d[SOURCE_ID_FIELD] === fields[SOURCE_ID_FIELD])) {
      throw new ErpnextError("erpnext_duplicate");
    }
    this.counter += 1;
    if (doctype === "Customer") {
      return { ...this.put(doctype, { ...fields, name: String(fields.customer_name), docstatus: 0 }) };
    }
    const items = (fields.items as { qty: number; rate: number }[]) ?? [];
    const taxes = (fields.taxes as { tax_amount: number }[]) ?? [];
    const net = items.reduce((sum, item) => sum + item.qty * item.rate, 0) + this.skewNextInvoice;
    this.skewNextInvoice = 0;
    const tax = taxes.reduce((sum, row) => sum + row.tax_amount, 0);
    const year = String(fields.posting_date).slice(0, 4);
    const name = String(fields.naming_series).replace(".YYYY.", year) + String(this.counter).padStart(5, "0");
    return {
      ...this.put(doctype, {
        ...fields,
        name,
        docstatus: 0,
        net_total: net,
        total_taxes_and_charges: tax,
        grand_total: net + tax,
      }),
    };
  }

  async update(doctype: string, name: string, fields: Record<string, unknown>): Promise<ErpnextDoc> {
    this.calls.push({ method: "update", doctype, name, fields });
    this.check("update", doctype);
    const doc = this.docs.get(doctype)?.get(name);
    if (!doc) throw new ErpnextError("erpnext_not_found");
    return { ...this.put(doctype, { ...doc, ...fields }) };
  }

  /**
   * How each doctype carries `mgm_source_id`, as the per-run source id check
   * reads it (null: no such field). Set by the tests to fake books whose
   * setup has changed.
   */
  readonly sourceIdField: Record<string, { fieldtype: string; unique: boolean } | null> = {
    Customer: { fieldtype: "Data", unique: true },
    "Sales Invoice": { fieldtype: "Data", unique: true },
  };

  async doctypeMeta(doctype: string): Promise<ErpnextDoctypeMeta> {
    this.calls.push({ method: "doctypeMeta", doctype });
    this.check("doctypeMeta", doctype);
    const field = this.sourceIdField[doctype];
    return {
      autoname: null,
      fields: field ? [{ fieldname: SOURCE_ID_FIELD, ...field, options: null, isCustom: true, noCopy: true }] : [],
    };
  }

  /** The mapping check's reads are faked out in the tests; a list here answers nothing. */
  async list(doctype: string): Promise<Record<string, unknown>[]> {
    this.calls.push({ method: "list", doctype });
    this.check("list", doctype);
    return [];
  }

  async submit(): Promise<ErpnextDoc> {
    this.calls.push({ method: "submit", doctype: "Sales Invoice" });
    throw new Error("submit must never be called");
  }

  count(method: string, doctype?: string): number {
    return this.calls.filter((c) => c.method === method && (!doctype || c.doctype === doctype)).length;
  }
}

export type Books = { baseUrl: string; company: string };

/** The books dueOrganization's connection names. */
export const BOOKS: Books = { baseUrl: "https://books.example.test", company: "Example Company Ltd" };

export type FakePosting = {
  id: string;
  kind: PostingKind;
  sourceId: string;
  status: PostingStatus;
  attempts: number;
  remoteName: string | null;
  createVersion: number | null;
  /** The address and company the create of unknown result was sent to, beside createVersion. */
  createBooks: Books | null;
  customerPostingId: string | null;
  lastCode: string | null;
  claimedBy: boolean;
  mappingVersion: number | null;
};

/** One organization's postings, with the claim's and the settle's rules. */
export class FakeRepository implements ErpnextSyncRepository {
  readonly postings: FakePosting[] = [];
  readonly marks: { code: SyncStateCode | null; scanAfterId: string | null }[] = [];
  readonly enqueued: string[][] = [];
  readonly listed: unknown[] = [];
  begun = 0;
  mapping: StoredMapping | null = MAPPING;
  secret: string | null = "s3cret";
  secretError: Error | null = null;
  beginCreateAnswer: BeginCreateAnswer = "ok";
  recordAnswer: RecordRemoteAnswer = "recorded";
  /** The connection version as the database holds it now. */
  connectionVersion = 1;
  /** The connection's address and company as the database holds them now. */
  connectionBooks: Books = { ...BOOKS };
  /** Bills the enqueue knows, by id: their tenant and issue date. */
  readonly bills = new Map<string, { tenantId: string; issueDate: string | null }>();
  cutover: string | null = "2026-12-01";
  customersOn = true;
  invoicesOn = true;

  constructor(readonly orgs: DueOrganization[] = []) {}

  posting(kind: PostingKind, sourceId: string): FakePosting | undefined {
    return this.postings.find((p) => p.kind === kind && p.sourceId === sourceId);
  }

  add(kind: PostingKind, sourceId: string, extra: Partial<FakePosting> = {}): FakePosting {
    const posting: FakePosting = {
      id: `${kind}:${sourceId}`,
      kind,
      sourceId,
      status: "pending",
      attempts: 0,
      remoteName: null,
      createVersion: null,
      createBooks: extra.createVersion != null ? { ...this.connectionBooks } : null,
      customerPostingId: null,
      lastCode: null,
      claimedBy: false,
      mappingVersion: null,
      ...extra,
    };
    this.postings.push(posting);
    return posting;
  }

  private byId(id: string): FakePosting {
    const p = this.postings.find((x) => x.id === id);
    if (!p) throw new Error(`no posting ${id}`);
    return p;
  }

  /** The invoice's bill is issued on or after the cut-over as it stands now. */
  private onCutover(p: FakePosting): boolean {
    const issued = this.bills.get(p.sourceId)?.issueDate;
    return this.cutover !== null && issued != null && issued >= this.cutover;
  }

  private customerOf(p: FakePosting): FakePosting | undefined {
    return this.postings.find((c) => c.id === p.customerPostingId);
  }

  /** fn_erpnext_posting_due, simplified. */
  private claimable(kind?: PostingKind, mappingVersion = this.mapping?.version ?? 0): FakePosting[] {
    return this.postings.filter((p) => {
      if (kind && p.kind !== kind) return false;
      if (p.claimedBy) return false;
      if (p.kind === "customer") return p.status === "pending";
      const customer = this.customerOf(p);
      if (!customer) return false;
      // Before the cut-over and never sent: due to be skipped.
      if (!this.onCutover(p) && p.remoteName === null && p.createVersion === null) {
        return p.status === "pending" || p.status === "held";
      }
      const due =
        p.status === "pending" ||
        (p.status === "held" && (p.mappingVersion ?? 0) < mappingVersion) ||
        (p.status === "held" && p.lastCode === "invoice_not_issued" && this.bills.get(p.sourceId)?.issueDate != null) ||
        (p.status === "held" && p.lastCode === "customer_blocked") ||
        (p.status === "skipped" && p.lastCode === "before_cutover" && this.onCutover(p));
      if (!due) return false;
      if (customer.status === "posted") return true;
      // A customer that needs a person: due to be held, unless it already is.
      return (
        (customer.status === "blocked" || customer.status === "failed") &&
        !(p.status === "held" && p.lastCode === "customer_blocked")
      );
    });
  }

  async due(): Promise<DueOrganization[]> {
    return this.orgs.map((o) => ({ ...o, claimable: this.claimable().length }));
  }

  async begin(): Promise<void> {
    this.begun += 1;
  }

  async enqueue(_org: string, billIds: readonly string[]) {
    this.enqueued.push([...billIds]);
    let customersAdded = 0;
    let invoicesAdded = 0;
    let skippedBeforeCutover = 0;
    for (const id of billIds) {
      const bill = this.bills.get(id);
      if (!bill || bill.issueDate === null || this.cutover === null || bill.issueDate < this.cutover) {
        skippedBeforeCutover += 1;
        continue;
      }
      let customer = this.posting("customer", bill.tenantId);
      if (this.customersOn && !customer) {
        customer = this.add("customer", bill.tenantId);
        customersAdded += 1;
      }
      if (this.invoicesOn && customer && !this.posting("sales_invoice", id)) {
        this.add("sales_invoice", id, { customerPostingId: customer.id });
        invoicesAdded += 1;
      }
    }
    return { customersAdded, invoicesAdded, skippedBeforeCutover, claimable: this.claimable().length };
  }

  async claim(_org: string, kind: PostingKind, connectionVersion: number, mappingVersion: number, limit: number): Promise<ClaimRow[]> {
    if (connectionVersion !== this.connectionVersion || mappingVersion !== this.mapping?.version) return [{ disposition: "stale" }];
    const rows: ClaimRow[] = [];
    for (const p of this.claimable(kind, mappingVersion).slice(0, limit)) {
      if (p.kind === "sales_invoice") {
        if (p.remoteName === null && p.createVersion === null && !this.onCutover(p)) {
          p.status = "skipped";
          p.lastCode = "before_cutover";
          rows.push({ disposition: "skipped", postingId: p.id, errorCode: "before_cutover" });
          continue;
        }
        const customer = this.customerOf(p);
        if (customer && (customer.status === "blocked" || customer.status === "failed")) {
          p.status = "held";
          p.lastCode = "customer_blocked";
          p.mappingVersion = mappingVersion;
          rows.push({ disposition: "held", postingId: p.id, errorCode: "customer_blocked" });
          continue;
        }
      }
      if (p.remoteName === null && p.createVersion !== null && p.createVersion !== this.connectionVersion) {
        // D4: other books block; the same books only move the version.
        if (p.createBooks?.baseUrl !== this.connectionBooks.baseUrl || p.createBooks?.company !== this.connectionBooks.company) {
          p.status = "blocked";
          p.lastCode = "connection_changed";
          rows.push({ disposition: "blocked", postingId: p.id, errorCode: "connection_changed" });
          continue;
        }
        p.createVersion = this.connectionVersion;
      }
      if (p.attempts >= 8) {
        p.status = "failed";
        p.lastCode = "attempts_exhausted";
        rows.push({ disposition: "failed", postingId: p.id, errorCode: "attempts_exhausted" });
        continue;
      }
      p.status = "pending";
      p.attempts += 1;
      p.claimedBy = true;
      p.mappingVersion = mappingVersion;
      const customer = this.postings.find((c) => c.id === p.customerPostingId);
      rows.push({
        disposition: "claimed",
        postingId: p.id,
        sourceId: p.sourceId,
        attemptCount: p.attempts,
        remoteName: p.remoteName,
        createConnectionVersion: p.createVersion,
        customerRemoteName: customer?.remoteName ?? null,
      });
    }
    return rows;
  }

  async beginCreate(postingId: string): Promise<BeginCreateAnswer> {
    const p = this.byId(postingId);
    let answer = this.beginCreateAnswer;
    if (answer === "ok" && p.kind === "sales_invoice" && !this.onCutover(p)) answer = "skipped";
    if (answer === "ok") {
      p.createVersion = this.connectionVersion;
      p.createBooks = { ...this.connectionBooks };
    }
    if (answer === "blocked") {
      p.status = "blocked";
      p.lastCode = "connection_changed";
      p.claimedBy = false;
    }
    if (answer === "skipped") {
      p.status = "skipped";
      p.lastCode = "before_cutover";
      p.claimedBy = false;
    }
    return answer;
  }

  async recordRemote(postingId: string, remoteName: string): Promise<RecordRemoteAnswer> {
    const p = this.byId(postingId);
    if (this.recordAnswer === "blocked") {
      p.status = "blocked";
      p.lastCode = "connection_changed";
      p.claimedBy = false;
      return "blocked";
    }
    if (p.remoteName !== null && p.remoteName !== remoteName) throw new Error("erpnext_remote_conflict");
    p.remoteName = remoteName;
    return "recorded";
  }

  async settle(postingId: string, s: Settlement): Promise<PostingStatus> {
    const p = this.byId(postingId);
    if (!p.claimedBy || p.status !== "pending") throw new Error(`posting ${postingId} is not claimed`);
    p.claimedBy = false;
    switch (s.outcome) {
      case "posted":
      case "drafted":
        if (p.remoteName === null) throw new Error("erpnext_posting_unrecorded");
        p.status = s.outcome;
        p.lastCode = null;
        break;
      case "retry":
        p.lastCode = s.code;
        p.status = p.attempts >= 8 ? "failed" : "pending";
        break;
      case "blocked":
      case "held":
      case "skipped":
        p.status = s.outcome;
        p.lastCode = s.code;
        if (s.outcome === "held") p.attempts -= 1;
        break;
      case "create_refused":
        if (p.remoteName !== null) throw new Error("erpnext_posting_not_claimed");
        p.status = "blocked";
        p.lastCode = "erpnext_rejected";
        p.createVersion = null;
        break;
      case "release":
        // An organization-level code keeps the attempt and waits, as a retry does.
        if (s.code === null) p.attempts -= 1;
        else p.status = p.attempts >= 8 ? "failed" : "pending";
        p.lastCode = s.code ?? p.lastCode;
        break;
    }
    return p.status;
  }

  async releaseUnstarted(ids: readonly string[]): Promise<number> {
    let n = 0;
    for (const id of ids) {
      const p = this.byId(id);
      if (p.claimedBy && p.status === "pending") {
        p.claimedBy = false;
        p.attempts -= 1;
        n += 1;
      }
    }
    return n;
  }

  async customerMissing(postingId: string, customerRemoteName: string): Promise<CustomerMissingAnswer> {
    const p = this.byId(postingId);
    if (!p.claimedBy || p.status !== "pending" || p.kind !== "sales_invoice") throw new Error(`posting ${postingId} is not claimed`);
    const customer = this.postings.find((c) => c.id === p.customerPostingId);
    let answer: CustomerMissingAnswer = "unchanged";
    if (customer && customer.status === "posted" && customer.remoteName === customerRemoteName) {
      customer.status = "blocked";
      customer.lastCode = "remote_missing";
      answer = "blocked";
    }
    p.claimedBy = false;
    p.attempts -= 1;
    p.lastCode = "customer_missing";
    return answer;
  }

  async mark(_org: string, code: SyncStateCode | null, scanAfterId: string | null): Promise<void> {
    this.marks.push({ code, scanAfterId });
  }

  async readMapping(): Promise<StoredMapping | null> {
    return this.mapping;
  }

  async readSecret(): Promise<string | null> {
    if (this.secretError) throw this.secretError;
    return this.secret;
  }
}

export function dueOrganization(extra: Partial<DueOrganization> = {}): DueOrganization {
  return {
    orgId: ORG,
    baseUrl: BOOKS.baseUrl,
    company: BOOKS.company,
    apiKey: "key",
    connectionVersion: 1,
    customersMode: "on",
    invoicesMode: "draft",
    cutoverDate: "2026-12-01",
    scanAfterId: null,
    claimable: 0,
    ...extra,
  };
}
