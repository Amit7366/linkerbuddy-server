import { logger } from "@/lib/logger.js";

/**
 * Outbound chat messaging (F-054). Every WhatsApp or SMS send goes through a `MessageProvider`.
 * No vendor is chosen yet, so the only implementation is the noop provider below: it never
 * contacts anyone and never reports a message as delivered.
 */

export type MessageChannel = "WHATSAPP" | "SMS";

export type OutboundMessage = {
  channel: MessageChannel;
  /** Recipient in E.164 form, e.g. "+15551234567". */
  to: string;
  body: string;
};

/**
 * Result of a send. Only a real provider may return `accepted`, and only when the vendor
 * accepted the message; "accepted" is not "delivered". `not_sent` means nothing left this server.
 */
export type SendResult =
  | { status: "accepted"; provider: string; providerMessageId: string }
  | { status: "not_sent"; provider: string; reason: string };

export type MessageProvider = {
  /** Stable key, e.g. "noop". */
  readonly name: string;
  /** Whether a live vendor account is configured. The settings screen shows this. */
  readonly connected: boolean;
  send(message: OutboundMessage): Promise<SendResult>;
};

export const NOT_CONNECTED_REASON = "No messaging provider is connected. The message was not sent.";

/** Accepts any message, sends nothing, and says so. Never throws. */
export const noopMessageProvider: MessageProvider = {
  name: "noop",
  connected: false,
  async send(message) {
    logger.info({ channel: message?.channel }, "Message not sent: no messaging provider is connected");
    return { status: "not_sent", provider: "noop", reason: NOT_CONNECTED_REASON };
  },
};

/** The provider in use. Swap this when a vendor is chosen; nothing else should construct one. */
export function getMessageProvider(): MessageProvider {
  return noopMessageProvider;
}

/** Settings row for WhatsApp, derived from the provider so the screen cannot claim a connection. */
export function whatsappIntegrationStatus(provider: MessageProvider = getMessageProvider()) {
  return provider.connected
    ? { name: "WhatsApp Business", detail: "Opt-in messages are sent through the connected provider.", connected: true, label: "Connected" }
    : { name: "WhatsApp Business", detail: "No messaging provider is connected. Nothing is sent from the CRM.", connected: false, label: "Not connected" };
}
