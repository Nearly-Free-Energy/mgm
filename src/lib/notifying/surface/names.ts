/**
 * The ids Notifying's surface goes by (NTF 3, #470; RFC #454 § 7.2), and the
 * page it lives at. Pure, so the models, the loaders, the examples and the
 * contribution (../surface.ts) spell them one way.
 */
import type { Href } from "@/lib/gui/contract";
import { subscriptionsPath } from "../test-notice";

export const SUBSCRIPTIONS_VIEW = "notifying.subscriptions";
export const DELIVERY_SIGNAL = "notifying.delivery";

/** The actions' ids and titles; NOTIFYING_SURFACE (../surface.ts) defines them. */
export const SUBSCRIBE_ACTION = { id: "notifying.subscribe", title: "Subscribe" } as const;
export const UNSUBSCRIBE_ACTION = { id: "notifying.unsubscribe", title: "Unsubscribe" } as const;
export const SEND_TEST_ACTION = { id: "notifying.send-test", title: "Send me a test notice" } as const;

/** The subscriptions page of one organization: where every signal of the watcher is resolved. */
export const subscriptionsHref = (organizationId: string): Href => subscriptionsPath(organizationId);
