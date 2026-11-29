import "server-only";

/**
 * Examples of the `billing.invoice-settings` view, so every GUI can be
 * tested against it: settings filled in, the column defaults (nothing set),
 * settings with the tax section hidden, settings that cannot be read, and
 * billing turned off, with the gate's notice. Built at import the way the
 * loader builds them.
 */
import type { ActionRef, ModelOf } from "@/lib/gui/contract";
import { createFmt } from "@/lib/gui/fmt";
import type { ActionLink, LoadedModel } from "@/lib/gui/surface";
import { buildInvoiceSettingsModel, INVOICE_SETTINGS_VIEW, SAVE_INVOICE_SETTINGS_ACTION } from "./invoice-settings-model";

const ORG = "00000000-0000-4000-8000-0000000000c0";
const COMMUNITY = { id: "00000000-0000-4000-8000-0000000000c1", name: "Example community" };
const fmt = createFmt({ locale: "en-GB" });

/**
 * A copy of the gate's copy for a disabled billing plugin
 * (src/lib/runtime/gate.ts), which the host shows as the notice. If the
 * gate's copy changes, so may this.
 */
const BILLING_DISABLED =
  "Billing is disabled for this organization. Enable it in Settings → Plugins; tariffs, periods, bills, and payment history are preserved.";

const FILLED = {
  seller: { legal_name: "Example Energy Ltd", tax_ids: [{ label: "TIN", value: "1000000000" }] },
  branding: { primary_color: "#163a5f", accent_color: "#2f7d32", document_title: "Invoice" },
  payment: { due_days_after_issue: 14 },
  tax: { show_section: true, category_label: "VAT", rate_pct: 18 },
  notices: { vat_text: null, payment_instructions_text: "Pay by mobile money.", signature_disclaimer: null },
};

const CASES: readonly { prefix: string | null; config: unknown; gated?: true }[] = [
  { prefix: "EXA", config: FILLED },
  { prefix: null, config: {} },
  { prefix: "EXA", config: { ...FILLED, tax: { show_section: false, rate_pct: 0 } } },
  { prefix: "EXA", config: { seller: { trade_name: "No legal name" } } },
  { prefix: "EXA", config: FILLED, gated: true },
];

/** The models as the loader returns them, before the host fills its fields. */
export const INVOICE_SETTINGS_LOADED_EXAMPLES: readonly LoadedModel<"record">[] = CASES.map(({ prefix, config }) =>
  buildInvoiceSettingsModel({ communityId: COMMUNITY.id, prefix, config, fmt }),
);

/** The action as the host resolves it for a manager: enabled, or disabled with the gate's copy while billing is off. */
const resolve =
  (gated: boolean) =>
  (link: ActionLink): ActionRef => ({
    ...link,
    label: link.label ?? SAVE_INVOICE_SETTINGS_ACTION.title,
    ...(gated ? { enabled: false, reason: BILLING_DISABLED } : { enabled: true }),
  });

function asReceived(loaded: LoadedModel<"record">, gated: boolean): ModelOf<"record"> {
  return {
    ...loaded,
    type: "view",
    view: INVOICE_SETTINGS_VIEW,
    kind: "record",
    org: ORG,
    entity: { kind: "community", id: COMMUNITY.id, label: COMMUNITY.name },
    // As the host builds it from the path's community (src/lib/gui/host/server/entities.ts).
    trail: [{ label: COMMUNITY.name, href: `/communities/${COMMUNITY.id}` }],
    actions: loaded.actions.map(resolve(gated)),
    links: loaded.links ?? [],
    attached: [],
    ...(gated ? { notice: { tone: "warning" as const, text: BILLING_DISABLED } } : {}),
  };
}

export const INVOICE_SETTINGS_EXAMPLES: readonly ModelOf<"record">[] = INVOICE_SETTINGS_LOADED_EXAMPLES.map((loaded, n) =>
  asReceived(loaded, CASES[n].gated === true),
);
