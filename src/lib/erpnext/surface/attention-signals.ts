import "server-only";

/**
 * The `erpnext.attention` watcher's load (RFC #494 § 6.3). The host runs it
 * only for staff of the organization and only while ERPNext is on for it.
 * It reads stored rows only, through `composeErpnextReader`: the setup (the
 * selection, whether the connection passed its test, the last run) and the
 * postings' counts, with the waiting ones of the kinds that are on counted
 * from a day ago. A read that fails throws, so the host lists the watcher
 * as unchecked rather than as nothing to do.
 */
import type { SignalOut, SurfaceRequest } from "@/lib/gui/surface";
import { composeErpnextReader } from "../compose";
import { postingKindOn } from "../repository";
import type { PostingKind } from "../source-id";
import { WAITING_WARN_AFTER_MS, buildAttentionSignals } from "./attention-signals-model";

export async function loadAttentionSignals(req: SurfaceRequest): Promise<SignalOut[]> {
  const composed = await composeErpnextReader({ supabase: req.supabase, organizationId: req.organizationId });
  if (!composed.ok) throw new Error(`erpnext.attention: ${composed.code}`);
  try {
    const setup = await composed.data.erpnext.readSetup();
    if (!setup.ok) throw new Error(`erpnext.attention: ${setup.code}`);
    const c = setup.data.connection;
    const kinds = (["customer", "sales_invoice"] as const satisfies readonly PostingKind[]).filter((kind) => postingKindOn(kind, c));
    const counts = await composed.data.erpnext.countPostings({
      waitingBefore: new Date(req.now.getTime() - WAITING_WARN_AFTER_MS).toISOString(),
      waitingKinds: kinds,
    });
    if (!counts.ok) throw new Error(`erpnext.attention: ${counts.code}`);
    return buildAttentionSignals({ organizationId: req.organizationId, setup: setup.data, counts: counts.data, now: req.now });
  } finally {
    await composed.data.dispose();
  }
}
