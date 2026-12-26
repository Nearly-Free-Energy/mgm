import "server-only";

/**
 * Fixtures for the ERPNext plugin's views and watcher (RFC #494 § 6.3), so
 * every GUI can be tested against them and gui-surface.test.ts checks them
 * as a loader's answer. Built at import the way the loaders and the watcher
 * build them, with a fixed clock and the same pure models. Synthetic: no
 * real organization, books, tenant or bill.
 */
import type { ActionRef, Id, ModelBase, ModelOf, ViewKind } from "@/lib/gui/contract";
import { createFmt } from "@/lib/gui/fmt";
import type { ActionLink, LoadedModel, SignalOut } from "@/lib/gui/surface";
import type { ErpnextSetup } from "../capability";
import { ERPNEXT_DISABLED_MESSAGE } from "../refusals";
import type { PostingCounts, PostingRecord } from "../repository";
import { buildAttentionSignals } from "./attention-signals-model";
import { buildMappingModel } from "./mapping-model";
import {
  MAPPING_VIEW,
  POSTINGS_VIEW,
  RETRY_POSTING_ACTION,
  SAVE_CONNECTION_ACTION,
  SAVE_MAPPING_ACTION,
  SAVE_SELECTION_ACTION,
  SETUP_VIEW,
  TEST_CONNECTION_ACTION,
} from "./names";
import { buildPostingsModel } from "./postings-model";
import { buildSetupModel } from "./setup-model";

const fmt = createFmt({ locale: "en-GB" });
const ORG = { id: "0e740000-0000-4000-8000-000000000001", name: "Example Energy" };
const MG = [
  { id: "0e740000-0000-4000-8002-000000000001", name: "Hillside" },
  { id: "0e740000-0000-4000-8002-000000000002", name: "Lakeside" },
];
const TENANT = { id: "0e740000-0000-4000-8005-000000000001", name: "Example Tenant", microgridId: MG[0].id };
const BILL = "0e740000-0000-4000-8007-000000000001";
const BILL_2 = "0e740000-0000-4000-8007-000000000002";
const NOW = new Date("2026-12-15T09:00:00Z");
const pid = (n: number) => `0e740000-0000-4000-8008-${String(n).padStart(12, "0")}`;

const TITLES: Readonly<Record<string, string>> = {
  [SAVE_CONNECTION_ACTION.id]: SAVE_CONNECTION_ACTION.title,
  [TEST_CONNECTION_ACTION.id]: TEST_CONNECTION_ACTION.title,
  [SAVE_MAPPING_ACTION.id]: SAVE_MAPPING_ACTION.title,
  [SAVE_SELECTION_ACTION.id]: SAVE_SELECTION_ACTION.title,
  [RETRY_POSTING_ACTION.id]: RETRY_POSTING_ACTION.title,
};

const CONNECTION = {
  org_id: ORG.id,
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
  version: 3,
  receivableAccount: "Debtors - EE",
  incomeAccount: "Sales - EE",
  taxAccount: "VAT - EE",
  energyItem: "ELECTRICITY",
  serviceChargeItem: null,
  lineShape: "quantity",
  customerGroup: null,
  territory: null,
  customerContact: false,
  costCenters: { [MG[0].id]: "Hillside - EE" },
  tierItems: { 2: "ELECTRICITY-T2" },
  changedAt: "2026-12-14T09:30:00Z",
};

const NO_SETUP: ErpnextSetup = { connection: null, mapping: null, sync: null };
const UNTESTED: ErpnextSetup = {
  connection: { ...CONNECTION, verified_at: null, verified_version: null, verified: false, customers_mode: "off", invoices_mode: "off", cutover_date: null },
  mapping: null,
  sync: null,
};
const RUNNING: ErpnextSetup = {
  connection: CONNECTION,
  mapping: MAPPING,
  sync: { last_attempt_at: "2026-12-15T08:45:00.123456+00:00", last_ok_at: "2026-12-15T08:30:00Z", last_code: "erpnext_unreachable" },
};

const ZERO: PostingCounts = { attention: 0, attentionByKind: { customer: 0, sales_invoice: 0 }, waiting: 0, recorded: 0, skipped: 0, named: 0, waitingBefore: null };
const COUNTS: PostingCounts = { attention: 3, attentionByKind: { customer: 1, sales_invoice: 2 }, waiting: 2, recorded: 14, skipped: 1, named: 14, waitingBefore: 1 };

function posting(n: number, over: Partial<PostingRecord>): PostingRecord {
  return {
    id: pid(n),
    kind: "customer",
    source_id: TENANT.id,
    status: "pending",
    attempt_count: 1,
    next_retry_at: null,
    last_error_code: null,
    remote_doctype: null,
    remote_name: null,
    connection_version: null,
    create_base_url: null,
    create_company: null,
    customer_posting_id: null,
    updated_at: `2026-12-15T08:4${n}:00.000001+00:00`,
    retried_at: null,
    ...over,
  };
}

