/**
 * Worker-only adapter for the separate operations Telegram channel.
 * The token is never persisted or logged; the outbox receives only this
 * token-free sender boundary.
 */
import { TelegramClient } from "../telegram/client";
import { createTokenFreeTelegramSender } from "./sender";

export function createOperationalTelegramSender(token: string) {
  const client = new TelegramClient(token);
  return createTokenFreeTelegramSender((destination, html) => client.sendMessage(destination, html));
}
