/**
 * The ERPNext pages' pure parts (RFC #494 § 6.3): the setup, mapping and
 * postings models, the postings' query, the copy for every closed code, the
 * watcher's signals and the selection's warnings.
 */
import { describe, expect, it } from "vitest";
import { createFmt } from "@/lib/gui/fmt";
import type { ErpnextSetup } from "../../capability";
import type { PostingCounts, PostingRecord } from "../../repository";
import { POSTING_CODES, SYNC_STATE_CODES } from "../../sync-codes";
import { buildAttentionSignals } from "../attention-signals-model";
import { MAPPING_EXAMPLES, POSTINGS_LOADED_EXAMPLES, SETUP_LOADED_EXAMPLES } from "../examples";
import { MappingExt } from "../mapping-ext";
import { buildMappingModel, mappingPrefill } from "../mapping-model";
import { POSTING_CODE_MESSAGES, SYNC_STOP_MESSAGES, postingReason } from "../posting-copy";
import { buildPostingsModel, documentLinked, retryOffered } from "../postings-model";
import { encodeCursor, parseCursor, parseShow } from "../postings-query";
import { selectionWarnings } from "../prepare-selection";
import { buildSetupModel, setupNotices } from "../setup-model";

const fmt = createFmt({ locale: "en-GB" });
const ORG = "0e740000-0000-4000-8000-000000000001";
const NOW = new Date("2026-12-15T09:00:00Z");
const ID_RE = /^[^.]+\.[^.]+$/;

const CONNECTION = {
  org_id: ORG,
  base_url: "https://books.example.test",
  company: "Example Energy Ltd",
  api_key: "example-key",
  version: 2,
  verified_at: "2026-12-14T10:00:00Z",
  verified_version: 2,
  customers_mode: "on",
  invoices_mode: "draft",
  cutover_date: "2026-12-01",
  verified: true,
};
const MAPPING: NonNullable<ErpnextSetup["mapping"]> = {
  version: 1,
  receivableAccount: "Debtors - EE",
  incomeAccount: "Sales - EE",
  taxAccount: null,
  energyItem: "ELEC",
  serviceChargeItem: null,
  lineShape: "quantity",
  customerGroup: null,
  territory: null,
  customerContact: false,
  costCenters: {},
  tierItems: {},
  changedAt: null,
};
const SETUP: ErpnextSetup = { connection: CONNECTION, mapping: MAPPING, sync: null };
const ZERO: PostingCounts = { attention: 0, attentionByKind: { customer: 0, sales_invoice: 0 }, waiting: 0, recorded: 0, skipped: 0, named: 0, waitingBefore: null };

const posting = (over: Partial<PostingRecord>): PostingRecord => ({
  id: "0e740000-0000-4000-8008-000000000001",
  kind: "customer",
  source_id: "0e740000-0000-4000-8005-000000000001",
  status: "blocked",
  attempt_count: 1,
  next_retry_at: null,
  last_error_code: "erpnext_rejected",
  remote_doctype: null,
  remote_name: null,
  connection_version: null,
  create_base_url: null,
  create_company: null,
  customer_posting_id: null,
  updated_at: "2026-12-15T08:00:00.123456+00:00",
  retried_at: null,
  ...over,
});

