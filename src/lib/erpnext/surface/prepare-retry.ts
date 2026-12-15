import "server-only";

/**
 * erpnext.retry-posting's step (RFC #494 § 6.3; ADR-012 D19): which posting
 * goes back to the job, why it stopped, and what the retry will do, shown
 * before the person confirms. It reads the posting, the setup and the
 * record's label through composeErpnextReader and its contracts
 * (./labels.ts), with the person's own client, and writes nothing; fn_erpnext_retry_posting checks
 * everything again and is the one that decides.
 *
 * Its warnings, each only when it applies:
 *   - remote_missing, a customer: MGM looks in the books for a customer
 *     carrying its id first, and creates one only when none does; a
 *     customer merged into another in ERPNext loses MGM's id, so a second
 *     customer is created for the same tenant;
 *   - remote_missing, an invoice: a deleted draft is drafted again;
 *   - a create of unknown result: MGM looks in these books for it first;
 *   - remote_cancelled: a document still cancelled in ERPNext is only
 *     blocked again; one deleted there since is found gone, and a further
 *     retry records it again;
 *   - invoice_not_ready: an issued bill does not change, so unless it was
 *     corrected it is blocked again;
 *   - what the job will wait for first: the connection's test, the
 *     mapping, the invoice's customer, the cut-over date.
 */
import type { Ceremony } from "@/lib/gui/contract";
import type { ActionRequest, Loaded } from "@/lib/gui/surface";
import { composeErpnextReader } from "../compose";
import { RETRY_WAITS_FOR_MESSAGES } from "../responses";
import { postingReason, sentToOtherBooks } from "./posting-copy";
import { readBillLabels, readTenantLabels } from "./labels";
import { ERPNEXT_PAGE_REFUSALS, erpnextLoadRefusal } from "./refusals";

type Refusal = Extract<Loaded<never>, { ok: false }>;
const NOT_FOUND: Refusal = { ok: false, status: 404, message: "This posting could not be found in this organization." };
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function prepareRetryPosting(
  req: ActionRequest,
  input: { params: Record<string, string> }
): Promise<Loaded<Ceremony>> {
  const organizationId = input.params.id;
  const postingId = input.params.postingId;
  if (!postingId || !UUID_RE.test(postingId)) return NOT_FOUND;
  const composed = await composeErpnextReader({ supabase: req.supabase, organizationId });
  if (!composed.ok) return erpnextLoadRefusal(composed);
  try {
    const [read, setup] = await Promise.all([composed.data.erpnext.getPosting(postingId), composed.data.erpnext.readSetup()]);
    if (!read.ok) return erpnextLoadRefusal(read);
    if (!setup.ok) return erpnextLoadRefusal(setup);
    const p = read.data;
    if (!p) return NOT_FOUND;
    const invoice = p.kind === "sales_invoice";

    let label: string;
    let issueDate: string | null = null;
    let customer: { status: typeof p.status; named: boolean } | null = null;
    try {
      if (invoice) {
        const bill = (await readBillLabels(composed.data.contracts, [p.source_id])).get(p.source_id);
        label = bill ? (bill.invoiceNumber ? `Invoice ${bill.invoiceNumber}` : "Invoice (not numbered yet)") : "Invoice no longer in MGM";
        issueDate = bill?.issueDate ?? null;
        if (p.customer_posting_id) {
          const linked = await composed.data.erpnext.getPosting(p.customer_posting_id);
          if (linked.ok && linked.data) customer = { status: linked.data.status, named: linked.data.remote_name !== null };
        }
      } else {
        const tenant = (await readTenantLabels(composed.data.contracts, [p.source_id])).get(p.source_id);
        label = tenant ? `Customer · ${tenant.name}` : "Customer no longer in MGM";
      }
    } catch {
      return ERPNEXT_PAGE_REFUSALS.unavailable;
    }

    const c = setup.data.connection;
    const warnings: string[] = [];
    if (p.last_error_code === "remote_missing") {
      warnings.push(
        invoice
          ? "The books no longer hold its draft. MGM looks for one carrying its id first, and otherwise drafts it again."
          : "The books no longer hold its customer. MGM looks for a customer carrying its id first, and otherwise creates one. A customer merged into another in ERPNext no longer carries MGM's id, so a second customer is created for the same tenant."
      );
    } else if (p.remote_name === null && p.connection_version !== null && !sentToOtherBooks(p, c)) {
      warnings.push("An earlier attempt may have reached the books. MGM looks in these books for it first, and creates it only if it is not there.");
    }
    if (p.last_error_code === "remote_cancelled") {
      warnings.push(
        "A document still cancelled in ERPNext is only blocked again. If it was deleted there, the next run finds it gone, and retrying it then records it again."
      );
    }
    if (p.last_error_code === "invoice_not_ready") {
      warnings.push("An issued bill does not change, so unless it was corrected the posting is blocked again.");
    }
    if (c && !c.verified) warnings.push(RETRY_WAITS_FOR_MESSAGES.connection_test);
    else if (!setup.data.mapping) warnings.push(RETRY_WAITS_FOR_MESSAGES.mapping);
    else if (invoice && !(customer?.status === "posted" && customer.named)) warnings.push(RETRY_WAITS_FOR_MESSAGES.customer);
    else if (invoice && (issueDate === null || c?.cutover_date == null || issueDate < c.cutover_date)) {
      warnings.push(RETRY_WAITS_FOR_MESSAGES.cutover);
    }

    return {
      ok: true,
      model: {
        type: "ceremony",
        statement: "MGM's next run, within 15 minutes, tries this posting again from the start, with its attempts counted afresh.",
        facts: [
          { label: "Record", value: req.fmt.text(label) },
          { label: "Status", value: req.fmt.status("erpnextPosting", p.status) },
          { label: "Why", value: req.fmt.text(postingReason(p, { connection: c, customer, issueDate }, req.now)) },
        ],
        warnings,
        acknowledgements: [],
      },
    };
  } finally {
    await composed.data.dispose();
  }
}
