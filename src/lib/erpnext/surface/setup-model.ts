/**
 * setup-model.ts — an organization's ERPNext setup, as a `record` view
 * model (`erpnext.setup`, RFC #494 § 6.3; the decisions of 14 December 2026
 * on #494, item 5).
 *
 * Pure: no server-only import, no clock, no I/O. Four sections: the
 * connection (address, company, whether it passed its test and when), what
 * MGM records (customers, invoices, the cut-over date), the account mapping
 * (saved or not, and a summary; the mapping tab holds it), and the job's
 * last run with the postings' counts (the postings section lists them).
 * Times are UTC, labelled so, as the workers view's are (ADR-012 D25).
 *
 * The page's actions: save the connection, and once one is saved, test it
 * and choose what MGM records. The connection form starts at the saved
 * address, company and API key, never the secret, which no read returns
 * (the host also strips write-only fields from a prefill), so the person
 * types a secret only to change it and a save without one keeps the
 * connection tested (#511, point 3).
 *
 * The notice says, most urgent first, what stops MGM recording anything:
 * no connection, a connection that has not passed its test, no mapping, no
 * cut-over date (ADR-012 D2), the last run stopped by the books or the
 * mapping, postings that need attention (of the kinds that are on, as the
 * erpnext.attention watcher counts them, with those of a kind that is off
 * said apart, since no one can retry them until it is on again; ADR-012
 * D38); and that the address and company are fixed once any document is
 * recorded (amendment 6). The "Need attention" count is the postings
 * section's Needs attention filter's, every kind's, so the two agree. While a connection
 * is saved and nothing is chosen to record, it gives the next step of the
 * setup instead, in order: test the connection, save the mapping, choose
 * what to record.
 */
import type { Fmt, LoadedModel } from "@/lib/gui/surface";
import type { Tone } from "@/lib/gui/contract";
import type { ErpnextSetup } from "../capability";
import { attentionOn, type PostingCounts } from "../repository";
import type { SyncStateCode } from "../sync-codes";
import {
  SAVE_CONNECTION_ACTION,
  SAVE_SELECTION_ACTION,
  TEST_CONNECTION_ACTION,
} from "./names";
import { QUIET_SYNC_CODES, SYNC_STOP_MESSAGES } from "./posting-copy";

/** Every field key the view emits. */
export const SETUP_KEYS = [
  "books_address",
  "company",
  "connection",
  "tested",
  "customers",
  "invoices",
  "cutover",
  "mapping",
  "mapping_changed",
  "lines",
  "contact",
  "cost_centers",
  "tier_items",
  "last_run",
  "last_complete",
  "last_stop",
  "attention",
  "waiting",
  "recorded",
] as const;

export const SETUP_TITLE = "ERPNext";

const TONE_RANK: Readonly<Record<Tone, number>> = { neutral: 0, accent: 0, info: 1, success: 1, warning: 2, danger: 3 };

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** The lines of the setup page's notice, each with its tone; the most severe tone is the notice's. */
export function setupNotices(setup: ErpnextSetup, counts: PostingCounts): { tone: Tone; text: string }[] {
  const lines: { tone: Tone; text: string }[] = [];
  const c = setup.connection;
  if (!c) {
    lines.push({ tone: "info", text: "Connect MGM to the organization's books in ERPNext to start." });
    return lines;
  }
  const on = c.customers_mode !== "off" || c.invoices_mode !== "off";
  if (!on) {
    // Nothing is recorded yet: the setup's next step, in its order.
    lines.push({
      tone: "info",
      text: !c.verified
        ? "Next, test the connection: MGM records nothing until it passes."
        : !setup.mapping
          ? "Next, save the account mapping on the Mapping tab."
          : "Next, choose what to record: MGM records nothing in ERPNext now.",
    });
  }
  if (on && !c.verified) {
    lines.push({ tone: "warning", text: "The connection has not passed its test as it stands, so MGM records nothing. Test it." });
  }
  if (on && !setup.mapping) {
    lines.push({ tone: "warning", text: "No account mapping is saved, so MGM records nothing. Save it on the Mapping tab." });
  }
  if (on && c.cutover_date === null) {
    // Saved before a mode needed a cut-over date (fn_erpnext_save_selection, D2); the job takes no organization without one.
    lines.push({
      tone: "warning",
      text: "No cut-over date is set, so MGM records nothing. Choose what to record and set the day it starts from.",
    });
  }
  const last = setup.sync?.last_code as SyncStateCode | null | undefined;
  if (on && last && !QUIET_SYNC_CODES.has(last)) {
    lines.push({ tone: "warning", text: `The last run stopped: ${SYNC_STOP_MESSAGES[last] ?? last}` });
  }
  const attention = attentionOn(counts, c);
  if (attention > 0) {
    lines.push({
      tone: "warning",
      text: `${plural(attention, "posting needs", "postings need")} attention. Each says why, below.`,
    });
  }
  const attentionOff = counts.attention - attention;
  if (attentionOff > 0) {
    lines.push({
      tone: "info",
      text: `${plural(attentionOff, "posting", "postings")} of a kind that is off ${attentionOff === 1 ? "needs" : "need"} attention, and can be retried once that kind is on again.`,
    });
  }
  if (counts.named > 0) {
    lines.push({ tone: "info", text: "The address and company are fixed while documents are recorded in these books." });
  }
  return lines;
}