describe("the setup page", () => {
  it("offers only the connection before one is saved, and prefills it with no secret once one is", () => {
    const none = buildSetupModel({ organizationId: ORG, setup: { connection: null, mapping: null, sync: null }, counts: ZERO, microgridCount: 0, fmt });
    expect(none.actions).toEqual([{ action: "erpnext.save-connection", params: { id: ORG }, label: "Connect to ERPNext" }]);
    const saved = buildSetupModel({ organizationId: ORG, setup: SETUP, counts: ZERO, microgridCount: 2, fmt });
    expect(saved.actions.map((a) => a.action)).toEqual(["erpnext.save-connection", "erpnext.test-connection", "erpnext.save-selection"]);
    expect(saved.actions[0].prefill).toEqual({ base_url: CONNECTION.base_url, company: CONNECTION.company, api_key: CONNECTION.api_key });
    expect(saved.actions[2].prefill).toEqual({ customers_mode: "on", invoices_mode: "draft", cutover_date: "2026-12-01" });
    expect(JSON.stringify(saved)).not.toContain("secret");
  });

  it("says what stops MGM recording, most severe tone first", () => {
    const untested = { ...SETUP, connection: { ...CONNECTION, verified: false, cutover_date: null }, mapping: null };
    const lines = setupNotices(untested, { ...ZERO, attention: 2, attentionByKind: { customer: 2, sales_invoice: 0 }, named: 1 });
    expect(lines.map((l) => l.tone)).toEqual(["warning", "warning", "warning", "warning", "info"]);
    // A mode on with no cut-over date (saved before one was required, D2) records nothing.
    expect(lines[2].text).toBe("No cut-over date is set, so MGM records nothing. Choose what to record and set the day it starts from.");
    const model = buildSetupModel({ organizationId: ORG, setup: untested, counts: { ...ZERO, attention: 2, attentionByKind: { customer: 2, sales_invoice: 0 }, named: 1 }, microgridCount: 1, fmt });
    expect(model.notice?.tone).toBe("warning");
    expect(model.notice?.text.split("\n")).toHaveLength(5);
    // A run cut off by time is not a problem; one stopped by the books is.
    expect(setupNotices({ ...SETUP, sync: { last_attempt_at: "t", last_ok_at: null, last_code: "incomplete" } }, ZERO)).toEqual([]);
    expect(setupNotices({ ...SETUP, sync: { last_attempt_at: "t", last_ok_at: null, last_code: "erpnext_unauthorized" } }, ZERO)).toEqual([
      { tone: "warning", text: "The last run stopped: The books refused the API key." },
    ]);
  });

  it("gives the setup's next step while a connection is saved and nothing is chosen to record", () => {
    const off = { ...CONNECTION, customers_mode: "off", invoices_mode: "off" };
    const next = (setup: ErpnextSetup) => setupNotices(setup, ZERO).map((l) => l.text);
    expect(next({ ...SETUP, connection: { ...off, verified: false }, mapping: null })).toEqual([
      "Next, test the connection: MGM records nothing until it passes.",
    ]);
    expect(next({ ...SETUP, connection: off, mapping: null })).toEqual(["Next, save the account mapping on the Mapping tab."]);
    expect(next({ ...SETUP, connection: off })).toEqual(["Next, choose what to record: MGM records nothing in ERPNext now."]);
  });

  it("says apart postings needing attention of a kind that is off, and counts every kind's as the filter does (D38)", () => {
    const blockedCustomer = { ...ZERO, attention: 1, attentionByKind: { customer: 1, sales_invoice: 0 } };
    const customersOff = { ...SETUP, connection: { ...CONNECTION, customers_mode: "off" } };
    expect(setupNotices(customersOff, blockedCustomer)).toEqual([
      { tone: "info", text: "1 posting of a kind that is off needs attention, and can be retried once that kind is on again." },
    ]);
    const model = buildSetupModel({ organizationId: ORG, setup: customersOff, counts: blockedCustomer, microgridCount: 1, fmt });
    expect(model.notice?.tone).toBe("info");
    const field = model.body.sections.flatMap((s) => s.fields).find((f) => f.key === "attention");
    expect(JSON.stringify(field?.value)).toContain('"1"');
    expect(setupNotices(SETUP, blockedCustomer)).toEqual([{ tone: "warning", text: "1 posting needs attention. Each says why, below." }]);
  });

  it("labels a connection that has not passed its test as such, tested or not", () => {
    const model = buildSetupModel({ organizationId: ORG, setup: { ...SETUP, connection: { ...CONNECTION, verified: false } }, counts: ZERO, microgridCount: 1, fmt });
    const field = model.body.sections.flatMap((s) => s.fields).find((f) => f.key === "connection");
    expect(JSON.stringify(field?.value)).toContain("Test not passed");
  });
});

