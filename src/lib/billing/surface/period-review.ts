import "server-only";

/**
 * The loader of the `billing.period-review` view, and the availability and
 * prepare steps of the actions it offers on the period and on each bill.
 *
 * Everything here reads through the person's own client (row-level
 * security) and composes no capability, as the legacy period page reads:
 * billing_periods, billing_line_items and rate_schedules are FOR ALL on
 * user_can_access_microgrid. It also reads tenants, tenant_devices, devices
 * and edges (community management's and metering's tables) for each
 * tenant's name, edge availability and meter assignment, as the legacy page
 * and the usage route do; if their policies change, revisit what this shows
 * and when a usage correction is offered. The view loads while billing is
 * off, and the host shows the gate's notice with every action disabled.
 * The routes are the authority on every write; availability and prepare
 * only explain a refusal before it happens.
 *
 * A refusal carries fixed copy, never a database message.
 */
import type { Ceremony } from "@/lib/gui/contract";
import type { Fmt, Loaded, LoadedModel, SurfaceRequest } from "@/lib/gui/surface";
import { rolesIncludeSuperAdmin } from "@/lib/auth/access";
import { ALLOWED_MANUAL_TRANSITIONS, type PaymentStatus } from "@/lib/payments/state";
import { tenantNames } from "../close";
import type { PrimaryMeterLink } from "../meter-coverage";
import { GENERATE_FROM_METERS_COPY, REGENERATE_PAID_ACKNOWLEDGEMENT, REGENERATE_REFUSAL_COPY, USAGE_REFUSAL_COPY } from "../schemas";
import { pageAfter, readAllPages, readAllPagesInOrder } from "./pages";
import {
  buildPeriodReviewModel,
  generateReadiness,
  PERIOD_REVIEW_MAX_ROWS,
  PERIOD_REVIEW_MAX_TIERS,
  periodLabel,
  SUPER_ADMIN_ONLY_STATUSES,
  type NotRead,
  type ReviewBill,
  type ReviewTenant,
} from "./period-review-model";

type Refusal = Extract<Loaded<never>, { ok: false }>;

export const PERIOD_REVIEW_REFUSALS = {
  notFound: { ok: false, status: 404, message: "This billing period could not be found." },
  unavailable: { ok: false, status: 503, message: "Could not load this billing period right now. Try again shortly." },
  // The legacy period page's copy, kept when this view took its URL.
  noTariff: {
    ok: false,
    status: 409,
    message:
      "This period has no pinned tariff. For an older billed period, an administrator must verify and reconcile its historical tariff before invoices or corrections can be shown.",
  },
  tooLarge: { ok: false, status: 500, message: "This period has more bills or tariff tiers than this view can show." },
} as const satisfies Record<string, Refusal>;

export const BILL_REFUSALS = {
  notFound: { ok: false, status: 404, message: "This bill could not be found." },
  unavailable: { ok: false, status: 503, message: "Could not check this bill right now. Try again shortly." },
  // The regenerate route's copy (REGENERATE_REFUSAL_COPY).
  refunded: { ok: false, status: 409, message: REGENERATE_REFUSAL_COPY.refunded },
  closed: { ok: false, status: 409, message: REGENERATE_REFUSAL_COPY.closed },
  invoiced: { ok: false, status: 409, message: REGENERATE_REFUSAL_COPY.invoiced },
  // The payment-status route's copy (src/app/api/billing-line-items/[lineItemId]/payment-status/route.ts).
  superAdmin: {
    ok: false,
    status: 403,
    message: "Only super admins can mark a bill as failed or refunded — this is a reconciliation action.",
  },
  noOp: { ok: false, status: 409, message: "Bill is already in that state." },
  transition: { ok: false, status: 409, message: "That status change is not allowed for manual edits." },
} as const satisfies Record<string, Refusal>;

/**
 * generate-from-meters' refusals: the route's own copy
 * (GENERATE_FROM_METERS_COPY), and the review's for a period it cannot read.
 */
export const GENERATE_REFUSALS = {
  notFound: PERIOD_REVIEW_REFUSALS.notFound,
  unavailable: PERIOD_REVIEW_REFUSALS.unavailable,
  closed: { ok: false, status: 409, message: GENERATE_FROM_METERS_COPY.closed },
  nothingToRead: { ok: false, status: 409, message: GENERATE_FROM_METERS_COPY.nothingToRead },
} as const satisfies Record<string, Refusal>;

