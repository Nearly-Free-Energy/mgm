/**
 * One organization's part of a notifying-deliver run (NTF 2, #469; RFC #454
 * § 5.2): claim a batch of its due deliveries, render each from its topic at
 * send time, send it through its channel, and settle it, until its cap, the
 * run's cap or the run's time bound is reached or nothing more is due.
 *
 *   - a notice that does not render (./render-notice.ts) is settled
 *     `failed` with its code: sending it again cannot change it;
 *   - a channel this deployment does not register, a channel's failure and a
 *     channel that throws are settled `retry` with the channel's code
 *     (`channel_unavailable`, the channel's own, `channel_error`), which the
 *     database turns into `failed` once the 8th attempt has failed;
 *   - a send the channel took is settled `sent`.
 *
 * A refusal of a worker function (a lease that ran out, a database error)
 * stops the organization's work and is thrown to the route, which records
 * the run as failed. A delivery claimed but not settled when the run stops
 * stays leased until the run's lease ends, and is claimed again after it.
 *
 * It runs in a worker scope for that organization (./compose.ts provides
 * `notifyingDelivery` there), with the route's service client, which a
 * channel may use to read and decrypt the organization's own sender, as
 * `sendNotice` does. Server code only by what it is handed; it imports
 * nothing server-only itself.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { DELIVERY_ERROR_CODE_RE, type NoticeChannelRegistry } from "./channels";
import type { ClaimedDelivery, NotifyingDeliveryContract } from "./delivery";
import { renderDelivery } from "./render-notice";
import type { NoticeTopicRegistry } from "./topics";

/** What one organization's part of a run did, for the run's counts. */
export type DeliveryTally = {
  /** Deliveries claimed and handed to a channel or settled after rendering. */
  claimed: number;
  sent: number;
  /** Settled `retry`: still pending, due again after a backoff. */
  retried: number;
  /** Failed for good: by the claim (attempts used up), on rendering, or at the 8th failed send. */
  failed: number;
  /** Dropped by the claim: subscription gone, recipient no longer staff, no address, Notifying turned on since. */
  dropped: number;
  /** Sends handed to a channel (sent or not). */
  attempted: number;
};

export const emptyTally = (): DeliveryTally => ({ claimed: 0, sent: 0, retried: 0, failed: 0, dropped: 0, attempted: 0 });

export function addTally(into: DeliveryTally, more: DeliveryTally): DeliveryTally {
  for (const key of Object.keys(into) as (keyof DeliveryTally)[]) into[key] += more[key];
  return into;
}

/** A channel's code as the delivery row holds it, or `channel_error` for one it cannot. */
const channelCode = (code: string) => (DELIVERY_ERROR_CODE_RE.test(code) ? code : "channel_error");

async function sendOne(
  input: {
    delivery: NotifyingDeliveryContract;
    topics: Pick<NoticeTopicRegistry, "get">;
    channels: Pick<NoticeChannelRegistry, "get">;
    service: SupabaseClient;
    origin: string | null;
  },
  claimed: ClaimedDelivery,
  tally: DeliveryTally
): Promise<void> {
  const { delivery } = input;
  const rendered = renderDelivery({
    delivery: claimed,
    topics: input.topics,
    origin: input.origin,
    organizationId: delivery.organizationId,
  });
  if (!rendered.ok) {
    await delivery.settle(claimed.deliveryId, "failed", rendered.code);
    tally.failed += 1;
    return;
  }

  const channel = input.channels.get(claimed.channel);
  let code: string | null = null;
  if (!channel) {
    code = "channel_unavailable";
  } else {
    tally.attempted += 1;
    try {
      const sent = await channel.send({ service: input.service, orgId: delivery.organizationId, message: rendered.message });
      if (!sent.ok) code = channelCode(sent.code);
    } catch {
      // A channel answers its failures as codes; text from one that throws is not recorded.
      code = "channel_error";
    }
  }

  if (code === null) {
    await delivery.settle(claimed.deliveryId, "sent");
    tally.sent += 1;
    return;
  }
  const status = await delivery.settle(claimed.deliveryId, "retry", code);
  if (status === "failed") tally.failed += 1;
  else tally.retried += 1;
}

export async function deliverOrganization(input: {
  delivery: NotifyingDeliveryContract;
  topics: Pick<NoticeTopicRegistry, "get">;
  channels: Pick<NoticeChannelRegistry, "get">;
  service: SupabaseClient;
  /** MGM's public origin, or null when MGM_APP_URL is not configured. */
  origin: string | null;
  /** The most deliveries one claim takes. */
  batch: number;
  /** The most deliveries this organization's part may claim in this run. */
  cap: number;
  /** Milliseconds since the epoch after which no more is claimed or sent. */
  deadline: number;
  now?: () => number;
  /** Counted into as the work goes, so a part that throws still leaves what it did; a new one by default. */
  tally?: DeliveryTally;
}): Promise<DeliveryTally> {
  const now = input.now ?? Date.now;
  const tally = input.tally ?? emptyTally();
  while (tally.claimed < input.cap && now() < input.deadline) {
    const answer = await input.delivery.claim(Math.min(input.batch, input.cap - tally.claimed));
    for (const settled of answer.settled) {
      if (settled.disposition === "failed") tally.failed += 1;
      else tally.dropped += 1;
    }
    if (answer.claimed.length === 0) {
      // Only settled rows: the claim may have more behind them.
      if (answer.settled.length > 0) continue;
      break;
    }
    for (const claimed of answer.claimed) {
      // Past the time bound, a claimed delivery is left to its lease.
      if (now() >= input.deadline) return tally;
      tally.claimed += 1;
      await sendOne(input, claimed, tally);
    }
  }
  return tally;
}