const LINE_SHAPES: Readonly<Record<string, string>> = {
  quantity: "Each tier's kWh at its rate",
  amount: "Each tier's amount as MGM calculated it",
};

export function buildSetupModel({
  organizationId,
  setup,
  counts,
  microgridCount,
  fmt,
}: {
  organizationId: string;
  setup: ErpnextSetup;
  counts: PostingCounts;
  /** How many microgrids the organization has, for the cost centres' summary. */
  microgridCount: number;
  fmt: Fmt;
}): LoadedModel<"record"> {
  const params = { id: organizationId };
  const c = setup.connection;
  const m = setup.mapping;
  const when = (iso: string | null | undefined) => (iso ? fmt.datetime(iso, "UTC") : fmt.empty());
  const s = setup.sync;
  const lastCode = s?.last_code as SyncStateCode | null | undefined;

  const notices = setupNotices(setup, counts);
  const tone = notices.reduce<Tone>((worst, line) => (TONE_RANK[line.tone] > TONE_RANK[worst] ? line.tone : worst), "neutral");

  const costCenters = m ? Object.keys(m.costCenters).length : 0;
  const tierItems = m ? Object.keys(m.tierItems).length : 0;

  return {
    title: SETUP_TITLE,
    subtitle:
      "MGM records this organization's customers, and the invoices it issues as drafts, in its books in ERPNext. Nothing can be edited or deleted in ERPNext from here.",
    actions: [
      {
        action: SAVE_CONNECTION_ACTION.id,
        params,
        label: c ? "Change connection" : "Connect to ERPNext",
        ...(c ? { prefill: { base_url: c.base_url, company: c.company, api_key: c.api_key } } : {}),
      },
      ...(c
        ? [
            { action: TEST_CONNECTION_ACTION.id, params, label: "Test connection" },
            {
              action: SAVE_SELECTION_ACTION.id,
              params,
              label: "Choose what to record",
              prefill: {
                customers_mode: c.customers_mode,
                invoices_mode: c.invoices_mode,
                ...(c.cutover_date ? { cutover_date: c.cutover_date } : {}),
              },
            },
          ]
        : []),
    ],
    ...(notices.length ? { notice: { tone, text: notices.map((line) => line.text).join("\n") } } : {}),
    body: {
      sections: [
        {
          title: "Connection",
          fields: [
            { key: "books_address", label: "Address of the books", value: c ? fmt.text(c.base_url) : fmt.empty() },
            { key: "company", label: "Company", value: c ? fmt.text(c.company) : fmt.empty() },
            {
              key: "connection",
              label: "Connection",
              value: fmt.status("erpnextConnection", !c ? "not_saved" : c.verified ? "verified" : "unverified"),
            },
            { key: "tested", label: "Last passed its test (UTC)", value: c?.verified ? when(c.verified_at) : fmt.empty() },
          ],
        },
        {
          title: "What MGM records",
          fields: [
            { key: "customers", label: "Customers", value: fmt.status("erpnextMode", c?.customers_mode ?? "off") },
            { key: "invoices", label: "Invoices", value: fmt.status("erpnextMode", c?.invoices_mode ?? "off") },
            {
              key: "cutover",
              label: "Cut-over date",
              value: c?.cutover_date ? fmt.date(c.cutover_date) : fmt.text("Not set"),
            },
          ],
        },
        {
          title: "Account mapping",
          fields: [
            { key: "mapping", label: "Mapping", value: fmt.status("erpnextMapping", m ? "saved" : "not_saved") },
            { key: "mapping_changed", label: "Last changed (UTC)", value: when(m?.changedAt) },
            { key: "lines", label: "Tier lines", value: m ? fmt.text(LINE_SHAPES[m.lineShape] ?? m.lineShape) : fmt.empty() },
            {
              key: "contact",
              label: "Contact details",
              value: m ? fmt.text(m.customerContact ? "Sent with each customer" : "Not sent") : fmt.empty(),
            },
            {
              key: "cost_centers",
              label: "Cost centres",
              value: m ? fmt.text(`${costCenters} of ${plural(microgridCount, "microgrid", "microgrids")}`) : fmt.empty(),
            },
            {
              key: "tier_items",
              label: "Tiers with their own item",
              value: m ? fmt.number(tierItems) : fmt.empty(),
            },
          ],
        },
        {
          title: "Last run",
          fields: [
            { key: "last_run", label: "Began (UTC)", value: when(s?.last_attempt_at) },
            { key: "last_complete", label: "Last ran to the end (UTC)", value: when(s?.last_ok_at) },
            {
              key: "last_stop",
              label: "Stopped because",
              value: lastCode ? fmt.text(SYNC_STOP_MESSAGES[lastCode] ?? lastCode) : fmt.empty(),
            },
            { key: "attention", label: "Need attention", value: fmt.number(counts.attention) },
            { key: "waiting", label: "Waiting", value: fmt.number(counts.waiting) },
            { key: "recorded", label: "Recorded", value: fmt.number(counts.recorded) },
          ],
        },
      ],
    },
  };
}