/**
 * record-usage's refusals: the usage route's own copy (USAGE_REFUSAL_COPY),
 * each a 409 as the route answers it.
 */
export const USAGE_REFUSALS = {
  closed: { ok: false, status: 409, message: USAGE_REFUSAL_COPY.closed },
  invoiced: { ok: false, status: 409, message: USAGE_REFUSAL_COPY.invoiced },
  refunded: { ok: false, status: 409, message: USAGE_REFUSAL_COPY.refunded },
  metered: { ok: false, status: 409, message: USAGE_REFUSAL_COPY.metered },
  noStart: { ok: false, status: 409, message: USAGE_REFUSAL_COPY.noStart },
} as const satisfies Record<string, Refusal>;

type PrimaryLink = {
  effective_from: string;
  effective_to: string | null;
  devices: { openems_component_id: string | null; edges: { openems_edge_id: string | null } | null } | null;
};
type TenantRow = { id: string; display_name: string; unit_label: string | null; tenant_devices: PrimaryLink[] | null };
type BillRow = Omit<ReviewBill, "entered_by" | "start_kwh" | "end_kwh" | "usage_kwh" | "total_amount"> & {
  start_kwh: number | string | null;
  end_kwh: number | string | null;
  usage_kwh: number | string | null;
  total_amount: number | string;
  entered_by_user_id: string | null;
};
type ActorRow = { user_id: string | null; first_name: string | null; last_name: string | null; email: string | null };

const one = <T>(v: T | T[] | null | undefined): T | null => (Array.isArray(v) ? (v[0] ?? null) : (v ?? null));
const numOrNull = (v: number | string | null): number | null => (v === null ? null : Number(v));

/** A primary meter assignment that overlaps the period, as the usage route tests it. */
const overlaps = (link: { effective_from: string; effective_to: string | null }, start: string, end: string) =>
  link.effective_from <= end && (link.effective_to === null || link.effective_to > start);

/** First and last name, then email, then nothing: as the legacy page names an actor. */
function actorName(row: ActorRow | undefined): string | null {
  if (!row) return null;
  const name = [row.first_name, row.last_name].filter((s): s is string => typeof s === "string" && s.length > 0).join(" ").trim();
  return name || row.email || null;
}