describe("the mapping page", () => {
  it("hands the form an ext the strict schema takes, in each state, with a way back to setup", () => {
    for (const model of MAPPING_EXAMPLES) {
      expect(MappingExt.safeParse(model.ext?.data).success).toBe(true);
      expect(model.links).toEqual([{ id: "erpnext.back", label: "ERPNext setup", href: `/organizations/${ORG}/erpnext` }]);
      for (const link of model.links) expect(link.id).toMatch(ID_RE);
    }
    expect(MAPPING_EXAMPLES.map((m) => (m.ext?.data as { read: { state: string } }).read.state)).toEqual(["read", "failed", "not_connected"]);
  });

  it("starts the form at the stored mapping, or at quantity lines with nothing else", () => {
    expect(mappingPrefill(null)).toEqual({ line_shape: "quantity", customer_contact: false, cost_centers: [], tier_items: [] });
    expect(mappingPrefill({ ...MAPPING, costCenters: { b: "B", a: "A" }, tierItems: { 3: "T3", 1: "T1" } })).toMatchObject({
      cost_centers: [{ microgrid_id: "a", cost_center: "A" }, { microgrid_id: "b", cost_center: "B" }],
      tier_items: [{ tier: 1, item: "T1" }, { tier: 3, item: "T3" }],
    });
  });

  it("warns of a saved name the books' whole list does not hold, and marks the kWh items", () => {
    const list = (names: string[]) => ({ options: names.map((name) => ({ name })), complete: true });
    const model = buildMappingModel({
      organizationId: ORG,
      setup: SETUP,
      lists: {
        state: "read",
        result: {
          options: {
            receivableAccounts: list(["Debtors - EE"]),
            incomeAccounts: list(["Other"]),
            taxAccounts: list([]),
            items: list(["ELEC"]),
            costCenters: list([]),
            customerGroups: list([]),
            territories: list([]),
            energyItems: list(["ELEC"]),
            wholeUnitItems: list([]),
          },
        },
      },
      microgrids: [{ id: "0e740000-0000-4000-8002-000000000001", name: "Hillside" }],
      fmt,
    });
    expect(model.notice).toEqual({
      tone: "warning",
      text: 'The books do not list income account "Sales - EE". Pick another, or check it in ERPNext.',
    });
    const ext = MappingExt.parse(model.ext?.data);
    expect(ext.lists?.items.options).toEqual([{ name: "ELEC", kwh: true }]);
    expect(model.body.sections.find((s) => s.title === "Cost centres")?.fields).toEqual([
      { key: "cost_center_0e740000-0000-4000-8002-000000000001", label: "Hillside", value: fmt.text("None: its bills are held") },
    ]);
  });

  it("says when the books hold no item sold in kWh while lines are by quantity, and not with amount lines", () => {
    const list = (names: string[]) => ({ options: names.map((name) => ({ name })), complete: true });
    const options = {
      receivableAccounts: list([]),
      incomeAccounts: list([]),
      taxAccounts: list([]),
      items: list(["SERVICE"]),
      costCenters: list([]),
      customerGroups: list([]),
      territories: list([]),
      energyItems: list([]),
      wholeUnitItems: list([]),
    };
    const notice = (mapping: ErpnextSetup["mapping"]) =>
      buildMappingModel({ organizationId: ORG, setup: { ...SETUP, mapping }, lists: { state: "read", result: { options } }, microgrids: [], fmt }).notice
        ?.text ?? "";
    expect(notice(null)).toContain("The books hold no sales item sold in kWh");
    expect(notice({ ...MAPPING, energyItem: "SERVICE", lineShape: "amount" })).not.toContain("sold in kWh");
    // Items sold in kWh whose unit must be a whole number: said why, not that none exist.
    const whole = { ...options, items: list(["ELEC-WHOLE", "SERVICE"]), wholeUnitItems: list(["ELEC-WHOLE"]) };
    const wholeNotice = (mapping: ErpnextSetup["mapping"]) =>
      buildMappingModel({ organizationId: ORG, setup: { ...SETUP, mapping }, lists: { state: "read", result: { options: whole } }, microgrids: [], fmt })
        .notice?.text ?? "";
    expect(wholeNotice(null)).toContain('in a unit marked "Must be whole number"');
    expect(wholeNotice(null)).not.toContain("hold no sales item");
    // A saved energy item a quantity line cannot use is named.
    expect(wholeNotice({ ...MAPPING, energyItem: "ELEC-WHOLE", lineShape: "quantity", tierItems: {} })).toContain(
      'energy item "ELEC-WHOLE" is not'
    );
    const ext = MappingExt.parse(
      buildMappingModel({ organizationId: ORG, setup: SETUP, lists: { state: "read", result: { options: whole } }, microgrids: [], fmt }).ext?.data
    );
    expect(ext.lists?.items.options).toEqual([{ name: "ELEC-WHOLE", whole: true }, { name: "SERVICE" }]);
  });
});

