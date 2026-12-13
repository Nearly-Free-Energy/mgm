/**
 * period-review-model.ts — one billing period's bills, as a `collection`
 * view model (`billing.period-review`), with the actions on each bill.
 *
 * Pure: no server-only import, no clock, no I/O. Every string a renderer
 * shows is built here. The columns, totals and empty-state titles are the
 * legacy period page's (BillingTable.tsx, deleted with the legacy billing
 * screens), and each row's actions follow its row menu
 * (period-review-menu-parity.test.ts pins what that menu offered).
 *
 * Every figure a person copies is in the `billing.period-review@1` ext
 * (./period-review-ext.ts) as a plain machine number, for a renderer that
 * draws the bills as a copy table.
 */
import { currencyFractionDigits } from "@/components/format/currency";
import type { LinkRef, Value } from "@/lib/gui/contract";
import type { ActionLink, Fmt, LoadedModel } from "@/lib/gui/surface";
import { ALLOWED_MANUAL_TRANSITIONS, type ManualPaymentTransition, type PaymentStatus } from "@/lib/payments/state";
import { buildCsvFilename } from "../csv-export";
import { sumMoney } from "../money";
import { roundKwh } from "../precision";
import { meterCoverage, type PrimaryMeterLink } from "../meter-coverage";
import { periodHistoryHref } from "./period-history-model";
import type { PeriodReviewExtData } from "./period-review-ext";
import { periodLabel } from "./period-label";
import { tenantRowLabel } from "@/lib/tenant-label";

/** Every cell and total key the view emits, besides the per-tier ones under PERIOD_REVIEW_PREFIXES. */
export const PERIOD_REVIEW_KEYS = ["tenant", "begin", "end", "usage", "total", "source", "payment", "entered"] as const;
/** `tier.<n>.kwh` and `tier.<n>.amount`, n counting the period's tariff tiers from 1. */
export const PERIOD_REVIEW_PREFIXES = ["tier."] as const;

/** The ext this model carries; its shape is PeriodReviewExt in ./period-review-ext.ts. */
export const PERIOD_REVIEW_EXT_SCHEMA = "billing.period-review@1" as const;
/** Rows past the host's row cap (MODEL_CAPS.rows in src/lib/gui/host/server/parse.ts) are refused, never cut. */
export const PERIOD_REVIEW_MAX_ROWS = 500;
/** 10 fixed columns and 2 per tier must stay within the host's 50 (MODEL_CAPS.columns). */
export const PERIOD_REVIEW_MAX_TIERS = 20;
/** Begin, end, usage and total, and each tier's kWh and amount: every column a person copies. */
export const PERIOD_REVIEW_MAX_COPY_COLUMNS = 4 + 2 * PERIOD_REVIEW_MAX_TIERS;

/**
 * The billing actions on the period and its bills; BILLING_SURFACE
 * (../surface.ts) defines them. Generating a period's bills from meter data
 * is the period's own action: the header's, and the empty state's call to
 * action before the first bill.
 */
export const GENERATE_FROM_METERS_ACTION = { id: "billing.generate-from-meters", title: "Generate bills from meter data" } as const;
/** Its label once the period has bills: the legacy header's Refresh Readings. */
export const REFRESH_FROM_METERS_LABEL = "Refresh readings from meters";
export const REGENERATE_BILL_ACTION = { id: "billing.regenerate-bill", title: "Regenerate bill" } as const;
export const RECORD_USAGE_ACTION = { id: "billing.record-usage", title: "Correct usage" } as const;
export const MARK_PAID_ACTION = { id: "billing.mark-paid", title: "Mark as paid" } as const;
export const MARK_UNPAID_ACTION = { id: "billing.mark-unpaid", title: "Mark as unpaid" } as const;
export const MARK_REFUNDED_ACTION = { id: "billing.mark-refunded", title: "Mark as refunded" } as const;
export const MARK_FAILED_ACTION = { id: "billing.mark-failed", title: "Mark as failed" } as const;
export const CANCEL_PAYMENT_LINK_ACTION = { id: "billing.cancel-payment-link", title: "Cancel pending link" } as const;