export async function loadPeriodReview(req: SurfaceRequest): Promise<Loaded<LoadedModel<"collection">>> {
  const microgridId = req.params.id;
  const [periodRes, microgridRes] = await Promise.all([
    req.supabase
      .from("billing_periods")
      .select("id, microgrid_id, start_date, end_date, status, timezone, rate_schedule_id")
      .eq("id", req.params.periodId)
      .eq("microgrid_id", microgridId)
      .maybeSingle<{
        id: string;
        microgrid_id: string;
        start_date: string;
        end_date: string;
        status: "draft" | "closed";
        timezone: string | null;
        rate_schedule_id: string | null;
      }>(),
    req.supabase
      .from("microgrids")
      .select("id, name, currency")
      .eq("id", microgridId)
      .maybeSingle<{ id: string; name: string; currency: string | null }>(),
  ]);
  if (periodRes.error || microgridRes.error) return PERIOD_REVIEW_REFUSALS.unavailable;
  const period = periodRes.data;
  const microgrid = microgridRes.data;
  if (!period || !microgrid) return PERIOD_REVIEW_REFUSALS.notFound;
  // Amounts must be explained by the period's own tariff, never the microgrid's latest.
  if (!period.rate_schedule_id) return PERIOD_REVIEW_REFUSALS.noTariff;

  const [scheduleRes, bills, tenants] = await Promise.all([
    req.supabase
      .from("rate_schedules")
      .select("id, tiers")
      .eq("id", period.rate_schedule_id)
      .eq("microgrid_id", microgrid.id)
      .maybeSingle<{ id: string; tiers: { label: string }[] | null }>(),
    readAllPages<BillRow>((after) =>
      pageAfter(
        req.supabase
          .from("billing_line_items")
          .select(
            "id, tenant_id, device_id, start_kwh, end_kwh, usage_kwh, tier_breakdown, total_amount, reading_source, payment_status, invoice_number, entered_at, entered_by_user_id",
            { count: "exact" },
          )
          .eq("billing_period_id", period.id),
        after,
      ),
    ),
    // In name order, as the legacy table lists tenants; only listed, never summed.
    readAllPagesInOrder<TenantRow>((from, to) =>
      req.supabase
        .from("tenants")
        .select("id, display_name, unit_label, tenant_devices(role, effective_from, effective_to, devices(openems_component_id, edges(openems_edge_id)))", {
          count: "exact",
        })
        .eq("microgrid_id", microgrid.id)
        .eq("tenant_devices.role", "primary_consumption_meter")
        .order("display_name")
        .order("id")
        .range(from, to),
    ),
  ]);
  if (scheduleRes.error || bills === null || tenants === null) return PERIOD_REVIEW_REFUSALS.unavailable;
  if (!scheduleRes.data) return PERIOD_REVIEW_REFUSALS.noTariff;
  const tiers = (Array.isArray(scheduleRes.data.tiers) ? scheduleRes.data.tiers : []).map((t) => ({ label: String(t?.label ?? "") }));
  if (tiers.length > PERIOD_REVIEW_MAX_TIERS) return PERIOD_REVIEW_REFUSALS.tooLarge;
  const billed = new Set(bills.map((b) => b.tenant_id));
  if (tenants.filter((t) => billed.has(t.id)).length > PERIOD_REVIEW_MAX_ROWS) return PERIOD_REVIEW_REFUSALS.tooLarge;

  const reviewTenants: ReviewTenant[] = tenants.map((t) => {
    const links = t.tenant_devices ?? [];
    // As the legacy page decides it: the first primary assignment's meter and edge carry OpenEMS ids.
    const device = one(links[0]?.devices);
    const edge = one(device?.edges);
    return {
      id: t.id,
      display_name: t.display_name,
      unit_label: t.unit_label,
      edgeAvailable: device !== null && device.openems_component_id !== null && edge !== null && edge.openems_edge_id !== null,
      meterLinkInPeriod: links.some((l) => overlaps(l, period.start_date, period.end_date)),
    };
  });

  // Who entered each manual reading, through the same function the legacy
  // page asks. A failed or partial answer leaves those names out ("a user").
  const actorIds = [...new Set(bills.map((b) => b.entered_by_user_id).filter((id): id is string => typeof id === "string" && id.length > 0))];
  const actors = new Map<string, ActorRow>();
  if (actorIds.length > 0) {
    const { data, error } = await req.supabase.rpc("fn_list_visible_users", { _target_user_ids: actorIds });
    if (!error) for (const row of (data ?? []) as ActorRow[]) if (row.user_id && !actors.has(row.user_id)) actors.set(row.user_id, row);
  }

  const reviewBills: ReviewBill[] = bills.map((b) => ({
    id: b.id,
    tenant_id: b.tenant_id,
    device_id: b.device_id,
    // NUMERIC columns, as numbers: a prefill must parse as one.
    start_kwh: numOrNull(b.start_kwh),
    end_kwh: numOrNull(b.end_kwh),
    usage_kwh: numOrNull(b.usage_kwh),
    tier_breakdown: Array.isArray(b.tier_breakdown) ? b.tier_breakdown : null,
    total_amount: Number(b.total_amount ?? 0),
    reading_source: b.reading_source,
    payment_status: b.payment_status,
    invoice_number: b.invoice_number,
    entered_at: b.entered_at,
    entered_by: b.entered_by_user_id ? actorName(actors.get(b.entered_by_user_id)) : null,
  }));

  return {
    ok: true,
    model: buildPeriodReviewModel({
      microgrid: { id: microgrid.id, name: microgrid.name, currency: microgrid.currency ?? "UGX" },
      period: { id: period.id, start_date: period.start_date, end_date: period.end_date, status: period.status, timezone: period.timezone },
      tiers,
      tenants: reviewTenants,
      bills: reviewBills,
      superAdmin: rolesIncludeSuperAdmin(req.roles),
      fmt: req.fmt,
    }),
  };
}

// ── Availability ────────────────────────────────────────────────────────────
// One read each (two for record-usage), as the budget is shared by every
// action on the view. Each throws on a failed read, so the host shows the
// action as not checked.

/** generate-from-meters: on a draft only, as its route refuses a closed period. */
export async function generateFromMetersAvailable(req: SurfaceRequest, ids: string[]): Promise<Record<string, true | string>> {
  const { data, error } = await req.supabase.from("billing_periods").select("id, status").in("id", ids);
  if (error) throw new Error("billing.generate-from-meters: availability not read");
  const status = new Map(((data ?? []) as { id: string; status: string }[]).map((p) => [p.id, p.status]));
  return Object.fromEntries(
    ids.map((id): [string, true | string] => {
      const s = status.get(id);
      if (s === undefined) return [id, GENERATE_REFUSALS.notFound.message];
      return [id, s === "draft" ? true : GENERATE_REFUSALS.closed.message];
    }),
  );
}

