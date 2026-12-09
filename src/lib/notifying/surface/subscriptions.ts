import "server-only";

/**
 * The loader of the `notifying.subscriptions` view: the caller's own
 * subscriptions in one organization, by topic, with the test send (NTF 3,
 * #470; RFC #454 § 4.5, § 7.2).
 *
 * Read through `composeNotifyingReader`, which settles the session and the
 * caller's access and asks no plugin gate, so a person still sees their
 * subscriptions while Notifying is off; the host then shows the gate's
 * notice and the actions disabled, as their routes refuse them (409). The
 * topics and channels come from the root registries (../registered.ts), and
 * whether each topic's producer is on from the plugin state, read with the
 * person's own client (./producers.ts).
 */
import type { Loaded, LoadedModel, SurfaceRequest } from "@/lib/gui/surface";
import { composeNotifyingReader } from "../compose";
import { registeredChannels, registeredTopics } from "../registered";
import { withProducerState } from "./producers";
import { SUBSCRIPTIONS_REFUSALS, subscriptionsRefusal } from "./refusals";
import { buildSubscriptionsModel } from "./subscriptions-model";

export async function loadSubscriptions(req: SurfaceRequest): Promise<Loaded<LoadedModel<"collection">>> {
  const composed = await composeNotifyingReader({ supabase: req.supabase, organizationId: req.organizationId });
  if (!composed.ok) return subscriptionsRefusal(composed);
  try {
    const own = await composed.data.notifying.listOwnSubscriptions();
    if (!own.ok) return subscriptionsRefusal(own);
    let topics;
    try {
      topics = await withProducerState(req.supabase, req.organizationId, await registeredTopics());
    } catch {
      return SUBSCRIPTIONS_REFUSALS.unavailable;
    }
    return {
      ok: true,
      model: buildSubscriptionsModel({
        organizationId: req.organizationId,
        topics,
        channels: await registeredChannels(),
        subscriptions: own.data,
        fmt: req.fmt,
      }),
    };
  } finally {
    await composed.data.dispose();
  }
}
