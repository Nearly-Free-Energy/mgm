/**
 * Billing, payments and Pesapal actions allowed to declare repeat "unsafe"
 * while the issue named builds their repeat key (#276). Read by check 12 of
 * ../gui-surface.test.ts, which refuses "unsafe" on those plugins' actions
 * unless this list names the action.
 *
 * An entry goes in only for an action whose second send writes again, with
 * the issue that will make it "keyed": one that failed the twice-sent test
 * (../repeat.db.test.ts), or one whose route writes on every send by
 * design, as the invoice logo upload stores every image it is sent. That
 * test sends only "safe" actions, so the action has no case there while it
 * is listed here. The entry goes when the action becomes "keyed" and gains
 * a twice-sent case again.
 *
 * RFC #259 § 3 says a billing or payments action may not be "unsafe": this
 * list is the one exception #276 allows, until a key exists. If that
 * exception is withdrawn, delete this module and check 12's use of it, and
 * check 12 refuses every "unsafe" billing, payments or Pesapal action.
 */
import type { Id } from "@/lib/gui/contract";

export interface RepeatKeyPending {
  /** What a second send writes. */
  reason: string;
  /** The issue building the action's repeat key. */
  key: `#${number}`;
}

export const REPEAT_KEY_PENDING: Readonly<Record<Id, RepeatKeyPending>> = {
  // Never sent twice by the test: the route stores each upload as a new
  // object, whatever its bytes, so the second send writes by design.
  "billing.upload-invoice-logo": {
    reason: "Each send stores the image as a new object in the invoice-logos bucket, under a new name, even when the bytes are the same.",
    // #259 builds repeat keys ("nothing is keyed until a route takes a
    // repeat key"), not #310, which only describes the route.
    key: "#259",
  },
};