/**
 * Why the regenerate route would refuse this bill, in its order
 * (src/app/api/billing-line-items/[lineItemId]/regenerate/route.ts), or null.
 * The paid-bill acknowledgement is not a refusal: prepare asks for it.
 */
function regenerateRefusal(bill: { payment_status: string; invoice_number: string | null }, periodStatus: string): Refusal | null {
  if (periodStatus !== "draft") return BILL_REFUSALS.closed;
  if (bill.invoice_number !== null) return BILL_REFUSALS.invoiced;
  if (bill.payment_status === "refunded") return BILL_REFUSALS.refunded;
  return null;
}

/** regenerate-bill: a bill in a draft, not invoiced and not refunded. */
export async function regenerateBillAvailable(req: SurfaceRequest, ids: string[]): Promise<Record<string, true | string>> {
  const { data, error } = await req.supabase
    .from("billing_line_items")
    .select("id, payment_status, invoice_number, billing_periods(status)")
    .in("id", ids);
  if (error) throw new Error("billing.regenerate-bill: availability not read");
  type Row = {
    id: string;
    payment_status: string;
    invoice_number: string | null;
    billing_periods: { status: string } | { status: string }[] | null;
  };
  const byId = new Map(((data ?? []) as Row[]).map((b) => [b.id, b]));
  return Object.fromEntries(
    ids.map((id): [string, true | string] => {
      const bill = byId.get(id);
      const period = one(bill?.billing_periods);
      if (!bill || !period) return [id, BILL_REFUSALS.notFound.message];
      return [id, regenerateRefusal({ payment_status: bill.payment_status, invoice_number: bill.invoice_number ?? null }, period.status)?.message ?? true];
    }),
  );
}

type AssignmentDates = { effective_from: string; effective_to: string | null };

/**
 * Why the usage route would refuse a correction of this bill, in its order
 * (src/app/api/billing-line-items/[lineItemId]/usage/route.ts), or null.
 * `links` are the tenant's primary meter assignments, any period. The
 * paid-bill acknowledgement is not a refusal: prepare asks for it. If the
 * route's checks change, revisit.
 */
function usageRefusal(
  bill: { device_id: string | null; start_kwh: number | string | null; payment_status: string; invoice_number: string | null },
  period: { status: string; start_date: string; end_date: string },
  links: readonly AssignmentDates[],
): Refusal | null {
  if (period.status !== "draft") return USAGE_REFUSALS.closed;
  if (bill.invoice_number !== null) return USAGE_REFUSALS.invoiced;
  if (bill.payment_status === "refunded") return USAGE_REFUSALS.refunded;
  if (bill.device_id !== null || links.some((l) => overlaps(l, period.start_date, period.end_date))) return USAGE_REFUSALS.metered;
  if (bill.start_kwh === null) return USAGE_REFUSALS.noStart;
  return null;
}

/** The tenants' primary meter assignments, as the usage route reads them, or null when they cannot be read. */
async function primaryAssignments(req: SurfaceRequest, tenantIds: string[]): Promise<Map<string, AssignmentDates[]> | null> {
  const byTenant = new Map<string, AssignmentDates[]>();
  if (tenantIds.length === 0) return byTenant;
  const { data, error } = await req.supabase
    .from("tenant_devices")
    .select("tenant_id, effective_from, effective_to")
    .in("tenant_id", tenantIds)
    .eq("role", "primary_consumption_meter");
  if (error) return null;
  for (const l of (data ?? []) as ({ tenant_id: string } & AssignmentDates)[]) {
    byTenant.set(l.tenant_id, [...(byTenant.get(l.tenant_id) ?? []), l]);
  }
  return byTenant;
}