const CUSTOMER = posting(1, { status: "posted", remote_doctype: "Customer", remote_name: "CUST-00042", attempt_count: 1 });
const REJECTED = posting(2, { kind: "sales_invoice", source_id: BILL, status: "blocked", last_error_code: "erpnext_rejected", customer_posting_id: CUSTOMER.id, attempt_count: 1 });
const MISSING = posting(3, {
  kind: "sales_invoice",
  source_id: BILL_2,
  status: "blocked",
  last_error_code: "remote_missing",
  remote_doctype: "Sales Invoice",
  remote_name: "MGM-2026-00007",
  customer_posting_id: CUSTOMER.id,
});
const OTHER_BOOKS = posting(4, {
  status: "blocked",
  last_error_code: "connection_changed",
  connection_version: 1,
  create_base_url: "https://old-books.example.test",
  create_company: CONNECTION.company,
});
const EXHAUSTED = posting(5, { status: "failed", last_error_code: "attempts_exhausted", attempt_count: 8 });
const DRAFTED = posting(6, {
  kind: "sales_invoice",
  source_id: BILL,
  status: "drafted",
  remote_doctype: "Sales Invoice",
  remote_name: "MGM-2026-00012",
  customer_posting_id: CUSTOMER.id,
});
const RETRYING = posting(7, { status: "pending", last_error_code: "erpnext_timeout", next_retry_at: "2026-12-15T09:29:00Z", attempt_count: 2 });

const TENANTS = new Map([[TENANT.id, { name: TENANT.name, microgridId: TENANT.microgridId }]]);
const BILLS = new Map([
  [BILL, { invoiceNumber: "HS-2026-0012", issueDate: "2026-12-02", tenantId: TENANT.id }],
  [BILL_2, { invoiceNumber: "HS-2026-0007", issueDate: "2026-12-02", tenantId: TENANT.id }],
]);
const CUSTOMERS = { [CUSTOMER.id]: { status: "posted" as const, named: true } };

/** A loader's action link as the host resolves it for a person: labelled, enabled unless the plugin is off. */
const resolveLink =
  (disabled: boolean) =>
  (link: ActionLink): ActionRef => ({
    ...link,
    label: link.label ?? TITLES[link.action],
    ...(disabled ? { enabled: false, reason: ERPNEXT_DISABLED_MESSAGE } : { enabled: true }),
  });

function hostFields<K extends ViewKind>(
  view: Id,
  kind: K,
  loaded: { links?: ModelBase<K, ActionLink, unknown>["links"]; notice?: ModelBase<K, ActionLink, unknown>["notice"] },
  disabled: boolean,
) {
  return {
    type: "view" as const,
    view,
    kind,
    org: ORG.id,
    trail: [{ label: ORG.name, href: `/organizations/${ORG.id}` as const }],
    links: loaded.links ?? [],
    attached: [] as [],
    entity: { kind: "organization" as const, id: ORG.id, label: ORG.name },
    ...(disabled
      ? { notice: { tone: "warning" as const, text: loaded.notice ? `${ERPNEXT_DISABLED_MESSAGE} ${loaded.notice.text}` : ERPNEXT_DISABLED_MESSAGE } }
      : loaded.notice
        ? { notice: loaded.notice }
        : {}),
  };
}

function recordReceived(view: Id, loaded: LoadedModel<"record">, disabled = false): ModelOf<"record"> {
  return { ...loaded, ...hostFields(view, "record", loaded, disabled), actions: loaded.actions.map(resolveLink(disabled)) };
}

function collectionReceived(view: Id, loaded: LoadedModel<"collection">, disabled = false): ModelOf<"collection"> {
  const ref = resolveLink(disabled);
  const { empty } = loaded.body;
  return {
    ...loaded,
    ...hostFields(view, "collection", loaded, disabled),
    actions: loaded.actions.map(ref),
    body: {
      ...loaded.body,
      rows: loaded.body.rows.map((row) => ({ ...row, actions: row.actions.map(ref) })),
      empty: { title: empty.title, ...(empty.text ? { text: empty.text } : {}), ...(empty.action ? { action: ref(empty.action) } : {}) },
    },
  };
}

