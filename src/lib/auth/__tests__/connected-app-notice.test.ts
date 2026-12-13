/**
 * The connected-app notice (#273, ADR-008 decision 3): which app, its kind,
 * what it may do and when, and where to revoke it, with no sign-in link,
 * token or code, and no IP address or device.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { connectedAppNotice, formatApprovalTime } from "../connected-app-notice";
import { AGENT_PROVIDER_NOTICE, CLIENT_KINDS } from "../client-consent";

const AT = new Date("2026-11-30T14:05:09Z");
const operator = { id: "c-1", kind: "operator" as const, label: "MGM CLI" };
const agent = { id: "c-2", kind: "agent" as const, label: "MGM assistant bridge" };

beforeEach(() => {
  vi.stubEnv("MGM_APP_URL", "https://mgm.example.test");
});
afterEach(() => {
  vi.unstubAllEnvs();
});

describe("connectedAppNotice", () => {
  it("names the app, its kind, what it may do and when, and where to revoke it", () => {
    expect(connectedAppNotice({ to: "person@example.test", client: operator, at: AT })).toEqual({
      to: "person@example.test",
      subject: "An app was connected to your MGM account",
      text: [
        "MGM CLI (Command line) was approved to sign in to MGM as person@example.test on 30 November 2026, 14:05 UTC.",
        CLIENT_KINDS.operator.may,
        "",
        "If this was you, there is nothing to do. If it was not, revoke it now at https://mgm.example.test/oauth/apps and sign out of MGM.",
        "",
        "This email does not sign you in. MGM emails a sign-in link only when you ask for one on the sign-in page.",
      ].join("\n"),
    });
  });

  it("says, for an assistant, that what it reads goes to the company that runs it", () => {
    const notice = connectedAppNotice({ to: "person@example.test", client: agent, at: AT });
    const lines = notice.text.split("\n");
    expect(lines[0]).toBe(
      "MGM assistant bridge (Assistant) was approved to sign in to MGM as person@example.test on 30 November 2026, 14:05 UTC."
    );
    expect(lines.slice(1, 3)).toEqual([CLIENT_KINDS.agent.may, AGENT_PROVIDER_NOTICE]);
    expect(connectedAppNotice({ to: "p@example.test", client: operator, at: AT }).text).not.toContain(
      AGENT_PROVIDER_NOTICE
    );
  });

  it("carries no sign-in link, token or code, and no IP address or device", () => {
    for (const client of [operator, agent]) {
      const notice = connectedAppNotice({ to: "person@example.test", client, at: AT });
      const all = `${notice.subject}\n${notice.text}`;
      expect(all).not.toMatch(/token|confirm\?|accept-invite|#access_token|otp|\/auth\/confirm|\/login/i);
      expect(all).not.toMatch(/\bcode\b|\bIP\b|device|browser/i);
      // The only URL is the page where a person revokes their apps.
      expect(all.match(/https?:\/\/\S+/g)).toEqual(["https://mgm.example.test/oauth/apps"]);
    }
  });

  it("makes no claim that MGM never emails a sign-in link, which it does on request", () => {
    const { text } = connectedAppNotice({ to: "person@example.test", client: operator, at: AT });
    expect(text).not.toMatch(/never emails/i);
    expect(text).not.toMatch(/do not recogni[sz]e/i);
  });

  it("throws when the application URL is not set, so the caller can report the notice unsent", () => {
    vi.stubEnv("MGM_APP_URL", "");
    expect(() => connectedAppNotice({ to: "person@example.test", client: operator, at: AT })).toThrow(/MGM_APP_URL/);
  });
});

describe("formatApprovalTime", () => {
  it.each([
    ["2026-11-30T14:05:09Z", "30 November 2026, 14:05 UTC"],
    ["2027-01-01T00:00:00Z", "1 January 2027, 00:00 UTC"],
    // Kampala's evening is UTC's afternoon; the notice speaks UTC for everyone.
    ["2026-06-09T23:59:59+03:00", "9 June 2026, 20:59 UTC"],
  ])("writes %s as %s", (iso, expected) => {
    expect(formatApprovalTime(new Date(iso))).toBe(expected);
  });
});
