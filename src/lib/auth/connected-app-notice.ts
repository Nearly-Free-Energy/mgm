import "server-only";
/**
 * The notice that an app was approved to sign in to a person's MGM account
 * (ADR-008 decision 3, #273). The approvals route
 * (POST /api/auth/oauth/approvals) sends it each time the consent page
 * writes a new approval record, a new `mgm login` on another machine
 * included, so someone holding the person's browser session cannot connect
 * an app without the person hearing of it.
 *
 * It names the app, its kind, what it may do and when it was approved, and
 * says where to revoke it: /oauth/apps, which staff and tenants alike can
 * open (ADR-008, amendments of 30 Nov 2026). The approval is recorded before
 * Supabase Auth issues the code, so it says "approved to sign in", not
 * "signed in". It is a notice, not a credential: it carries no sign-in
 * link, token or code, and no IP address or device. It goes only through the
 * deployment's sender (sendNotice with no organization); if it ever needs a
 * sign-in link, it must go through issueSignInLink instead.
 */
import { appUrl } from "@/lib/config/app-url";
import type { MailMessage } from "@/lib/email/types";
import { AGENT_PROVIDER_NOTICE, CLIENT_KINDS, type ConsentClient } from "@/lib/auth/client-consent";
import { CONNECTED_APPS_PAGE } from "@/lib/auth/connected-apps";

const MONTHS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];

/** "30 November 2026, 14:05 UTC": the same for every reader, whatever their zone. */
export function formatApprovalTime(at: Date): string {
  const hh = String(at.getUTCHours()).padStart(2, "0");
  const mm = String(at.getUTCMinutes()).padStart(2, "0");
  return `${at.getUTCDate()} ${MONTHS[at.getUTCMonth()]} ${at.getUTCFullYear()}, ${hh}:${mm} UTC`;
}

export function connectedAppNotice(input: { to: string; client: ConsentClient; at: Date }): MailMessage {
  const { to, client, at } = input;
  const kind = CLIENT_KINDS[client.kind];
  const revokeAt = appUrl(CONNECTED_APPS_PAGE);
  return {
    to,
    subject: "An app was connected to your MGM account",
    text: [
      `${client.label} (${kind.name}) was approved to sign in to MGM as ${to} on ${formatApprovalTime(at)}.`,
      kind.may,
      ...(client.kind === "agent" ? [AGENT_PROVIDER_NOTICE] : []),
      "",
      `If this was you, there is nothing to do. If it was not, revoke it now at ${revokeAt} and sign out of MGM.`,
      "",
      "This email does not sign you in. MGM emails a sign-in link only when you ask for one on the sign-in page.",
    ].join("\n"),
  };
}
