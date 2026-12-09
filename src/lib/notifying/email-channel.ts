/**
 * The `email` notice channel (RFC #454 § 4.7; ADR-011 decision 8): a notice
 * sent through core `sendNotice`, so it picks the organization's saved
 * sender, falls back to the deployment's when that server fails, and records
 * the organization server's failure on its Email page, all as `sendNotice`
 * does for invitations. No new mail code: if `sendNotice`'s sender selection
 * changes, this channel changes with it.
 *
 * A failure is answered as a short code for the delivery row
 * (last_error_code): `email_` and the reason `sendNotice` gave (a
 * `MailFailureReason`, or `not_configured` when the deployment has no
 * sender), or `email_error` when it threw. A message never carries a
 * sign-in link, code or token (the notices rule in ../email/notices.ts);
 * a topic's renderer and Notifying's footer write fixed copy and a page
 * path only.
 */
import "server-only";

import { sendNotice } from "@/lib/email/notices";
import type { MailTransportRegistry } from "@/lib/runtime/services";
import { DELIVERY_ERROR_CODE_RE, type NoticeChannel } from "./channels";

export const EMAIL_CHANNEL = "email";

/** `email_<reason>`, or `email_error` for a reason the delivery row cannot hold. */
export function emailFailureCode(reason: string): string {
  const code = `email_${reason}`;
  return DELIVERY_ERROR_CODE_RE.test(code) ? code : "email_error";
}

export function createEmailChannel(transports: MailTransportRegistry): NoticeChannel {
  return {
    id: EMAIL_CHANNEL,
    async send({ service, orgId, message }) {
      try {
        const result = await sendNotice({
          service,
          transports,
          orgId,
          message: { to: message.to, subject: message.subject, text: message.text },
        });
        return result.ok ? { ok: true } : { ok: false, code: emailFailureCode(result.reason) };
      } catch {
        // sendNotice logs its own outcomes; what it threw is not recorded,
        // since a delivery row holds a code, not text from a mail server.
        return { ok: false, code: "email_error" };
      }
    },
  };
}
