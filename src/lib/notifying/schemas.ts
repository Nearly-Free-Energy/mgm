/**
 * Body schemas for Notifying's write actions (NTF 3, #470; RFC #454 § 7.2).
 * The routes under /api/organizations/[id]/notifying parse with these
 * (parseJsonBody), and NOTIFYING_SURFACE's actions (./surface.ts) take their
 * input from them, so the catalog's schema and the route's parse are one
 * definition: gui-surface.test.ts check 2 holds the two together. A change
 * to a schema's JSON Schema is a new input version: bump its constant
 * (__tests__/schemas.test.ts pins each version's shape).
 *
 * Shape only. Which topics and channels exist is the database's, through
 * the topic and channel CHECKs that mirror the root registries
 * (20261208150000 header item 2), answered by their own codes (400
 * `notifying_topic_unknown`, `notifying_channel_unknown`); so the topic and
 * channel are held here to the registries' id shapes, not to a list.
 *
 * Client-safe: its runtime imports are zod and ./topics and ./channels,
 * whose runtime imports are the plugin catalog's, which imports nothing. If
 * any of these gains a server-only or side-effecting runtime import,
 * revisit.
 */
import { z } from "zod";
import { NOTICE_CHANNEL_ID_RE } from "./channels";
import { NOTICE_SEVERITIES, NOTICE_TOPIC_ID_RE } from "./topics";

const bodyError = (issue: { code: string; keys?: string[] }) =>
  issue.code === "unrecognized_keys" ? `Unknown field: ${(issue.keys ?? []).join(", ")}` : "Request body must be an object";

const topic = z
  .string({ error: "topic must be a notice topic, such as monitoring.incident." })
  .regex(NOTICE_TOPIC_ID_RE, { error: "topic must be a notice topic, such as monitoring.incident." })
  .meta({ title: "Topic", description: "The notice topic, as the subscriptions page names it" });

const channel = z
  .string({ error: "channel must be a notice channel, such as email." })
  .regex(NOTICE_CHANNEL_ID_RE, { error: "channel must be a notice channel, such as email." })
  .meta({ title: "Channel", description: "How the notices reach you, such as email" });

/**
 * POST /api/organizations/[id]/notifying/subscribe: subscribe yourself to one
 * topic of the organization on one channel, from a minimum severity on. The
 * organization comes from the path and the person is the caller; nobody
 * subscribes anyone else. The same body again changes nothing.
 */
export const SubscribeBody = z.strictObject(
  {
    topic,
    channel,
    minimum_severity: z
      .enum(NOTICE_SEVERITIES, { error: "minimum_severity must be info, warn or critical." })
      .meta({
        title: "From",
        description: "The lowest severity you are told of: info (everything), warn (the site is coping) or critical (someone must act)",
      }),
  },
  { error: bodyError },
);
export const SUBSCRIBE_BODY_VERSION = 1;

/**
 * POST /api/organizations/[id]/notifying/unsubscribe: remove your own
 * subscription to one topic of the organization on one channel. Removing
 * one you do not hold changes nothing.
 */
export const UnsubscribeBody = z.strictObject({ topic, channel }, { error: bodyError });
export const UNSUBSCRIBE_BODY_VERSION = 1;

/**
 * POST /api/organizations/[id]/notifying/test-send: send yourself a test
 * notice through each channel Notifying reaches you on. The organization
 * comes from the path; the body is empty.
 */
export const SendTestBody = z.strictObject({}, { error: bodyError });
export const SEND_TEST_BODY_VERSION = 1;

export type SubscribeInput = z.infer<typeof SubscribeBody>;
export type UnsubscribeInput = z.infer<typeof UnsubscribeBody>;
