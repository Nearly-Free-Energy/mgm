/**
 * The test send itself (NTF 3, #470; RFC #454 § 4.8): one test notice to the
 * caller through each channel their claim names, straight through the
 * channel from the root `noticeChannels` registry and not through the
 * outbox, so it writes no notice and no delivery and does not wait for the
 * notifying-deliver job.
 *
 * Called by POST /api/organizations/[id]/notifying/test-send only after
 * composeNotifying has settled the session and asked the gate, and after
 * fn_notifying_test_send has counted the send and answered the caller's own
 * address: so every address here is the caller's, and every send has been
 * counted against their daily limit. It is handed the service-role client
 * the channel needs (a channel may read and decrypt the organization's own
 * sender with it, as `sendNotice` does, ./email-channel.ts); it builds none
 * itself.
 */
import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import type { NoticeChannelRegistry } from "./channels";
import type { TestSendClaim } from "./capability";
import { renderTestNotice, type TestSendResult } from "./test-notice";

export async function sendTestNotices(input: {
  claim: TestSendClaim;
  channels: NoticeChannelRegistry;
  service: SupabaseClient;
  orgId: string;
  organizationName: string | null;
  subscriptionsUrl: string | null;
}): Promise<TestSendResult[]> {
  const results: TestSendResult[] = [];
  for (const recipient of input.claim.recipients) {
    const channel = input.channels.get(recipient.channel);
    if (!channel) {
      results.push({ channel: recipient.channel, sent: false, code: "channel_unavailable" });
      continue;
    }
    const message = renderTestNotice({
      to: recipient.address,
      organizationName: input.organizationName,
      subscriptionsUrl: input.subscriptionsUrl,
    });
    try {
      const sent = await channel.send({ service: input.service, orgId: input.orgId, message });
      results.push(sent.ok ? { channel: recipient.channel, sent: true } : { channel: recipient.channel, sent: false, code: sent.code });
    } catch {
      // A channel answers its failures as codes; one that throws records no text from it.
      results.push({ channel: recipient.channel, sent: false, code: "channel_error" });
    }
  }
  return results;
}
