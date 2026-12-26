/**
 * The test send's copy, its route's answers, and the send through each
 * channel (NTF 3, #470; RFC #454 § 4.8).
 */
import { describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { NoticeChannelRegistry } from "../channels";
import { testSendAnswer } from "../responses";
import { renderTestNotice, testSendMessage } from "../test-notice";
import { sendTestNotices } from "../test-send";

vi.mock("server-only", () => ({}));

const ORG = "0e700000-0000-4000-8000-000000000001";
const claim = { recipients: [{ channel: "email", address: "me@example.test" }], sendsToday: 2, sendsPerDay: 5 };

describe("renderTestNotice", () => {
  it("is fixed copy with Notifying's footer and the subscriptions page, and no sign-in link", () => {
    const message = renderTestNotice({
      to: "me@example.test",
      organizationName: "Example Energy",
      subscriptionsUrl: `https://mgm.example.test/organizations/${ORG}/notifications`,
    });
    expect(message.to).toBe("me@example.test");
    expect(message.subject).toBe("Test notice from MGM for Example Energy");
    expect(message.text).toContain("You got this because you asked for a test notice");
    expect(message.text).toContain(`Your subscriptions: https://mgm.example.test/organizations/${ORG}/notifications`);
    expect(message.text).not.toMatch(/login|sign-in|token|code=/i);
  });

  it("leaves the link out when the application's origin is not configured", () => {
    expect(renderTestNotice({ to: "me@example.test", organizationName: null, subscriptionsUrl: null }).text).not.toContain(
      "Your subscriptions:",
    );
  });
});

describe("sendTestNotices", () => {
  it("sends through each claimed channel straight, and records a channel that is missing, fails or throws", async () => {
    const send = vi.fn(async () => ({ ok: true as const }));
    const channels = new NoticeChannelRegistry();
    channels.register({ id: "email", send });
    const service = {} as SupabaseClient;
    const results = await sendTestNotices({
      claim: { ...claim, recipients: [...claim.recipients, { channel: "sms", address: "+256700000000" }] },
      channels,
      service,
      orgId: ORG,
      organizationName: "Example Energy",
      subscriptionsUrl: null,
    });
    expect(results).toEqual([
      { channel: "email", sent: true },
      { channel: "sms", sent: false, code: "channel_unavailable" },
    ]);
    expect(send).toHaveBeenCalledWith(expect.objectContaining({ service, orgId: ORG, message: expect.objectContaining({ to: "me@example.test" }) }));

    const failing = new NoticeChannelRegistry();
    failing.register({ id: "email", send: async () => ({ ok: false, code: "email_unreachable" }) });
    expect(
      await sendTestNotices({ claim, channels: failing, service, orgId: ORG, organizationName: null, subscriptionsUrl: null }),
    ).toEqual([{ channel: "email", sent: false, code: "email_unreachable" }]);

    const throwing = new NoticeChannelRegistry();
    throwing.register({ id: "email", send: async () => Promise.reject(new Error("smtp said no")) });
    expect(
      await sendTestNotices({ claim, channels: throwing, service, orgId: ORG, organizationName: null, subscriptionsUrl: null }),
    ).toEqual([{ channel: "email", sent: false, code: "channel_error" }]);
  });
});

describe("the test send's answer", () => {
  it("is 200 with where it went and what is left today when every channel took it", () => {
    const answer = testSendAnswer(claim, [{ channel: "email", sent: true }]);
    expect(answer.status).toBe(200);
    expect(answer.body).toEqual({
      results: [{ channel: "email", sent: true }],
      sends_today: 2,
      sends_per_day: 5,
      message: "A test notice was sent by email to me@example.test. You can send 3 more today.",
    });
  });

  it("is 502 notifying_test_not_sent, with why in fixed words, when a channel did not take it", () => {
    const answer = testSendAnswer(claim, [{ channel: "email", sent: false, code: "email_not_configured" }]);
    expect(answer.status).toBe(502);
    expect(answer.body).toMatchObject({
      code: "notifying_test_not_sent",
      error: "The test notice could not be sent by email: this installation has no mail server set up (email_not_configured). You can send 3 more today.",
    });
  });

  it("keeps the message within what the host shows", () => {
    const long = testSendMessage({
      recipients: claim.recipients,
      results: [{ channel: "email", sent: false, code: "email_refused_address" }],
      sendsToday: 5,
      sendsPerDay: 5,
    });
    expect(long.length).toBeLessThanOrEqual(300);
    expect(long).toContain("You can send 0 more today.");
  });
});