describe("the postings page", () => {
  it("offers Retry now only where the function takes it, and links a document only while the books hold it", () => {
    const c = CONNECTION;
    expect(retryOffered(posting({ status: "failed", last_error_code: "attempts_exhausted" }), c)).toBe(true);
    expect(retryOffered(posting({}), c)).toBe(true);
    // A cancelled document: a retry reads it again, and a deleted one is then remote_missing.
    expect(retryOffered(posting({ last_error_code: "remote_cancelled", remote_name: "CUST-1" }), c)).toBe(true);
    for (const status of ["pending", "held", "drafted", "posted", "skipped"] as const) {
      expect(retryOffered(posting({ status }), c), status).toBe(false);
    }
    expect(retryOffered(posting({}), { ...c, customers_mode: "off" })).toBe(false);
    expect(retryOffered(posting({ kind: "sales_invoice" }), { ...c, invoices_mode: "off" })).toBe(false);
    // A create of unknown result sent to other books, and the same once the connection names them again.
    const other = posting({ last_error_code: "connection_changed", connection_version: 1, create_base_url: "https://old.example.test", create_company: c.company });
    expect(retryOffered(other, c)).toBe(false);
    expect(retryOffered(other, { ...c, base_url: "https://old.example.test" })).toBe(true);

    expect(documentLinked(posting({ remote_doctype: "Customer", remote_name: "CUST-1" }))).toBe(true);
    expect(documentLinked(posting({ remote_doctype: "Customer", remote_name: "CUST-1", last_error_code: "remote_missing" }))).toBe(false);
    expect(documentLinked(posting({}))).toBe(false);
  });

  it("builds rows, filters, the next page and the way back from the examples", () => {
    const [attention, all, empty] = POSTINGS_LOADED_EXAMPLES;
    expect(attention.body.rows.map((r) => r.actions.map((a) => a.action))).toEqual([
      ["erpnext.retry-posting"],
      ["erpnext.retry-posting"],
      [],
      ["erpnext.retry-posting"],
    ]);
    expect(attention.body.rows[0].actions[0]).toEqual({
      action: "erpnext.retry-posting",
      params: { id: ORG, postingId: attention.body.rows[0].id },
      label: "Retry now",
    });
    // The remote_missing invoice keeps no link; the drafted one and the customer link to the books.
    expect(attention.body.rows.map((r) => r.links?.length ?? 0)).toEqual([0, 0, 0, 0]);
    expect(all.body.rows.map((r) => r.links?.map((l) => l.href) ?? [])).toEqual([
      [],
      [`/api/organizations/${ORG}/erpnext/postings/${all.body.rows[1].id}/document`],
      [`/api/organizations/${ORG}/erpnext/postings/${all.body.rows[2].id}/document`],
    ]);
    for (const row of all.body.rows) for (const link of row.links ?? []) expect(link.id).toMatch(ID_RE);
    expect(attention.body.filters?.map((f) => [f.label, f.count, f.current])).toEqual([
      ["Needs attention", 3, true],
      ["Waiting", 2, false],
      ["Recorded", 14, false],
      ["All", 20, false],
    ]);
    expect(attention.body.next).toBe(
      `/organizations/${ORG}/erpnext/postings?show=attention&after=${encodeURIComponent("2026-12-15T08:45:00.000001+00:00")}%7E${attention.body.rows[3].id}`
    );
    expect(attention.links).toEqual([{ id: "erpnext.back", label: "ERPNext setup", href: `/organizations/${ORG}/erpnext` }]);
    expect(empty.body.filters).toBeUndefined();
    // No postings at all: how they appear, not that every one is recorded.
    expect(empty.body.empty.title).toBe("Nothing to record yet");
  });

  it("says why an invoice waits", () => {
    const invoice = posting({ kind: "sales_invoice", status: "pending", last_error_code: null, customer_posting_id: "c" });
    const ctx = { connection: CONNECTION, customer: { status: "blocked" as const, named: true }, issueDate: "2026-12-02" };
    expect(postingReason(invoice, ctx, NOW)).toBe(
      "Its customer needs attention. Retry the customer; this invoice goes on by itself once the customer is recorded."
    );
    const heldForCustomer = posting({ ...invoice, status: "held", last_error_code: "customer_blocked" });
    expect(postingReason(heldForCustomer, { ...ctx, customer: { status: "failed", named: false } }, NOW)).toBe(
      "Its customer needs attention. Retry the customer; this invoice goes on by itself once the customer is recorded."
    );
    // Its customer retried since: it waits for the customer like any invoice.
    expect(postingReason(heldForCustomer, { ...ctx, customer: { status: "pending", named: false } }, NOW)).toBe(
      "Waiting for its customer (waiting)."
    );
    // Its customer recorded before the next claim took the invoice: due, not waiting for the mapping.
    expect(postingReason(heldForCustomer, { ...ctx, customer: { status: "posted", named: true } }, NOW)).toBe(
      "Its customer is recorded; the next run, within 15 minutes, drafts it."
    );
    expect(postingReason(invoice, { ...ctx, issueDate: "2026-11-30" }, NOW)).toBe(
      "Its bill is before the cut-over date; the next run skips it."
    );
    // Already sent: the job looks for it before anything skips it (D33).
    expect(postingReason(posting({ ...invoice, connection_version: 3 }), { ...ctx, issueDate: "2026-11-30" }, NOW)).toBe(
      "Its bill is before the cut-over date, but it was sent to ERPNext; the next run looks for it there first."
    );
    const skipped = posting({ kind: "sales_invoice", status: "skipped", last_error_code: "before_cutover" });
    expect(postingReason(skipped, { ...ctx, issueDate: "2026-11-30" }, NOW)).toBe(
      "Its bill is before the cut-over date; not recorded. Moving the cut-over to 2026-11-30 or earlier records it."
    );
    expect(postingReason(posting({ ...skipped, last_error_code: "invoice_empty" }), ctx, NOW)).toBe("Nothing to charge; not recorded.");
    expect(postingReason(invoice, { ...ctx, connection: { ...CONNECTION, invoices_mode: "off" } }, NOW)).toBe(
      "Invoices are off; it waits until they are on."
    );
    expect(
      postingReason(
        posting({ status: "pending", last_error_code: "erpnext_timeout", next_retry_at: "2026-12-15T09:29:00Z" }),
        { ...ctx, customer: null },
        NOW
      )
    ).toBe("The books did not answer in time. Trying again after 09:29 UTC.");
    // MGM's own step: a pending one says when it is tried again, a failed one promises nothing.
    const mgmError = posting({ status: "pending", last_error_code: "mgm_error", next_retry_at: "2026-12-15T09:29:00Z" });
    expect(postingReason(mgmError, { ...ctx, customer: null }, NOW)).toBe("MGM's own step failed for it. Trying again after 09:29 UTC.");
    expect(postingReason(posting({ ...mgmError, status: "failed", attempt_count: 8, next_retry_at: null }), { ...ctx, customer: null }, NOW)).toBe(
      "MGM's own step failed for it. Tried 8 times."
    );
  });

  it("lists a blocked customer while customers are off, with no Retry now and a reason that says why (D38)", () => {
    const customersOff = { ...SETUP, connection: { ...CONNECTION, customers_mode: "off" } };
    const blocked = posting({});
    const model = buildPostingsModel({
      organizationId: ORG,
      show: "attention",
      page: { postings: [blocked], customers: {}, next: null },
      counts: { ...ZERO, attention: 1, attentionByKind: { customer: 1, sales_invoice: 0 } },
      setup: customersOff,
      tenants: new Map(),
      bills: new Map(),
      now: NOW,
      fmt,
    });
    expect(model.body.filters?.find((f) => f.current)).toMatchObject({ label: "Needs attention", count: 1 });
    expect(model.body.rows[0].actions).toEqual([]);
    expect(JSON.stringify(model.body.rows[0].cells.reason)).toContain("Customers are off; it can be retried once they are on again.");
  });

  it("says a blocked or failed posting of a kind that is off can be retried once it is on again", () => {
    const ctx = { connection: { ...CONNECTION, customers_mode: "off", invoices_mode: "off" }, customer: null, issueDate: null };
    expect(postingReason(posting({}), ctx, NOW)).toBe(
      `${POSTING_CODE_MESSAGES.erpnext_rejected} Customers are off; it can be retried once they are on again.`
    );
    expect(postingReason(posting({ status: "failed", last_error_code: "attempts_exhausted" }), ctx, NOW)).toBe(
      "The books did not answer in 8 tries. Customers are off; it can be retried once they are on again."
    );
    expect(postingReason(posting({ kind: "sales_invoice", last_error_code: "total_mismatch" }), ctx, NOW)).toBe(
      "The books' total differs from MGM's bill, so the draft is not trusted. Invoices are off; it can be retried once they are on again."
    );
    // Its kind on: the code's words alone, as before.
    expect(postingReason(posting({}), { ...ctx, connection: CONNECTION }, NOW)).toBe(POSTING_CODE_MESSAGES.erpnext_rejected);
  });

  it("builds a page from nothing", () => {
    const model = buildPostingsModel({
      organizationId: ORG,
      show: "waiting",
      page: { postings: [], customers: {}, next: null },
      counts: { ...ZERO, recorded: 1 },
      setup: SETUP,
      tenants: new Map(),
      bills: new Map(),
      now: NOW,
      fmt,
    });
    expect(model.body.empty.title).toBe("Nothing is waiting");
    expect(model.body.filters?.find((f) => f.current)?.label).toBe("Waiting");
  });
});

