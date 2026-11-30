/**
 * invoice-settings-model.ts — a community's stored invoice settings, as a
 * `record` view model (`billing.invoice-settings`, #310), with the action
 * that saves them (`billing.save-invoice-settings`) prefilled with what is
 * stored.
 *
 * Saving replaces both invoice columns with what is sent (PATCH
 * /api/communities/[id]/invoice-config), so the form must start from the
 * stored settings, or saving it would clear them. This view is what gives a
 * catalog client that starting point: the action is `targeted: false` and
 * offered only here and on the Invoice branding page's own form. If the
 * host's prepare comes to supply starting values, or the route stops
 * replacing both columns, revisit.
 *
 * Settings that cannot be read as InvoiceConfigSchema reads them leave the
 * action out, so nobody is offered a form that would overwrite them with
 * nothing; the Invoice branding page is where they are put right. Keys a
 * section does not know are dropped from the prefill, as InvoiceConfigSchema
 * drops them, so the prefill passes the action's stricter input.
 *
 * Pure: no server-only import, no clock, no I/O. Every string a renderer
 * shows is built here.
 */
import type { Json, LinkRef } from "@/lib/gui/contract";
import type { ActionLink, Fmt, LoadedModel } from "@/lib/gui/surface";
import { InvoiceConfigSchema, type InvoiceConfig } from "@/lib/invoices/config-schema";

export const INVOICE_SETTINGS_VIEW = "billing.invoice-settings";
export const SAVE_INVOICE_SETTINGS_ACTION = { id: "billing.save-invoice-settings", title: "Save invoice settings" } as const;
/** The LinkRef to the community's Invoice branding page, billing's own page. */
export const INVOICE_BRANDING_LINK = "billing.invoice-branding";

/** Every field key the view emits. */
export const INVOICE_SETTINGS_KEYS = ["prefix", "seller", "title", "due", "tax", "status"] as const;

export const INVOICE_SETTINGS_COPY = {
  title: "Invoice settings",
  prefixLabel: "Invoice prefix",
  sellerLabel: "Seller",
  titleLabel: "Document title",
  dueLabel: "Payment due",
  taxLabel: "Tax section",
  statusLabel: "Settings",
  linkLabel: "Invoice branding page",
  none: "Not set",
  sellerFallback: "Not set: invoices show the organization's name",
  defaultTitle: "Invoice",
  defaultDue: "Not set: the invoice's default applies",
  taxHidden: "Hidden",
  taxDefault: "Not set: the invoice's default applies",
  saved: "Saved. Edit them here, or on the Invoice branding page for the logo and the full form.",
  unreadable:
    "The stored settings cannot be read, so they cannot be edited here. Open the Invoice branding page to put them right.",
} as const;

/** The community's Invoice branding page (/communities/[id]/invoice). */
export const invoiceBrandingHref = (communityId: string): `/${string}` => `/communities/${communityId}/invoice`;

/** The view's own page. */
export const invoiceSettingsHref = (communityId: string): `/${string}` => `/communities/${communityId}/invoice/settings`;

export type InvoiceSettingsInput = {
  communityId: string;
  /** communities.invoice_prefix and communities.invoice_config, as stored. */
  prefix: string | null;
  config: unknown;
  fmt: Fmt;
};

/** The stored settings as InvoiceConfigSchema reads them, or null when they cannot be read. */
export function readStoredConfig(config: unknown): InvoiceConfig | null {
  const parsed = InvoiceConfigSchema.safeParse(config ?? {});
  return parsed.success ? parsed.data : null;
}

function taxText(config: InvoiceConfig): string {
  const c = INVOICE_SETTINGS_COPY;
  const tax = config.tax;
  if (!tax) return c.taxDefault;
  if (tax.show_section === false) return c.taxHidden;
  const label = tax.category_label?.trim();
  const rate = tax.rate_pct === undefined ? "" : `${tax.rate_pct}%`;
  return [label, rate].filter(Boolean).join(", ") || c.taxDefault;
}

export function buildInvoiceSettingsModel(i: InvoiceSettingsInput): LoadedModel<"record"> {
  const c = INVOICE_SETTINGS_COPY;
  const links: LinkRef[] = [{ id: INVOICE_BRANDING_LINK, label: c.linkLabel, href: invoiceBrandingHref(i.communityId) }];
  const config = readStoredConfig(i.config);
  const prefix = { key: "prefix", label: c.prefixLabel, value: i.fmt.text(i.prefix ?? c.none) };
  if (!config) {
    return {
      title: c.title,
      actions: [],
      body: { sections: [{ fields: [prefix, { key: "status", label: c.statusLabel, value: i.fmt.text(c.unreadable) }] }] },
      links,
    };
  }
  const due = config.payment?.due_days_after_issue;
  const action: ActionLink = {
    action: SAVE_INVOICE_SETTINGS_ACTION.id,
    params: { id: i.communityId },
    prefill: { invoice_prefix: i.prefix, invoice_config: config as Json },
  };
  return {
    title: c.title,
    actions: [action],
    body: {
      sections: [
        {
          fields: [
            prefix,
            { key: "seller", label: c.sellerLabel, value: i.fmt.text(config.seller?.legal_name ?? c.sellerFallback) },
            { key: "title", label: c.titleLabel, value: i.fmt.text(config.branding?.document_title ?? c.defaultTitle) },
            {
              key: "due",
              label: c.dueLabel,
              value: i.fmt.text(due === undefined ? c.defaultDue : `${due} ${due === 1 ? "day" : "days"} after issue`),
            },
            { key: "tax", label: c.taxLabel, value: i.fmt.text(taxText(config)) },
            { key: "status", label: c.statusLabel, value: i.fmt.text(c.saved) },
          ],
        },
      ],
    },
    links,
  };
}