/** record-usage: where the usage route accepts a correction (usageRefusal). */
export async function recordUsageAvailable(req: SurfaceRequest, ids: string[]): Promise<Record<string, true | string>> {
  const { data, error } = await req.supabase
    .from("billing_line_items")
    .select("id, tenant_id, device_id, start_kwh, payment_status, invoice_number, billing_periods(status, start_date, end_date)")
    .in("id", ids);
  if (error) throw new Error("billing.record-usage: availability not read");
  type Row = {
    id: string;
    tenant_id: string;
    device_id: string | null;
    start_kwh: number | string | null;
    payment_status: string;
    invoice_number: string | null;
    billing_periods: { status: string; start_date: string; end_date: string } | { status: string; start_date: string; end_date: string }[] | null;
  };
  const items = (data ?? []) as Row[];
  const linksByTenant = await primaryAssignments(req, [...new Set(items.map((b) => b.tenant_id))]);
  if (!linksByTenant) throw new Error("billing.record-usage: availability not read");
  const byId = new Map(items.map((b) => [b.id, b]));
  return Object.fromEntries(
    ids.map((id): [string, true | string] => {
      const bill = byId.get(id);
      const period = one(bill?.billing_periods);
      if (!bill || !period) return [id, BILL_REFUSALS.notFound.message];
      const bare = { ...bill, invoice_number: bill.invoice_number ?? null };
      return [id, usageRefusal(bare, period, linksByTenant.get(bill.tenant_id) ?? [])?.message ?? true];
    }),
  );
}

// ── Prepare ─────────────────────────────────────────────────────────────────
// Each only reads, and refuses with fixed copy.

type BillForPrepare = {
  id: string;
  total_amount: number | string;
  payment_status: PaymentStatus;
  invoice_number?: string | null;
  tenants: { display_name: string } | { display_name: string }[] | null;
  billing_periods:
    | { start_date: string; end_date: string; status?: string; microgrids: { currency: string | null } | { currency: string | null }[] | null }
    | { start_date: string; end_date: string; status?: string; microgrids: { currency: string | null } | { currency: string | null }[] | null }[]
    | null;
};

/** The bill's tenant, period and currency, or a refusal. `B` names the further columns read. */
async function readBill<B extends BillForPrepare = BillForPrepare>(req: SurfaceRequest, lineItemId: string, columns: string) {
  const { data, error } = await req.supabase.from("billing_line_items").select(columns).eq("id", lineItemId).maybeSingle<B>();
  if (error) return BILL_REFUSALS.unavailable;
  const period = one(data?.billing_periods);
  if (!data || !period) return BILL_REFUSALS.notFound;
  const currency = one(period.microgrids)?.currency ?? "UGX";
  const tenant = one(data.tenants)?.display_name ?? "";
  const facts = [
    { label: "Tenant", value: req.fmt.text(tenant) },
    { label: "Period", value: req.fmt.text(periodLabel(req.fmt, period.start_date, period.end_date)) },
  ];
  return { ok: true as const, bill: data, period, currency, facts, tenant };
}

/**
 * billing.generate-from-meters' confirmation: what the run would do, from
 * the period's tenants, their primary meter links and its bills, read
 * through the person's own client as the review reads them, and decided as
 * the engine decides (generateReadiness in ./period-review-model.ts). It
 * pins no tariff and reads no meter, so it cannot say which meters have
 * data; a warning says the result counts those. A closed period, and a
 * period with no meter to read, are refused, the second because the run
 * would bill no one.
 */