/** The view's links. */
export const EXPORT_CSV_LINK = "billing.export-csv";
export const VIEW_HISTORY_LINK = "billing.view-history";
export const DOWNLOAD_BILL_LINK = "billing.download-bill";
/** A draft's link to its close checklist (`billing.close-checklist`, ./close-checklist-model.ts). */
export const CLOSE_CHECKLIST_LINK = "billing.close-checklist";

/** A period's link to its send queue (`billing.send-queue`, ./send-queue-model.ts). */
export const SEND_QUEUE_LINK = "billing.send-queue";
/** That link's label. */
export const SEND_QUEUE_LINK_LABEL = "Payment links";

/**
 * The close checklist of a period: the path the `billing.close-checklist`
 * view is registered on (../surface.ts). Here rather than in
 * ./close-checklist-model.ts, which imports this module's link ids, so
 * neither module imports the other in a cycle.
 */
export function closeChecklistHref(microgridId: string, periodId: string): `/${string}` {
  return `/microgrids/${microgridId}/billing/${periodId}/close`;
}

/** The send queue of a period: the path `billing.send-queue` is registered on (../surface.ts), here for the same reason. */
export function sendQueueHref(microgridId: string, periodId: string): `/${string}` {
  return `/microgrids/${microgridId}/billing/${periodId}/send`;
}

/**
 * A bill's PDF, as its row links it in the period review and the send
 * queue. The route names the file after the invoice number it allocates on
 * first use; before then, as the legacy menu fell back.
 */
export function downloadBillLink(bill: { id: string; invoice_number: string | null }): LinkRef {
  return {
    id: DOWNLOAD_BILL_LINK,
    label: "Download bill (PDF)",
    icon: "download",
    href: `/api/billing-line-items/${bill.id}/pdf`,
    download: { mime: "application/pdf", filename: bill.invoice_number ? `${bill.invoice_number}.pdf` : `bill-${bill.id}.pdf` },
  };
}

/**
 * The statuses only a super admin may set by hand: the payment-status
 * route's SUPER_ADMIN_ONLY_STATUSES (src/app/api/billing-line-items/[lineItemId]/payment-status/route.ts);
 * if that list changes, revisit.
 */
export const SUPER_ADMIN_ONLY_STATUSES: readonly PaymentStatus[] = ["failed", "refunded"];

type PaymentActionId =
  | typeof MARK_PAID_ACTION.id
  | typeof MARK_UNPAID_ACTION.id
  | typeof MARK_REFUNDED_ACTION.id
  | typeof MARK_FAILED_ACTION.id
  | typeof CANCEL_PAYMENT_LINK_ACTION.id;

/** The action that makes one manual transition of the payment state machine. */
export function paymentActionFor(t: ManualPaymentTransition): PaymentActionId {
  switch (t.to) {
    case "paid":
      return MARK_PAID_ACTION.id;
    case "refunded":
      return MARK_REFUNDED_ACTION.id;
    case "failed":
      return MARK_FAILED_ACTION.id;
    case "unpaid":
      // Back to unpaid from a pending link cancels the link; from paid it is a correction.
      return t.from === "link_generated" ? CANCEL_PAYMENT_LINK_ACTION.id : MARK_UNPAID_ACTION.id;
    default:
      throw new Error(`no billing action sets payment status ${t.to}`);
  }
}

/** The legacy row menu's order of the payment-status items. */
const MENU_ORDER: readonly PaymentActionId[] = [
  MARK_PAID_ACTION.id,
  MARK_UNPAID_ACTION.id,
  MARK_REFUNDED_ACTION.id,
  CANCEL_PAYMENT_LINK_ACTION.id,
  MARK_FAILED_ACTION.id,
];

/**
 * The payment-status actions a bill in `status` is offered, with the status
 * each sets, in the legacy menu's order: every manual transition out of it
 * (ALLOWED_MANUAL_TRANSITIONS), less those to a super-admin-only status for
 * anyone else, whom the route answers 403.
 */
export function paymentActionsFor(status: PaymentStatus, superAdmin: boolean): { action: PaymentActionId; to: PaymentStatus }[] {
  return ALLOWED_MANUAL_TRANSITIONS.filter((t) => t.from === status && (superAdmin || !SUPER_ADMIN_ONLY_STATUSES.includes(t.to)))
    .map((t) => ({ action: paymentActionFor(t), to: t.to }))
    .sort((a, b) => MENU_ORDER.indexOf(a.action) - MENU_ORDER.indexOf(b.action));
}

