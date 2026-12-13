/**
 * The notice channel contract and its root registry, `noticeChannels` (RFC
 * #454 § 4.7; ADR-011 decision 8).
 *
 * A channel takes a rendered message and a recipient and answers a delivery
 * result. `email` is built in (./email-channel.ts) and sends through core
 * `sendNotice`, so it gets the organization's sender and the deployment's
 * fallback with no new mail code. A later channel (WhatsApp, SMS) is a
 * provider plugin of Notifying with its own credential storage, as Pesapal
 * is to Payments, and registers here.
 *
 * The registry is mirrored in SQL by the channel CHECKs on
 * notifying_subscriptions and notifying_deliveries (20261208150000 header
 * item 2), and __tests__/registries.test.ts fails while the ids registered
 * at root build and the newest migration's lists differ.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

/** A channel id, as the database's channel CHECKs list it. */
export const NOTICE_CHANNEL_ID_RE = /^[a-z][a-z0-9-]{0,31}$/;

/**
 * A delivery's error code, as the database holds it
 * (notifying_deliveries_error_code_shape); change both together.
 */
export const DELIVERY_ERROR_CODE_RE = /^[a-z0-9_]{1,64}$/;

/** One rendered notice for one recipient, with Notifying's footer already added. */
export type NoticeMessage = {
  /** The recipient's address on this channel (an email address for `email`). */
  to: string;
  subject: string;
  text: string;
};

export type NoticeChannelSend = {
  /**
   * The service-role client of the job that sends (NTF 2's notifying-deliver
   * route). A channel may read and decrypt the organization's own sender
   * with it, as `sendNotice` does; it is never a person's client, since a
   * send runs with no person signed in.
   */
  service: SupabaseClient;
  /** The organization the notice is about, whose sender a channel may use. */
  orgId: string;
  message: NoticeMessage;
};

export type NoticeChannelResult =
  | { ok: true }
  /** `code` is recorded on the delivery row (last_error_code), so it matches DELIVERY_ERROR_CODE_RE. */
  | { ok: false; code: string };

export interface NoticeChannel {
  id: string;
  send(input: NoticeChannelSend): Promise<NoticeChannelResult>;
}

/** Root registry of notice channels, filled by platform plugins. */
export class NoticeChannelRegistry {
  private readonly channels = new Map<string, NoticeChannel>();

  register(channel: NoticeChannel): () => void {
    if (!NOTICE_CHANNEL_ID_RE.test(channel.id)) {
      throw new Error(`Notice channel "${channel.id}" is not a lowercase name`);
    }
    if (this.channels.has(channel.id)) throw new Error(`Notice channel "${channel.id}" is already registered`);
    this.channels.set(channel.id, channel);
    return () => {
      if (this.channels.get(channel.id) === channel) this.channels.delete(channel.id);
    };
  }

  get(id: string): NoticeChannel | undefined {
    return this.channels.get(id);
  }

  has(id: string): boolean {
    return this.channels.has(id);
  }

  /** The registered channels' ids, sorted. */
  ids(): string[] {
    return [...this.channels.keys()].sort();
  }
}
