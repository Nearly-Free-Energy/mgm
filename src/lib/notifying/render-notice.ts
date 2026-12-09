/**
 * Rendering a claimed delivery at send time (NTF 2, #469; RFC #454 § 4.6):
 * the notice's topic from the root `noticeTopics`, its event, facts and
 * labels parsed against the topic's shape, its renderer's fixed copy, and
 * Notifying's footer: why the person got it, and a link to their
 * subscriptions page.
 *
 * A notice whose topic is not registered, whose event the topic does not
 * declare, whose facts or labels do not parse, or whose renderer throws or
 * returns a link that is not a path on MGM's own origin is never sent with
 * partial copy: it answers a code, and the delivery is settled `failed` for
 * good (`notice_topic_unknown` or `notice_invalid`), since sending it again
 * cannot change the answer.
 *
 * The copy carries the topic's text, the organization's name and two links
 * on MGM's origin, never a sign-in link, code or token (the notices rule in
 * src/lib/email/notices.ts). Pure: no clock, no database, no server-only
 * import.
 */
import type { NoticeMessage } from "./channels";
import type { ClaimedDelivery } from "./delivery";
import { subscriptionsPath } from "./test-notice";
import type { NoticeTopic, NoticeTopicRegistry } from "./topics";

export type RenderAnswer = { ok: true; message: NoticeMessage } | { ok: false; code: "notice_topic_unknown" | "notice_invalid" };

/** A path on MGM's own origin: one leading slash, no scheme, host, backslash or control character. */
function isOwnPath(path: unknown): path is string {
  return (
    typeof path === "string" &&
    path.startsWith("/") &&
    !path.startsWith("//") &&
    !path.includes("\\") &&
    !/[\u0000-\u001f\u007f\s]/.test(path)
  );
}

const orgName = (name: string | null) => name?.trim() || "your organization";

function topicRender(topic: NoticeTopic<unknown, unknown>, delivery: ClaimedDelivery) {
  if (!topic.events.includes(delivery.event)) return null;
  const facts = topic.facts.safeParse(delivery.facts);
  const labels = topic.labels.safeParse(delivery.labels);
  if (!facts.success || !labels.success) return null;
  try {
    const rendered = topic.render({ event: delivery.event, severity: delivery.severity, facts: facts.data, labels: labels.data });
    if (
      !rendered ||
      typeof rendered.subject !== "string" ||
      !rendered.subject.trim() ||
      typeof rendered.body !== "string" ||
      !rendered.body.trim() ||
      !isOwnPath(rendered.linkPath)
    ) {
      return null;
    }
    return rendered;
  } catch {
    return null;
  }
}

/**
 * The message for one claimed delivery. `origin` is MGM's public origin
 * (MGM_APP_URL), or null when it is not configured: the message then goes
 * without its two links rather than not at all, as the test notice does.
 */
export function renderDelivery(input: {
  delivery: ClaimedDelivery;
  topics: Pick<NoticeTopicRegistry, "get">;
  origin: string | null;
  organizationId: string;
}): RenderAnswer {
  const { delivery, origin } = input;
  const topic = input.topics.get(delivery.topic);
  if (!topic) return { ok: false, code: "notice_topic_unknown" };
  const rendered = topicRender(topic, delivery);
  if (!rendered) return { ok: false, code: "notice_invalid" };

  // The subject is one line, whatever the renderer wrote.
  const subject = rendered.subject.replace(/\s+/g, " ").trim();
  const org = orgName(delivery.organizationName);
  return {
    ok: true,
    message: {
      to: delivery.address,
      subject,
      text: [
        rendered.body.trimEnd(),
        ...(origin ? ["", `Open in MGM: ${origin}${rendered.linkPath}`] : []),
        "",
        "--",
        `You got this because you subscribed to "${topic.title}" for ${org} in MGM (Microgrid Manager).`,
        ...(origin ? [`Your subscriptions: ${origin}${subscriptionsPath(input.organizationId)}`] : []),
      ].join("\n"),
    },
  };
}
