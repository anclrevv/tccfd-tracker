/**
 * Token-free sender adapters for the operational alert outbox.
 *
 * Authentication and the Telegram client remain owned by the caller. This
 * module only adapts an already-authenticated send function to the outbox
 * boundary; it never accepts, stores, or logs a bot token.
 */

import type { OutboxMessage } from "./delivery";
import type { TelegramAlertSender } from "./outbox";

export type TokenFreeTelegramSendMessage = (
  destination: string,
  html: string,
) => Promise<unknown>;

/** Treat Telegram-style API-level `{ ok: false }` responses as failures. */
export function assertTokenFreeSenderSuccess(response: unknown): void {
  if (typeof response === "object" && response !== null && "ok" in response && response.ok === false) {
    throw new Error("Telegram sender reported an unsuccessful response");
  }
}

/**
 * Adapt an authenticated Telegram client's send method without exposing its
 * credentials to the operational alert runtime.
 */
export function createTokenFreeTelegramSender(
  sendMessage: TokenFreeTelegramSendMessage,
): TelegramAlertSender {
  if (typeof sendMessage !== "function") throw new TypeError("sendMessage must be a function");
  return {
    sendMessage(destination, html) {
      return sendMessage(destination, html);
    },
  };
}

/** Adapt a richer sender while keeping the outbox's message contract narrow. */
export function createTokenFreeAlertSender(
  sendAlert: (message: OutboxMessage, destination: string) => Promise<unknown>,
): TelegramAlertSender {
  if (typeof sendAlert !== "function") throw new TypeError("sendAlert must be a function");
  return {
    sendAlert(message, destination) {
      return sendAlert(message, destination);
    },
  };
}

export const createTelegramAlertSender = createTokenFreeTelegramSender;