export type ReviewBill = {
  id: string;
  tenant_id: string;
  device_id: string | null;
  start_kwh: number | null;
  end_kwh: number | null;
  usage_kwh: number | null;
  tier_breakdown: { label: string; kwh: number; amount: number }[] | null;
  total_amount: number;
  reading_source: "edge" | "manual" | null;
  payment_status: PaymentStatus;
  invoice_number: string | null;
  entered_at: string | null;
  /** The display name of whoever entered a manual reading, or null when it is not visible. */
  entered_by: string | null;
};

export type ReviewTenant = {
  id: string;
  display_name: string;
  /** Shown beside the name, so same-named tenants can be told apart (#238 § 7). */
  unit_label?: string | null;
  /** The tenant's primary meter has an OpenEMS component and edge, so generation can read it. */
  edgeAvailable: boolean;
  /** A primary meter assignment overlaps the period, so the usage route refuses a correction. */
  meterLinkInPeriod: boolean;
};

export type PeriodReviewInput = {
  microgrid: { id: string; name: string; currency: string };
  period: { id: string; start_date: string; end_date: string; status: "draft" | "closed"; timezone: string | null };
  /** The period's pinned tariff's tiers, in order. */
  tiers: readonly { label: string }[];
  /** Every tenant of the microgrid the person can read, in display_name order. */
  tenants: readonly ReviewTenant[];
  bills: readonly ReviewBill[];
  superAdmin: boolean;
  fmt: Fmt;
};

type Row = LoadedModel<"collection">["body"]["rows"][number];
type Column = LoadedModel<"collection">["body"]["columns"][number];

const num = (v: unknown): number => Number(v ?? 0);

export { periodLabel };

/** The actions one bill is offered, in the legacy row menu's order. */
function rowActions(bill: ReviewBill, tenant: ReviewTenant, i: PeriodReviewInput): ActionLink[] {
  const params = { lineItemId: bill.id };
  const out: ActionLink[] = [];
  // Hidden on a refunded bill: refunding then re-billing reads as data corruption.
  if (bill.payment_status !== "refunded") {
    const regenerate = (label: string, prefill: Record<string, string | number>) =>
      out.push({ action: REGENERATE_BILL_ACTION.id, params, label, prefill });
    // A null reading would fail the input's number check and drop the whole prefill.
    const readings = (o: { start_kwh: number | null; end_kwh?: number | null }) =>
      Object.fromEntries(Object.entries(o).filter(([, v]) => v !== null && v !== undefined)) as Record<string, number>;
    if (bill.reading_source === "edge") {
      if (tenant.edgeAvailable) regenerate("Regenerate from edge data", { readings: "edge" });
      regenerate("Switch to manual entry", { readings: "manual", ...readings({ start_kwh: bill.start_kwh }) });
    } else if (bill.reading_source === "manual") {
      if (tenant.edgeAvailable) regenerate("Switch back to edge data", { readings: "edge" });
      regenerate("Re-enter manual readings", { readings: "manual", ...readings({ start_kwh: bill.start_kwh, end_kwh: bill.end_kwh }) });
    }
  }
  // Only where the usage route accepts a correction (its checks, in order):
  // a draft, a bill with no invoice number that is not refunded, an
  // unmetered bill with no meter assigned in the period, and a starting
  // reading. A paid bill is offered: the correction asks for the paid
  // acknowledgement (prepareRecordUsage). No prefill: the form opens empty,
  // where the legacy cell starts at the bill's usage. The host would take
  // one, checked against LineItemUsageBody's fields (cleanPrefill in
  // src/lib/gui/host/server/merge.ts).
  if (
    i.period.status === "draft" &&
    bill.invoice_number === null &&
    bill.payment_status !== "refunded" &&
    bill.device_id === null &&
    !tenant.meterLinkInPeriod &&
    bill.start_kwh !== null
  ) {
    out.push({ action: RECORD_USAGE_ACTION.id, params });
  }
  for (const { action, to } of paymentActionsFor(bill.payment_status, i.superAdmin)) {
    out.push({ action, params, prefill: { status: to } });
  }
  return out;
}

