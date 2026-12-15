import "server-only";

/**
 * erpnext.save-selection's step (RFC #494 § 3.1; ADR-012 decision 10, D2,
 * D23): what the person is about to change in what MGM records in the
 * books, shown before they confirm. The action declares
 * `prepareWithValues`, so the host prepares it again with the form's
 * values; the first prepare, before the form, has none and shows the
 * selection as it stands.
 *
 * It reads the setup through composeErpnextReader, with the person's own
 * client, and writes nothing. Its warnings, each only when it applies:
 * turning invoices on (drafts appear within 15 minutes, and a person
 * submits each in ERPNext); moving the cut-over earlier (the bills between
 * the two dates are recorded too); moving it later or clearing it (bills
 * before it are no longer recorded: waiting ones stop, recorded ones stay);
 * turning a kind off (its waiting postings wait until it is on again);
 * customers on with no date (nothing is recorded, D2); customers alone
 * (only the tenants of bills since the cut-over). The route checks
 * everything again and is the one that decides.
 *
 * Dates are shown only as facts, through the format primitives (a warning
 * is plain text): a moved cut-over is two facts, the date now and the new
 * one, and the warnings refer to them.
 */
import type { Ceremony } from "@/lib/gui/contract";
import type { ActionRequest, Loaded } from "@/lib/gui/surface";
import { composeErpnextReader } from "../compose";
import { SaveSelectionBody } from "../schemas";
import { erpnextLoadRefusal } from "./refusals";

type Refusal = Extract<Loaded<never>, { ok: false }>;
const NOT_CONNECTED: Refusal = { ok: false, status: 409, message: "Save the ERPNext connection first." };

type Selection = { customers: "off" | "on"; invoices: "off" | "draft"; cutover: string | null };

/** The warnings for a change from `before` to `after`, in the order a person reads them. */
export function selectionWarnings(before: Selection, after: Selection): string[] {
  const warnings: string[] = [];
  if (after.invoices === "draft" && before.invoices === "off") {
    warnings.push(
      "Within 15 minutes, MGM drafts a sales invoice in ERPNext for each bill issued on or after the cut-over date. A person submits each one there."
    );
  }
  const on = after.customers === "on" || after.invoices !== "off";
  if (on && before.cutover !== null && after.cutover !== null && after.cutover < before.cutover) {
    warnings.push("Bills issued from the new cut-over date up to the current one are recorded too.");
  }
  if (before.cutover !== null && (after.cutover === null || after.cutover > before.cutover)) {
    warnings.push(
      after.cutover === null
        ? "With no cut-over date, no bill is recorded: those waiting stop, and those already in ERPNext stay."
        : "Bills issued before the new cut-over date are no longer recorded: those waiting stop, and those already in ERPNext stay."
    );
  }
  if (before.customers === "on" && after.customers === "off") {
    warnings.push("Customers waiting to be recorded wait until customers are on again. Nothing in ERPNext changes.");
  }
  if (before.invoices !== "off" && after.invoices === "off") {
    warnings.push("Invoices waiting to be recorded wait until invoices are on again. Nothing in ERPNext changes.");
  }
  if (after.customers === "on" && after.cutover === null) {
    warnings.push("Nothing is recorded until a cut-over date is set.");
  } else if (after.customers === "on" && after.invoices === "off") {
    warnings.push("With invoices off, MGM records as customers only the tenants of bills issued on or after the cut-over date.");
  }
  return warnings;
}

const MODE_LABELS = { off: "Off", on: "On", draft: "Drafts" } as const;

export async function prepareSaveSelection(
  req: ActionRequest,
  input: { params: Record<string, string>; body: unknown }
): Promise<Loaded<Ceremony>> {
  const organizationId = input.params.id;
  const composed = await composeErpnextReader({ supabase: req.supabase, organizationId });
  if (!composed.ok) return erpnextLoadRefusal(composed);
  try {
    const setup = await composed.data.erpnext.readSetup();
    if (!setup.ok) return erpnextLoadRefusal(setup);
    const c = setup.data.connection;
    if (!c) return NOT_CONNECTED;
    const before: Selection = {
      customers: c.customers_mode === "on" ? "on" : "off",
      invoices: c.invoices_mode === "draft" ? "draft" : "off",
      cutover: c.cutover_date,
    };
    const parsed = input.body === undefined || input.body === null ? null : SaveSelectionBody.safeParse(input.body);
    const after: Selection =
      parsed?.success === true
        ? { customers: parsed.data.customers_mode, invoices: parsed.data.invoices_mode, cutover: parsed.data.cutover_date ?? null }
        : before;
    const dateOf = (date: string | null) => (date ? req.fmt.date(date) : req.fmt.text("Not set"));
    return {
      ok: true,
      model: {
        type: "ceremony",
        statement: `MGM records what you choose in the books at ${c.base_url}, for ${c.company}.`,
        facts: [
          { label: "Customers", value: req.fmt.text(MODE_LABELS[after.customers]) },
          { label: "Invoices", value: req.fmt.text(MODE_LABELS[after.invoices]) },
          ...(after.cutover === before.cutover
            ? [{ label: "Cut-over date", value: dateOf(after.cutover) }]
            : [
                { label: "Cut-over date now", value: dateOf(before.cutover) },
                { label: "New cut-over date", value: dateOf(after.cutover) },
              ]),
        ],
        warnings: selectionWarnings(before, after),
        acknowledgements: [],
      },
    };
  } finally {
    await composed.data.dispose();
  }
}
