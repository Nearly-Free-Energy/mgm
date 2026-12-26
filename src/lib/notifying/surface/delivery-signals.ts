import "server-only";

/**
 * The `notifying.delivery` watcher's load (NTF 3, #470; RFC #454 § 6). The
 * host runs it only for staff of the organization and only while Notifying
 * is on for it. It reads stored rows only: the organization's delivery
 * health through `composeNotifyingReader` (fn_notifying_health, with the
 * person's own client, counts and times), and the registered topics with
 * whether each producer is on. A read that fails throws, so the host lists
 * the watcher as unchecked rather than as nothing to do.
 */
import type { SignalOut, SurfaceRequest } from "@/lib/gui/surface";
import { composeNotifyingReader } from "../compose";
import { registeredTopics } from "../registered";
import { buildDeliverySignals } from "./delivery-signals-model";
import { withProducerState } from "./producers";

export async function loadDeliverySignals(req: SurfaceRequest): Promise<SignalOut[]> {
  const composed = await composeNotifyingReader({ supabase: req.supabase, organizationId: req.organizationId });
  if (!composed.ok) throw new Error(`notifying.delivery: ${composed.code}`);
  try {
    const health = await composed.data.notifying.health();
    if (!health.ok) throw new Error(`notifying.delivery: ${health.code}`);
    const topics = await withProducerState(req.supabase, req.organizationId, await registeredTopics());
    return buildDeliverySignals({ organizationId: req.organizationId, topics, health: health.data, now: req.now, fmt: req.fmt });
  } finally {
    await composed.data.dispose();
  }
}