/**
 * The figure a person copies from a cell: a plain number, with no grouping,
 * a "." decimal point and no unit, or null for an empty cell. kWh to 3
 * decimals and money in the currency's minor unit, as the period's CSV
 * export writes them (../csv-export.ts rounds with roundKwh and roundAmount
 * from ../precision.ts; roundAmount keeps no minor unit, so the two agree
 * for a currency with none, such as UGX): if the CSV's rounding changes,
 * revisit. Money comes from the minor units the shown text
 * was rounded to, so the two never round apart.
 */
function copyFigure(v: Value | undefined): string | null {
  if (!v) return null;
  switch (v.t) {
    case "energy":
      // String() of a rounded number writes no float-dust.
      return String(roundKwh(v.unit === "Wh" ? v.v / 1000 : v.v));
    case "money": {
      const minor = currencyFractionDigits(v.currency);
      return minor === 0 ? String(v.v) : (v.v / 10 ** minor).toFixed(minor);
    }
    default:
      return null;
  }
}

export function buildPeriodReviewModel(i: PeriodReviewInput): LoadedModel<"collection"> {
  const { microgrid, period, tiers, fmt } = i;
  const currency = microgrid.currency;
  const label = periodLabel(fmt, period.start_date, period.end_date);
  // Built by the history view's own helper, so these links and the query name it reads cannot drift apart.
  const historyHref = periodHistoryHref(microgrid.id, period.id);

  // A bill's readings and usage to 3 dp, as the legacy table shows them; the
  // totals below stay at 1 dp, as its grand total row does.
  const energy = (kwh: number | null | undefined) =>
    kwh === null || kwh === undefined ? fmt.empty() : fmt.energy(num(kwh) * 1000, { bare: true, digits: 3 });
  const money = (amount: number | null | undefined) =>
    amount === null || amount === undefined ? fmt.empty() : fmt.money(num(amount), currency, { bare: true });

  const columns: Column[] = [
    { key: "tenant", label: "Tenant", type: "ref", priority: 1 },
    { key: "begin", label: "Begin (kWh)", type: "energy", priority: 3, copy: "bare" },
    { key: "end", label: "End (kWh)", type: "energy", priority: 3, copy: "bare" },
    { key: "usage", label: "Usage (kWh)", type: "energy", priority: 2, copy: "bare" },
    ...tiers.flatMap((tier, n): Column[] => [
      { key: `tier.${n + 1}.kwh`, label: `${tier.label} kWh`, type: "energy", priority: 3, copy: "bare" },
      { key: `tier.${n + 1}.amount`, label: `${tier.label} (${currency})`, type: "money", priority: 3, copy: "bare" },
    ]),
    // A bare money column names its currency in the header.
    { key: "total", label: `Total (${currency})`, type: "money", priority: 1, copy: "bare" },
    { key: "source", label: "Source", type: "status", priority: 2 },
    { key: "payment", label: "Payment", type: "status", priority: 1 },
    { key: "entered", label: "Updated by", type: "text", priority: 3 },
  ];

  const billByTenant = new Map(i.bills.map((b) => [b.tenant_id, b]));
  const rows: Row[] = i.tenants.flatMap((tenant): Row[] => {
    const bill = billByTenant.get(tenant.id);
    if (!bill) return [];
    // As the host links a tenant (src/lib/gui/host/server/entities.ts): the tenant's own page.
    const label = tenantRowLabel(tenant.display_name, tenant.unit_label);
    const tenantRef = { kind: "tenant", id: tenant.id, label, href: `/microgrids/${microgrid.id}/setup/tenants/${tenant.id}` } as const;
    const tierCells = Object.fromEntries(
      tiers.flatMap((_, n) => {
        const part = bill.tier_breakdown?.[n];
        return [
          [`tier.${n + 1}.kwh`, energy(part?.kwh)],
          [`tier.${n + 1}.amount`, money(part?.amount)],
        ];
      }),
    );
    const links: LinkRef[] = [
      downloadBillLink(bill),
      { id: VIEW_HISTORY_LINK, label: "View history", href: periodHistoryHref(microgrid.id, period.id, { tenantId: tenant.id }) },
    ];
    return [
      {
        id: bill.id,
        entity: { kind: "lineItem", id: bill.id, label },
        related: [tenantRef],
        cells: {
          tenant: fmt.ref(tenantRef),
          begin: energy(bill.start_kwh),
          end: energy(bill.end_kwh),
          usage: energy(bill.usage_kwh),
          ...tierCells,
          total: money(bill.total_amount),
          source: bill.reading_source === null ? fmt.empty() : fmt.status("billingLineItemReadingSource", bill.reading_source),
          payment: fmt.status("billingLineItemPaymentStatus", bill.payment_status),
          // An absolute time where the legacy page says how long ago: a model has no clock.
          entered:
            bill.reading_source === "manual" && bill.entered_at
              ? fmt.text(`${bill.entered_by ?? "a user"} · ${fmt.datetime(bill.entered_at, period.timezone ?? "UTC").text}`)
              : fmt.empty(),
        },
        actions: rowActions(bill, tenant, i),
        links,
      },
    ];
  });

  // Over every bill, those of tenants the person cannot read included, as the
  // legacy page sums them; a bill with no usage yet counts as 0.
  let totals: Record<string, Value> | undefined;
  if (i.bills.length > 0) {
    const tierKwh = tiers.map(() => 0);
    const tierAmounts = tiers.map((): number[] => []);
    let usage = 0;
    for (const bill of i.bills) {
      usage += num(bill.usage_kwh);
      const breakdown = bill.tier_breakdown ?? [];
      // By index, and only as many tiers as the tariff has.
      for (let n = 0; n < breakdown.length && n < tiers.length; n++) {
        tierKwh[n] += num(breakdown[n].kwh);
        tierAmounts[n].push(num(breakdown[n].amount));
      }
    }
    // Money in minor units, as the periods list sums a period (../money.ts),
    // so the two show the same total.
    totals = {
      usage: fmt.energy(usage * 1000, { bare: true }),
      ...Object.fromEntries(
        tiers.flatMap((_, n) => [
          [`tier.${n + 1}.kwh`, fmt.energy(tierKwh[n] * 1000, { bare: true })],
          [`tier.${n + 1}.amount`, fmt.money(sumMoney(tierAmounts[n], currency), currency, { bare: true })],
        ]),
      ),
      total: fmt.money(
        sumMoney(
          i.bills.map((b) => num(b.total_amount)),
          currency,
        ),
        currency,
        { bare: true },
      ),
    };
  }

  // The copy figures, in the order of the columns a person copies.
  const copyKeys = columns.filter((c) => c.copy === "bare").map((c) => c.key);
  const ext: PeriodReviewExtData = {
    columns: copyKeys,
    rows: rows.map((row) => ({ id: row.id, figures: copyKeys.map((k) => copyFigure(row.cells[k])) })),
    totals: totals ? copyKeys.map((k) => (totals[k] ? copyFigure(totals[k]) : null)) : [],
  };

  const links: LinkRef[] = [{ id: VIEW_HISTORY_LINK, label: "View history", href: historyHref }];
  // A draft links to its close checklist, with or without bills: the
  // checklist says what blocks the close, where the legacy page shows a
  // disabled Close Period button. Not attached as a section, which would run
  // the close review on every load of this view.
  if (period.status === "draft") {
    links.push({ id: CLOSE_CHECKLIST_LINK, label: "Close period", href: closeChecklistHref(microgrid.id, period.id) });
  }
  // The bills' payment links, for draft and closed periods alike (both are
  // payable); left out with no bills, which have none. Labelled for the
  // links, not a send: the view sends nothing (./send-queue-model.ts).
  if (i.bills.length > 0) {
    links.push({ id: SEND_QUEUE_LINK, label: SEND_QUEUE_LINK_LABEL, icon: "payments", href: sendQueueHref(microgrid.id, period.id) });
  }
  // Left out with no bills, where the legacy page shows it disabled.
  if (i.bills.length > 0) {
    links.push({
      id: EXPORT_CSV_LINK,
      label: "Export CSV",
      icon: "download",
      href: `/api/billing-periods/${period.id}/export-csv`,
      download: {
        mime: "text/csv",
        filename: buildCsvFilename({ microgridName: microgrid.name, startDate: period.start_date, endDate: period.end_date }),
      },
    });
  }

  // Generating from meter data, on a draft with tenants: the header's action,
  // and at zero rows the empty state's call to action (a GUI then draws it
  // once, in the empty state). Labelled as the legacy header labels its
  // button: Generate before the first bill, Refresh Readings after.
  const generate: ActionLink | null =
    period.status === "draft" && i.tenants.length > 0
      ? {
          action: GENERATE_FROM_METERS_ACTION.id,
          params: { periodId: period.id },
          label: i.bills.length === 0 ? GENERATE_FROM_METERS_ACTION.title : REFRESH_FROM_METERS_LABEL,
        }
      : null;

  // The legacy titles.
  const empty: LoadedModel<"collection">["body"]["empty"] =
    i.tenants.length === 0
      ? { title: "No tenants configured for this microgrid." }
      : generate
        ? {
            title: "No billing data yet.",
            text: "Generate bills from meter data to read each tenant's meter for this period and calculate their bills.",
            action: generate,
          }
        : { title: "No billing data yet." };

  return {
    // A one-day period shows its one date, as the legacy list does.
    title: period.start_date === period.end_date ? fmt.date(period.start_date).text : label,
    ...(period.timezone ? { subtitle: period.timezone } : {}),
    entity: { kind: "billingPeriod", id: period.id, label },
    actions: generate ? [generate] : [],
    links,
    body: {
      columns,
      rows,
      ...(totals ? { totals } : {}),
      empty,
    },
    ext: { schema: PERIOD_REVIEW_EXT_SCHEMA, data: ext },
  };
}

