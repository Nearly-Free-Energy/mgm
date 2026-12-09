/**
 * The email channel sends through core sendNotice (RFC #454 § 4.7, ADR-011
 * decision 8), so the organization's sender, the deployment's fallback and
 * the Email page's failure flag are sendNotice's, and answers a delivery
 * row's code for a failure.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { MailTransportRegistry } from "@/lib/runtime/services";

const sendNotice = vi.hoisted(() => vi.fn());
vi.mock("@/lib/email/notices", () => ({ sendNotice }));

import { createEmailChannel, emailFailureCode, EMAIL_CHANNEL } from "../email-channel";

const ORG = "550e8400-e29b-41d4-a716-44665544000a";
const service = { service: true } as unknown as SupabaseClient;
const message = { to: "manager@example.test", subject: "Subject", text: "Body" };

beforeEach(() => {
  sendNotice.mockReset();
});

describe("the email channel", () => {
  it("is the channel named email", () => {
    expect(createEmailChannel(new MailTransportRegistry()).id).toBe(EMAIL_CHANNEL);
    expect(EMAIL_CHANNEL).toBe("email");
  });

  it("hands the organization, the message and the root's transports to sendNotice", async () => {
    const transports = new MailTransportRegistry();
    sendNotice.mockResolvedValue({ ok: true, via: "organization" });

    const result = await createEmailChannel(transports).send({ service, orgId: ORG, message });

    expect(result).toEqual({ ok: true });
    expect(sendNotice).toHaveBeenCalledWith({ service, transports, orgId: ORG, message });
  });

  it("counts a send through the deployment's sender as sent", async () => {
    sendNotice.mockResolvedValue({ ok: true, via: "deployment" });
    await expect(createEmailChannel(new MailTransportRegistry()).send({ service, orgId: ORG, message })).resolves.toEqual({
      ok: true,
    });
  });

  it.each([
    ["auth_failed", "email_auth_failed"],
    ["unreachable", "email_unreachable"],
    ["not_configured", "email_not_configured"],
    ["refused_address", "email_refused_address"],
  ])("answers sendNotice's %s as %s", async (reason, code) => {
    sendNotice.mockResolvedValue({ ok: false, reason });
    await expect(createEmailChannel(new MailTransportRegistry()).send({ service, orgId: ORG, message })).resolves.toEqual({
      ok: false,
      code,
    });
  });

  it("answers email_error when sendNotice throws, recording no text from it", async () => {
    sendNotice.mockRejectedValue(new Error("SMTP said something long"));
    await expect(createEmailChannel(new MailTransportRegistry()).send({ service, orgId: ORG, message })).resolves.toEqual({
      ok: false,
      code: "email_error",
    });
  });

  it("keeps a code the delivery row can hold", () => {
    expect(emailFailureCode("rejected")).toBe("email_rejected");
    expect(emailFailureCode("Not A Code")).toBe("email_error");
    expect(emailFailureCode("x".repeat(70))).toBe("email_error");
  });
});
