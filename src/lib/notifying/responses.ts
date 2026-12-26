/**
 * What Notifying's routes answer (NTF 3, #470), as plain JSON and a status,
 * so a test reads them without a request (the routes wrap them in
 * NextResponse.json). The shapes are the GUI host's: a success carries a
 * `message` (invoke in src/lib/gui/host/client/invoke.ts, which keeps its
 * first 300 characters) and `signals: true` where the write may change what
 * the notifying.delivery watcher reports, and a refusal `error`, `code` and
 * `field` where the capability gives one.
 *
 * The text is fixed here, in ./test-notice.ts or in the capability's own
 * refusal copy (./errors.ts): never a database or mail server's message.
 *
 * Pure: no clock, no database, no server-only import.
 */
import type { OwnSubscription } from "./capability";
import type { NotifyingFailure } from "./errors";
import { testSendMessage, type TestSendResult } from "./test-notice";
import type { TestSendClaim } from "./capability";

export type RouteAnswer = { status: number; body: Record<string, unknown> };

export const INVALID_ORGANIZATION: RouteAnswer = {
  status: 400,
  body: { error: "Invalid organization id — expected UUID.", code: "notifying_invalid_org", field: "org_id" },
};

export function failureAnswer(failure: NotifyingFailure): RouteAnswer {
  return {
    status: failure.status,
    body: { error: failure.message, code: failure.code, ...(failure.field ? { field: failure.field } : {}) },
  };
}

const SEVERITY_WORDS: Readonly<Record<string, string>> = {
  info: "every notice",
  warn: "warnings and critical notices",
  critical: "critical notices only",
};

export function subscribedAnswer(subscription: OwnSubscription): RouteAnswer {
  return {
    status: 200,
    body: {
      topic: subscription.topic,
      channel: subscription.channel,
      minimum_severity: subscription.minimum_severity,
      message: `Subscribed: you will get ${SEVERITY_WORDS[subscription.minimum_severity] ?? "these notices"} by ${subscription.channel}.`,
      signals: true,
    },
  };
}

export function unsubscribedAnswer(removed: boolean): RouteAnswer {
  return {
    status: 200,
    body: {
      removed,
      message: removed ? "Unsubscribed." : "You were not subscribed to this.",
      ...(removed ? { signals: true } : {}),
    },
  };
}

/**
 * A test send's answer: 200 when every channel took the notice, otherwise
 * 502 `notifying_test_not_sent`, since what the person asked to find out is
 * that delivery does not work, with each channel's result either way.
 */
export function testSendAnswer(claim: TestSendClaim, results: readonly TestSendResult[]): RouteAnswer {
  const message = testSendMessage({
    recipients: claim.recipients,
    results,
    sendsToday: claim.sendsToday,
    sendsPerDay: claim.sendsPerDay,
  });
  const counts = { results, sends_today: claim.sendsToday, sends_per_day: claim.sendsPerDay };
  const allSent = results.length > 0 && results.every((r) => r.sent);
  return allSent
    ? { status: 200, body: { ...counts, message } }
    : { status: 502, body: { ...counts, error: message, code: "notifying_test_not_sent" } };
}