/**
 * What generating a period's bills from meter data would do, as
 * billing.generate-from-meters' confirmation says it
 * (prepareGenerateFromMeters in ./period-review.ts): the bill engine's
 * choices with guardExistingBills (src/lib/billing/generate.ts), in its
 * order. A manual bill is kept; an invoiced, paid or refunded one left; any
 * other tenant is read from its meter if meterCoverage says so. Otherwise a
 * tenant with no bill is not billed, and one with a bill keeps it as it is,
 * not refreshed (the engine writes nothing for them and says `hadBill`). It
 * cannot foresee a meter with no data for the period. If the engine's
 * choices change, change this with them.
 */
export type GenerateReadiness = {
  /** Tenants whose meter is read. */
  fromMeters: number;
  /** Of those, the ones that have a bill, which is recalculated if its figures changed. */
  refresh: number;
  /**
   * Of `refresh`, bills with a pending payment link (link_generated). They
   * are recalculated like any other; if a total changes, the bill's link is
   * cleared (fn_record_line_item_with_audit) and the result counts it
   * (summarizeGenerateFromMeters' paymentLinksCleared). If that function
   * stops clearing the link on a new total, revisit this count and its
   * warning (paymentLinkWarning in ./period-review.ts).
   */
  withPaymentLink: number;
  /** Manual bills, kept. */
  kept: number;
  /** Invoiced, paid or refunded bills, left as they are. */
  left: number;
  /** Tenants with no bill and no meter to read for the period, in the order given: not billed. */
  notBilled: NotRead[];
  /** Tenants with a bill (not manual, paid, invoiced or refunded) and no meter to read: their bill is left as it is. */
  notRefreshed: NotRead[];
};