/** The setup page as the loader returns it: nothing saved; saved and untested; running with postings to look at. */
export const SETUP_LOADED_EXAMPLES: readonly LoadedModel<"record">[] = [
  buildSetupModel({ organizationId: ORG.id, setup: NO_SETUP, counts: ZERO, microgridCount: 2, fmt }),
  buildSetupModel({ organizationId: ORG.id, setup: UNTESTED, counts: ZERO, microgridCount: 2, fmt }),
  buildSetupModel({ organizationId: ORG.id, setup: RUNNING, counts: COUNTS, microgridCount: 2, fmt }),
];

export const SETUP_EXAMPLES: readonly ModelOf<"record">[] = [
  ...SETUP_LOADED_EXAMPLES.map((m) => recordReceived(SETUP_VIEW, m)),
  // While ERPNext is off: still readable, every action disabled.
  recordReceived(SETUP_VIEW, SETUP_LOADED_EXAMPLES[2], true),
];

const LIST = (names: string[], extra: Record<string, unknown> = {}) => ({
  options: names.map((name) => ({ name, ...extra })),
  complete: true,
});

/** The mapping page: the books' lists read; their read failed; no connection saved. */
export const MAPPING_LOADED_EXAMPLES: readonly LoadedModel<"record">[] = [
  buildMappingModel({
    organizationId: ORG.id,
    setup: RUNNING,
    lists: {
      state: "read",
      result: {
        options: {
          receivableAccounts: LIST(["Debtors - EE"], { currency: "UGX" }),
          incomeAccounts: LIST(["Sales - EE"], { currency: "UGX" }),
          taxAccounts: LIST(["VAT - EE"], { currency: "UGX" }),
          items: { options: [{ name: "ELECTRICITY", label: "Electricity", uom: "kWh" }, { name: "ELECTRICITY-T2", uom: "kWh" }, { name: "SERVICE", uom: "Nos" }], complete: true },
          costCenters: LIST(["Hillside - EE", "Lakeside - EE"]),
          customerGroups: LIST(["Commercial", "Residential"]),
          territories: { options: [{ name: "Uganda" }], complete: false },
          energyItems: LIST(["ELECTRICITY", "ELECTRICITY-T2"]),
          wholeUnitItems: LIST([]),
        },
      },
    },
    microgrids: MG,
    fmt,
  }),
  buildMappingModel({
    organizationId: ORG.id,
    setup: RUNNING,
    lists: { state: "read", result: { error: { code: "erpnext_timeout" } } },
    microgrids: MG,
    fmt,
  }),
  buildMappingModel({ organizationId: ORG.id, setup: NO_SETUP, lists: { state: "not_connected" }, microgrids: MG, fmt }),
];

export const MAPPING_EXAMPLES: readonly ModelOf<"record">[] = MAPPING_LOADED_EXAMPLES.map((m) => recordReceived(MAPPING_VIEW, m));

/** The postings: those that need attention, with a next page; everything; and nothing yet. */
export const POSTINGS_LOADED_EXAMPLES: readonly LoadedModel<"collection">[] = [
  buildPostingsModel({
    organizationId: ORG.id,
    show: "attention",
    page: {
      postings: [REJECTED, MISSING, OTHER_BOOKS, EXHAUSTED],
      customers: CUSTOMERS,
      next: { updatedAt: EXHAUSTED.updated_at, id: EXHAUSTED.id },
    },
    counts: COUNTS,
    setup: RUNNING,
    tenants: TENANTS,
    bills: BILLS,
    now: NOW,
    fmt,
  }),
  buildPostingsModel({
    organizationId: ORG.id,
    show: "all",
    page: { postings: [RETRYING, DRAFTED, CUSTOMER], customers: CUSTOMERS, next: null },
    counts: COUNTS,
    setup: RUNNING,
    tenants: TENANTS,
    bills: BILLS,
    now: NOW,
    fmt,
  }),
  buildPostingsModel({
    organizationId: ORG.id,
    show: "attention",
    page: { postings: [], customers: {}, next: null },
    counts: ZERO,
    setup: RUNNING,
    tenants: new Map(),
    bills: new Map(),
    now: NOW,
    fmt,
  }),
];

export const POSTINGS_EXAMPLES: readonly ModelOf<"collection">[] = [
  ...POSTINGS_LOADED_EXAMPLES.map((m) => collectionReceived(POSTINGS_VIEW, m)),
  collectionReceived(POSTINGS_VIEW, POSTINGS_LOADED_EXAMPLES[0], true),
];

/** Each of the watcher's signals. */
export const ATTENTION_EXAMPLES: readonly SignalOut[] = [
  ...buildAttentionSignals({ organizationId: ORG.id, setup: RUNNING, counts: COUNTS, now: NOW }),
  ...buildAttentionSignals({
    organizationId: ORG.id,
    setup: { ...UNTESTED, connection: { ...UNTESTED.connection!, customers_mode: "on" } },
    counts: ZERO,
    now: NOW,
  }),
];