export async function prepareGenerateFromMeters(
  req: SurfaceRequest,
  input: { params: Record<string, string>; body?: unknown },
): Promise<Loaded<Ceremony>> {
  const { data: period, error } = await req.supabase
    .from("billing_periods")
    .select("id, microgrid_id, start_date, end_date, status")
    .eq("id", input.params.periodId)
    .maybeSingle<{ id: string; microgrid_id: string; start_date: string; end_date: string; status: string }>();
  if (error) return GENERATE_REFUSALS.unavailable;
  if (!period) return GENERATE_REFUSALS.notFound;
  if (period.status !== "draft") return GENERATE_REFUSALS.closed;

  const [bills, tenants] = await Promise.all([
    readAllPages<{ id: string; tenant_id: string; reading_source: string | null; payment_status: string; invoice_number: string | null }>((after) =>
      pageAfter(
        req.supabase
          .from("billing_line_items")
          .select("id, tenant_id, reading_source, payment_status, invoice_number", { count: "exact" })
          .eq("billing_period_id", period.id),
        after,
      ),
    ),
    // As the engine reads them: every tenant of the microgrid, with its
    // primary links, in pages by id, since they are counted; put in name
    // order below for the names the confirmation lists.
    readAllPages<{ id: string; display_name: string; tenant_devices: PrimaryMeterLink[] | null }>((after) =>
      pageAfter(
        req.supabase
          .from("tenants")
          .select("id, display_name, tenant_devices(role, effective_from, effective_to, devices(openems_component_id, edges(openems_edge_id)))", {
            count: "exact",
          })
          .eq("microgrid_id", period.microgrid_id)
          .eq("tenant_devices.role", "primary_consumption_meter"),
        after,
      ),
    ),
  ]);
  if (bills === null || tenants === null) return GENERATE_REFUSALS.unavailable;

  // Sorted here, in the request's locale, because the read above is by id so
  // the counts match the engine's. The not-billed section (./not-billed.ts),
  // the review's own tenants read above and the close review sort by
  // display_name in Postgres instead, so where the database's collation and
  // the locale's differ (case, accents), this confirmation can list the
  // names in another order, and name other tenants among the five it shows
  // before "and N more". The counts are the same either way. If the names
  // must match the section, sort both the same way.
  const byName = [...tenants].sort((a, b) => a.display_name.localeCompare(b.display_name, req.locale) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const r = generateReadiness(
    period,
    byName.map((t) => ({ id: t.id, display_name: t.display_name, primaryLinks: t.tenant_devices ?? [] })),
    bills,
  );
  if (r.fromMeters === 0) return GENERATE_REFUSALS.nothingToRead;

  const count = (n: number) => req.fmt.number(n);
  const facts = [
    { label: "Period", value: req.fmt.text(periodLabel(req.fmt, period.start_date, period.end_date)) },
    { label: "Read from meters", value: count(r.fromMeters) },
    ...(r.refresh > 0 ? [{ label: "Of these, already billed", value: count(r.refresh) }] : []),
    ...(r.withPaymentLink > 0 ? [{ label: "Of these, with a pending payment link", value: count(r.withPaymentLink) }] : []),
    ...(r.kept > 0 ? [{ label: "Kept, entered by hand", value: count(r.kept) }] : []),
    ...(r.left > 0 ? [{ label: "Left as they are: paid, invoiced or refunded", value: count(r.left) }] : []),
    ...notReadFacts(req.fmt, "Not billed", r.notBilled),
    ...notReadFacts(req.fmt, "Bill left as it is, not refreshed", r.notRefreshed),
  ];
  return {
    ok: true,
    model: {
      type: "ceremony",
      statement:
        "Read each tenant's meter for this period and calculate their bills. Bills entered by hand, and paid, invoiced or refunded bills, are left as they are; any other bill is recalculated, one with a pending payment link included.",
      facts,
      warnings: [
        ...notReadWarnings("so not billed", r.notBilled),
        ...notReadWarnings("so their bills are left as they are, not refreshed", r.notRefreshed),
        ...(r.withPaymentLink > 0 ? [paymentLinkWarning(req.fmt, r.withPaymentLink)] : []),
        ...(r.refresh > 0 ? [CHECKOUT_WARNING] : []),
        "A tenant whose meter has no data for the period is not billed, and a bill they already have is left as it is; the result says how many.",
        "Where a meter's starting reading is unknown, its bill bills the usage the meter measured and leaves the starting and ending readings blank.",
      ],
      acknowledgements: [],
    },
  };
}

/**
 * What a new total does to a bill's payment, as the database does it: a
 * pending Pesapal link is cleared (fn_record_line_item_with_audit), and an
 * open checkout of the bill is set to needs_reconciliation, so a payment
 * completed through it is held for reconciliation rather than marking the
 * bill paid (fn_payment_bill_revision, fn_payment_commit_verification). If
 * either changes, change these.
 */
function paymentLinkWarning(fmt: Fmt, n: number): string {
  return n === 1
    ? `${fmt.number(1).text} bill to be recalculated has a pending payment link. If its total changes, the link stops working and the tenant needs a new one.`
    : `${fmt.number(n).text} bills to be recalculated have a pending payment link. Where a bill's total changes, its link stops working and the tenant needs a new one.`;
}
const CHECKOUT_WARNING =
  "If a bill's total changes, a payment already started for it is held for reconciliation instead of marking the bill paid.";

/**
 * Why a tenant's meter is not read, as the run's result words it
 * (summarizeGenerateFromMeters: "with no meter", "with a meter assignment
 * gap"), so the confirmation and the result name the same problem.
 */
const NOT_READ_REASON = {
  no_meter: { fact: "no meter for the period", warning: "No meter for this period" },
  assignment_gap: {
    fact: "a meter assignment gap",
    warning: "A meter assignment gap in this period (no one meter assigned for all of it)",
  },
} as const satisfies Record<NotRead["reason"], { fact: string; warning: string }>;

const REASONS = Object.keys(NOT_READ_REASON) as NotRead["reason"][];

function notReadFacts(fmt: Fmt, label: string, list: readonly NotRead[]) {
  return REASONS.flatMap((reason) => {
    const n = list.filter((t) => t.reason === reason).length;
    return n > 0 ? [{ label: `${label}: ${NOT_READ_REASON[reason].fact}`, value: fmt.number(n) }] : [];
  });
}

function notReadWarnings(outcome: string, list: readonly NotRead[]): string[] {
  return REASONS.flatMap((reason) => {
    const named = list.filter((t) => t.reason === reason);
    return named.length > 0 ? [`${NOT_READ_REASON[reason].warning}, ${outcome}: ${tenantNames(named)}.`] : [];
  });
}

/** The paid bill's acknowledgement: the legacy regenerate dialog's warning. */
export const REGENERATE_PAID_LABEL =
  "The bill is currently marked paid. Regenerating will recalculate the readings and totals; the payment record (paid_at, paid_by_user_id, payment_notes, pesapal_order_id, payment_events history) is preserved.";

/**
 * billing.regenerate-bill's confirmation: whose bill, its current total and
 * payment status, and for a paid bill the legacy dialog's warning as an
 * acknowledgement to tick, which the route requires
 * (REGENERATE_PAID_ACKNOWLEDGEMENT). A bill in a closed period, an invoiced
 * bill and a refunded one are refused, as the route refuses them. It shows
 * no new total: the read-only preview re-pins a draft period's tariff,
 * which a prepare must not do. The route answers with the previous and new
 * totals in its message, which the host passes on as the action's result
 * (invoke.ts) and Gridtop's period review shows under the control.
 */
export async function prepareRegenerateBill(
  req: SurfaceRequest,
  input: { params: Record<string, string>; body?: unknown },
): Promise<Loaded<Ceremony>> {
  const read = await readBill(
    req,
    input.params.lineItemId,
    "id, total_amount, payment_status, invoice_number, tenants(display_name), billing_periods(start_date, end_date, status, microgrids(currency))",
  );
  if (!read.ok) return read;
  const { bill, period, currency, facts } = read;
  const refused = regenerateRefusal({ payment_status: bill.payment_status, invoice_number: bill.invoice_number ?? null }, period.status ?? "");
  if (refused) return refused;
  const acknowledgements = bill.payment_status === "paid" ? [{ id: REGENERATE_PAID_ACKNOWLEDGEMENT, label: REGENERATE_PAID_LABEL }] : [];
  return {
    ok: true,
    model: {
      type: "ceremony",
      statement: "Regenerate this bill from meter data or the readings you enter.",
      facts: [
        ...facts,
        { label: "Current total", value: req.fmt.money(Number(bill.total_amount), currency) },
        { label: "Payment", value: req.fmt.status("billingLineItemPaymentStatus", bill.payment_status) },
      ],
      warnings: [],
      acknowledgements,
    },
  };
}

/** The paid bill's acknowledgement on a usage correction: regenerate-bill's, in this action's words. */
export const RECORD_USAGE_PAID_LABEL =
  "The bill is currently marked paid. Correcting its usage recalculates its readings and total; it stays marked paid, with its payment history.";

/**
 * billing.record-usage's confirmation (#247): whose bill, its current usage,
 * total and payment status, and for a paid bill an acknowledgement to tick,
 * which the usage route requires (REGENERATE_PAID_ACKNOWLEDGEMENT, the one
 * regenerate-bill asks for). A bill the route would refuse is refused with
 * its copy (usageRefusal). It shows no new total, as regenerate-bill shows
 * none: computing one pins a draft period's tariff, which a prepare must
 * not do. The route answers with the bill as written.
 */
export async function prepareRecordUsage(
  req: SurfaceRequest,
  input: { params: Record<string, string>; body?: unknown },
): Promise<Loaded<Ceremony>> {
  type UsageBill = BillForPrepare & {
    tenant_id: string;
    device_id: string | null;
    start_kwh: number | string | null;
    usage_kwh: number | string | null;
  };
  const read = await readBill<UsageBill>(
    req,
    input.params.lineItemId,
    "id, tenant_id, device_id, start_kwh, usage_kwh, total_amount, payment_status, invoice_number, tenants(display_name), billing_periods(start_date, end_date, status, microgrids(currency))",
  );
  if (!read.ok) return read;
  const { bill, period, currency, facts } = read;
  const links = await primaryAssignments(req, [bill.tenant_id]);
  if (!links) return BILL_REFUSALS.unavailable;
  const refused = usageRefusal(
    { ...bill, invoice_number: bill.invoice_number ?? null },
    { ...period, status: period.status ?? "" },
    links.get(bill.tenant_id) ?? [],
  );
  if (refused) return refused;
  const acknowledgements = bill.payment_status === "paid" ? [{ id: REGENERATE_PAID_ACKNOWLEDGEMENT, label: RECORD_USAGE_PAID_LABEL }] : [];
  return {
    ok: true,
    model: {
      type: "ceremony",
      statement: "Correct this bill's usage with the reading you enter.",
      facts: [
        ...facts,
        {
          label: "Current usage",
          value: (bill.usage_kwh ?? null) === null ? req.fmt.empty() : req.fmt.energy(Number(bill.usage_kwh) * 1000, { digits: 3 }),
        },
        { label: "Current total", value: req.fmt.money(Number(bill.total_amount), currency) },
        { label: "Payment", value: req.fmt.status("billingLineItemPaymentStatus", bill.payment_status) },
      ],
      warnings: [],
      acknowledgements,
    },
  };
}

/**
 * What a payment-status action's confirmation says. It does not name the new
 * status: the five actions share LineItemPaymentStatusBody, whose status the
 * form lets a person change after the host has prepared the action (prepare
 * runs once, with the loader's prefill), so a step that named the prefilled
 * status could confirm a different one. It shows the current status instead,
 * next to the form where the new one is chosen; the route enforces which
 * changes are allowed, who may make them, and that a refund carries the
 * tenant's name typed (only Mark as refunded's typed step sends it). If the
 * host comes to lock a prefilled field, or each status gets its own route,
 * name it here.
 */
const PAYMENT_STATEMENT = "Change this bill's payment status to the one chosen in the form.";

/**
 * The prepare of a payment-status action that sets `to` on a bill in one of
 * `from`. It re-checks the current status and the role, since the view's
 * offer can be up to one refresh old; the route stays the authority.
 */
export function preparePaymentStatus(
  to: PaymentStatus,
  from: readonly PaymentStatus[],
  o: { cancel?: true; typed?: true } = {},
) {
  return async (req: SurfaceRequest, input: { params: Record<string, string>; body?: unknown }): Promise<Loaded<Ceremony>> => {
    const read = await readBill(
      req,
      input.params.lineItemId,
      "id, payment_status, total_amount, tenants(display_name), billing_periods(start_date, end_date, microgrids(currency))",
    );
    if (!read.ok) return read;
    const { bill, currency, facts, tenant } = read;
    // A typed step asks for the tenant's name; a bill with no readable name cannot be confirmed that way.
    if (o.typed && tenant === "") return BILL_REFUSALS.transition;
    if (SUPER_ADMIN_ONLY_STATUSES.includes(to) && !rolesIncludeSuperAdmin(req.roles)) return BILL_REFUSALS.superAdmin;
    if (bill.payment_status === to) return BILL_REFUSALS.noOp;
    const allowed = ALLOWED_MANUAL_TRANSITIONS.some((t) => t.from === bill.payment_status && t.to === to);
    if (!from.includes(bill.payment_status) || !allowed) return BILL_REFUSALS.transition;
    return {
      ok: true,
      model: {
        type: "ceremony",
        statement: PAYMENT_STATEMENT,
        facts: [
          ...facts,
          { label: "Total", value: req.fmt.money(Number(bill.total_amount), currency) },
          { label: "Status now", value: req.fmt.status("billingLineItemPaymentStatus", bill.payment_status) },
        ],
        // The legacy row menu's dialog copy:
        // any change away from a pending link stops that link working.
        warnings: o.cancel
          ? ["The pending payment link stops working; they'll need a new link to pay."]
          : o.typed
            ? ["A refund is final: no change leads out of refunded."]
            : [],
        acknowledgements: [],
        ...(o.typed ? { typed: tenant } : {}),
      },
    };
  };
}

export const prepareMarkPaid = preparePaymentStatus("paid", ["unpaid", "failed", "link_generated"]);
export const prepareMarkUnpaid = preparePaymentStatus("unpaid", ["paid"]);
// Typed (review on #205): a refund is final, so the person types the tenant's name.
export const prepareMarkRefunded = preparePaymentStatus("refunded", ["paid"], { typed: true });
export const prepareMarkFailed = preparePaymentStatus("failed", ["link_generated"]);
export const prepareCancelPaymentLink = preparePaymentStatus("unpaid", ["link_generated"], { cancel: true });