describe("the postings' query", () => {
  it("round-trips a cursor with its microseconds, and gives the first page of attention for anything else", () => {
    const cursor = { updatedAt: "2026-12-15T08:45:00.123456+00:00", id: "0e740000-0000-4000-8008-000000000001" };
    expect(parseCursor(encodeCursor(cursor))).toEqual(cursor);
    expect(parseCursor(new URLSearchParams(`after=${encodeURIComponent(encodeCursor(cursor))}`).get("after"))).toEqual(cursor);
    for (const bad of [null, "", "x", "2026-12-15~nope", "2026-12-15T08:45:00.1234567+00:00~0e740000-0000-4000-8008-000000000001"]) {
      expect(parseCursor(bad)).toBeNull();
    }
    expect(parseShow("recorded")).toBe("recorded");
    expect(parseShow("toString")).toBe("attention");
    expect(parseShow(null)).toBe("attention");
  });
});

describe("the copy", () => {
  it("has words for every code a posting or a run may record", () => {
    for (const code of POSTING_CODES) expect(POSTING_CODE_MESSAGES[code], code).toMatch(/\.$/);
    for (const code of SYNC_STATE_CODES) expect(SYNC_STOP_MESSAGES[code], code).toMatch(/\.$/);
  });
});

describe("the attention watcher", () => {
  it("reports postings needing attention, long waits, an untested connection and a stopped run", () => {
    const signals = buildAttentionSignals({
      organizationId: ORG,
      setup: { ...SETUP, sync: { last_attempt_at: "2026-12-15T08:45:00Z", last_ok_at: null, last_code: "mapping_invalid" } },
      counts: { ...ZERO, attention: 2, attentionByKind: { customer: 1, sales_invoice: 1 }, waitingBefore: 1 },
      now: NOW,
    });
    expect(signals.map((s) => [s.id, s.severity, s.href])).toEqual([
      ["attention", "critical", `/organizations/${ORG}/erpnext/postings?show=attention`],
      ["stopped", "warn", `/organizations/${ORG}/erpnext`],
      ["waiting", "warn", `/organizations/${ORG}/erpnext/postings?show=waiting`],
    ]);
    expect(
      buildAttentionSignals({ organizationId: ORG, setup: { ...SETUP, connection: { ...CONNECTION, verified: false } }, counts: ZERO, now: NOW }).map((s) => s.id)
    ).toEqual(["untested"]);
  });

  it("leaves out postings needing attention of a kind that is off, which no one can retry, and counts them again once it is on (D38)", () => {
    const blockedCustomer = { ...ZERO, attention: 1, attentionByKind: { customer: 1, sales_invoice: 0 } };
    const customersOff = { ...SETUP, connection: { ...CONNECTION, customers_mode: "off" } };
    expect(buildAttentionSignals({ organizationId: ORG, setup: customersOff, counts: blockedCustomer, now: NOW })).toEqual([]);
    expect(buildAttentionSignals({ organizationId: ORG, setup: SETUP, counts: blockedCustomer, now: NOW }).map((s) => [s.id, s.severity, s.title])).toEqual([
      ["attention", "critical", "ERPNext: 1 posting needs attention"],
    ]);
    // An invoice needing attention still counts while only customers are off.
    expect(
      buildAttentionSignals({
        organizationId: ORG,
        setup: customersOff,
        counts: { ...ZERO, attention: 3, attentionByKind: { customer: 1, sales_invoice: 2 } },
        now: NOW,
      }).map((s) => s.title)
    ).toEqual(["ERPNext: 2 postings need attention"]);
  });

  it("says nothing of a run cut off by time or a change, or of anything while every kind is off", () => {
    const off = { ...CONNECTION, customers_mode: "off", invoices_mode: "off", verified: false };
    expect(
      buildAttentionSignals({
        organizationId: ORG,
        setup: { ...SETUP, connection: off, sync: { last_attempt_at: "t", last_ok_at: null, last_code: "erpnext_unauthorized" } },
        counts: { ...ZERO, waitingBefore: 3 },
        now: NOW,
      })
    ).toEqual([]);
    for (const code of ["stale", "incomplete"]) {
      expect(buildAttentionSignals({ organizationId: ORG, setup: { ...SETUP, sync: { last_attempt_at: "t", last_ok_at: null, last_code: code } }, counts: ZERO, now: NOW })).toEqual([]);
    }
  });
});