/** Why a tenant's meter is not read: meterCoverage's answer, which the run's result words the same way. */
export type NotRead = { tenantName: string; reason: "no_meter" | "assignment_gap" };

export function generateReadiness(
  period: { start_date: string; end_date: string },
  tenants: readonly { id: string; display_name: string; primaryLinks: readonly PrimaryMeterLink[] }[],
  bills: readonly { tenant_id: string; reading_source: string | null; payment_status: string; invoice_number: string | null }[],
): GenerateReadiness {
  const billByTenant = new Map(bills.map((b) => [b.tenant_id, b]));
  const out: GenerateReadiness = { fromMeters: 0, refresh: 0, withPaymentLink: 0, kept: 0, left: 0, notBilled: [], notRefreshed: [] };
  for (const t of tenants) {
    const bill = billByTenant.get(t.id);
    if (bill?.reading_source === "manual") {
      out.kept++;
      continue;
    }
    if (bill && (bill.invoice_number !== null || bill.payment_status === "paid" || bill.payment_status === "refunded")) {
      out.left++;
      continue;
    }
    const coverage = meterCoverage(t.primaryLinks, period);
    if (coverage === "metered") {
      out.fromMeters++;
      if (bill) out.refresh++;
      if (bill?.payment_status === "link_generated") out.withPaymentLink++;
    } else {
      (bill ? out.notRefreshed : out.notBilled).push({ tenantName: t.display_name, reason: coverage });
    }
  }
  return out;
}
