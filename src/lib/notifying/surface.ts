import "server-only";

/**
 * What Notifying contributes to GUIs (src/lib/gui/surface.ts; NTF 3, #470;
 * RFC #454 § 6, § 7.2): the subscriptions page as the
 * `notifying.subscriptions` view, the `notifying.delivery` watcher, and the
 * three actions that write, `notifying.subscribe`, `notifying.unsubscribe`
 * and `notifying.send-test`.
 *
 * The view is a person's own subscriptions in one organization, by topic:
 * the topics whose producing plugin is on for the organization, and any
 * topic the person still holds whose producer is off, paused. It reads
 * through `composeNotifyingReader`, which asks no plugin gate, so a person
 * still sees their subscriptions while Notifying is off; the host shows the
 * gate's notice then and disables the actions, which their routes refuse
 * (409). With no topic registered it shows its empty state, which keeps the
 * test send. A navigation entry in the system group reaches it, beside
 * Users and Profile; the host leaves the entry out while Notifying is off
 * for the organization.
 *
 * The watcher reads stored rows only (fn_notifying_health, counts and
 * times): deliveries waiting too long, deliveries failed for good in the
 * last seven days, and topics whose producer is on that nobody subscribes
 * to. The host runs it only while Notifying is on.
 *
 * Neither carries `agent: "read"`: a person's subscriptions and an
 * organization's delivery health are not on the assistant read list
 * (src/lib/gui/assistant-reads.ts), and an assistant reads neither.
 *
 * The actions are human only and `targeted: false`: a person subscribes
 * themself, from their own page, and another plugin's view of an
 * organization is no place to start one. Subscribe and Unsubscribe start
 * from the view (`startsFrom: "view"`), which gives each row's topic and
 * channel as prefill; the test send needs nothing a view supplies (`"any"`).
 *
 * `repeat`: subscribing is "safe": the same body again finds the
 * subscription as it is and changes nothing (20261209120000 header item 3).
 * Unsubscribing is "safe": the second send finds nothing to remove and
 * answers `removed: false`. Both are sent twice by
 * src/lib/gui/__tests__/repeat/notifying.ts. The test send is "unsafe":
 * every send emails the person again, which the database's daily limit
 * bounds (fn_notifying_test_send).
 */
import type { Contribution } from "@/lib/gui/surface";
import { NOTIFYING_PLUGIN_NAME } from "@/lib/plugins/bundled";
import {
  SEND_TEST_BODY_VERSION,
  SUBSCRIBE_BODY_VERSION,
  SendTestBody,
  SubscribeBody,
  UNSUBSCRIBE_BODY_VERSION,
  UnsubscribeBody,
} from "./schemas";
import { loadDeliverySignals } from "./surface/delivery-signals";
import { DELIVERY_EXAMPLES, SUBSCRIPTIONS_EXAMPLES } from "./surface/examples";
import {
  DELIVERY_SIGNAL,
  SEND_TEST_ACTION,
  SUBSCRIBE_ACTION,
  SUBSCRIPTIONS_VIEW,
  UNSUBSCRIBE_ACTION,
} from "./surface/names";
import { prepareSendTest } from "./surface/send-test";
import { loadSubscriptions } from "./surface/subscriptions";
import { SUBSCRIPTIONS_KEYS, SUBSCRIPTIONS_TITLE } from "./surface/subscriptions-model";

export const NOTIFYING_SURFACE: Contribution = {
  plugin: NOTIFYING_PLUGIN_NAME,
  nav: [
    {
      id: "notifying.notifications",
      title: SUBSCRIPTIONS_TITLE,
      icon: "alert",
      group: "system",
      order: 32,
      view: SUBSCRIPTIONS_VIEW,
    },
  ],
  views: [
    {
      id: SUBSCRIPTIONS_VIEW,
      kind: "collection",
      path: "/organizations/[id]/notifications",
      params: { id: "organization" },
      entity: "id",
      cost: "db",
      declares: { keys: SUBSCRIPTIONS_KEYS },
      examples: SUBSCRIPTIONS_EXAMPLES,
      load: loadSubscriptions,
    },
  ],
  actions: [
    // No confirmation: it subscribes the person themself, and Unsubscribe undoes it.
    {
      ...SUBSCRIBE_ACTION,
      target: "organization",
      input: SubscribeBody,
      inputVersion: SUBSCRIBE_BODY_VERSION,
      method: "POST",
      path: "/api/organizations/[id]/notifying/subscribe",
      bind: { path: { id: "organization" } },
      risk: "write",
      confirm: "none",
      humanOnly: true,
      repeat: "safe",
      targeted: false,
      // Its form starts at the row's topic and channel, which the view supplies.
      startsFrom: "view",
    },
    // One confirmation: the person stops being told, and subscribes again to undo it.
    {
      ...UNSUBSCRIBE_ACTION,
      target: "organization",
      input: UnsubscribeBody,
      inputVersion: UNSUBSCRIBE_BODY_VERSION,
      method: "POST",
      path: "/api/organizations/[id]/notifying/unsubscribe",
      bind: { path: { id: "organization" } },
      risk: "write",
      confirm: "confirm",
      humanOnly: true,
      repeat: "safe",
      targeted: false,
      startsFrom: "view",
    },
    // External: it emails the person, and its step says where.
    {
      ...SEND_TEST_ACTION,
      target: "organization",
      input: SendTestBody,
      inputVersion: SEND_TEST_BODY_VERSION,
      method: "POST",
      path: "/api/organizations/[id]/notifying/test-send",
      bind: { path: { id: "organization" } },
      risk: "external",
      confirm: "confirm",
      prepare: prepareSendTest,
      humanOnly: true,
      repeat: "unsafe",
      targeted: false,
      startsFrom: "any",
    },
  ],
  signals: [{ id: DELIVERY_SIGNAL, load: loadDeliverySignals, examples: DELIVERY_EXAMPLES }],
};