describe("the selection's warnings", () => {
  const before = { customers: "on" as const, invoices: "off" as const, cutover: "2026-12-01" };
  it("warns of each change that applies, and of nothing for the same selection", () => {
    expect(selectionWarnings(before, before)).toEqual([
      "With invoices off, MGM records as customers only the tenants of bills issued on or after the cut-over date.",
    ]);
    expect(selectionWarnings(before, { ...before, invoices: "draft", cutover: "2026-11-01" })).toEqual([
      expect.stringContaining("drafts a sales invoice"),
      "Bills issued from the new cut-over date up to the current one are recorded too, including invoices skipped for being before it.",
    ]);
    expect(selectionWarnings(before, { ...before, cutover: "2026-12-10" })[0]).toContain("Bills issued before the new cut-over date are no longer recorded");
    // No warning spells a date: the step's facts show both, formatted.
    for (const after of [{ ...before, cutover: "2026-11-01" }, { ...before, cutover: "2026-12-10" }]) {
      for (const warning of selectionWarnings(before, after)) expect(warning).not.toMatch(/\d{4}-\d{2}-\d{2}/);
    }
    expect(selectionWarnings(before, { ...before, customers: "off" })).toEqual([
      "Customers waiting to be recorded wait until customers are on again. Nothing in ERPNext changes.",
    ]);
    // A kind on with no date is refused when saved (D2): the step says so, and nothing else.
    expect(selectionWarnings(before, { ...before, invoices: "draft", cutover: null })).toEqual([
      expect.stringContaining("drafts a sales invoice"),
      "Set a cut-over date first: MGM records customers or invoices only from the day they start, and this cannot be saved without one.",
    ]);
    // Clearing it with both kinds off: only the kinds' own warnings.
    expect(selectionWarnings(before, { customers: "off", invoices: "off", cutover: null })).toEqual([
      "Customers waiting to be recorded wait until customers are on again. Nothing in ERPNext changes.",
    ]);
  });
});

describe("the examples", () => {
  it("cover the setup page's three states", () => {
    expect(SETUP_LOADED_EXAMPLES.map((m) => m.actions.length)).toEqual([1, 3, 3]);
  });
});
