/**
 * The test notice (NTF 3, #470; RFC #454 § 4.8): what a person is sent when
 * they ask for one on their subscriptions page, and the words of its result.
 *
 * Fixed copy: the organization's name, the person's own address and the
 * page's link, never a sign-in link, code or token (the notices rule in
 * src/lib/email/notices.ts). It ends with Notifying's footer as RFC § 4.6
 * describes it: why the person got it, and a link to their subscriptions
 * page.
 *
 * Pure: no clock, no database, no server-only import.
 */
import type { NoticeMessage } from "./channels";

/**
 * The most test sends a person may make in one day (the UTC date). The
 * database counts them and states the same number in fn_notifying_test_send
 * (20261209120000 header item 2), which is the limit; this one is for copy.
 * notifying_test_send.test.ts fails while the two differ.
 */
export const NOTIFYING_TEST_SENDS_PER_DAY = 5;

/** The page a person's subscriptions are on, for one organization. */
export const subscriptionsPath = (organizationId: string): `/${string}` => `/organizations/${organizationId}/notifications`;

const orgName = (name: string | null) => name?.trim() || "your organization";

export function renderTestNotice(input: {
  to: string;
  organizationName: string | null;
  /** The subscriptions page's absolute address, or null when the application's origin is not configured. */
  subscriptionsUrl: string | null;
}): NoticeMessage {
  const org = orgName(input.organizationName);
  return {
    to: input.to,
    subject: `Test notice from MGM for ${org}`,
    text: [
      `This is a test notice from MGM (Microgrid Manager) for ${org}.`,
      "It shows that MGM can reach you here. The notices you subscribe to arrive the same way.",
      "",
      "Nothing needs doing.",
      "",
      "--",
      `You got this because you asked for a test notice on your Notifications page for ${org}.`,
      ...(input.subscriptionsUrl ? [`Your subscriptions: ${input.subscriptionsUrl}`] : []),
    ].join("\n"),
  };
}

/** How each channel's send ended, as the route answers it. */
export type TestSendResult = { channel: string; sent: true } | { channel: string; sent: false; code: string };

const CHANNEL_NAMES: Readonly<Record<string, string>> = { email: "email" };
const channelName = (channel: string) => CHANNEL_NAMES[channel] ?? channel;

/**
 * Why a send failed, in words, by the channel's code (a delivery code,
 * src/lib/notifying/email-channel.ts): fixed copy, never a mail server's
 * text.
 */
const FAILURE_WORDS: Readonly<Record<string, string>> = {
  email_not_configured: "this installation has no mail server set up",
  email_auth_failed: "the mail server refused MGM's sign-in",
  email_unreachable: "the mail server could not be reached",
  email_tls_failed: "a secure connection to the mail server failed",
  email_rejected: "the mail server rejected the message",
  email_refused_address: "the mail server refused your address",
  channel_unavailable: "this channel is not available on this installation",
};

/**
 * The result's sentence: where it went or why it did not, and how many test
 * sends are left today.
 */
export function testSendMessage(input: {
  recipients: readonly { channel: string; address: string }[];
  results: readonly TestSendResult[];
  sendsToday: number;
  sendsPerDay: number;
}): string {
  const parts = input.results.map((result) => {
    const name = channelName(result.channel);
    const address = input.recipients.find((r) => r.channel === result.channel)?.address;
    if (result.sent) return `A test notice was sent by ${name}${address ? ` to ${address}` : ""}.`;
    const why = FAILURE_WORDS[result.code] ?? "the send failed";
    return `The test notice could not be sent by ${name}: ${why} (${result.code}).`;
  });
  if (parts.length === 0) parts.push("MGM has no channel to reach you on.");
  const left = Math.max(0, input.sendsPerDay - input.sendsToday);
  parts.push(left === 1 ? "You can send 1 more today." : `You can send ${left} more today.`);
  return parts.join(" ");
}
