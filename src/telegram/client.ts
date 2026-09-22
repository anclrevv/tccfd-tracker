import { TELEGRAM_TIMEOUT_MS } from "../config";

export type FetchFunction = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

interface TelegramResponseEnvelope {
  ok: boolean;
  description?: string;
  result?: {
    message_id?: number;
    chat?: { id?: number | string };
  };
}

export interface TelegramMessageRef {
  chatId: string;
  messageId: string;
}

export class TelegramApiError extends Error {
  override readonly name = "TelegramApiError";
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

function isTelegramEnvelope(value: unknown): value is TelegramResponseEnvelope {
  return typeof value === "object" && value !== null && "ok" in value && typeof value.ok === "boolean";
}

function safeTransportMessage(error: unknown, token: string): string {
  const message = error instanceof Error ? error.message : "Unknown Telegram error";
  return message
    .replaceAll(token, "[REDACTED]")
    .replace(/bot\d+:[A-Za-z0-9_-]+/gu, "bot[REDACTED]")
    .slice(0, 500);
}

export class TelegramClient {
  constructor(
    private readonly token: string,
    private readonly fetchFunction: FetchFunction = fetch,
    private readonly timeoutMs = TELEGRAM_TIMEOUT_MS,
  ) {}

  private async request(method: "sendMessage" | "editMessageText", payload: Record<string, unknown>): Promise<TelegramResponseEnvelope> {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort("telegram timeout"), this.timeoutMs);
    try {
      const response = await this.fetchFunction(`https://api.telegram.org/bot${this.token}/${method}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
        signal: controller.signal,
      });
      let body: unknown;
      try {
        body = await response.json();
      } catch {
        throw new TelegramApiError(`Telegram returned invalid JSON (HTTP ${response.status})`, response.status);
      }
      if (!isTelegramEnvelope(body)) {
        throw new TelegramApiError(`Telegram returned an invalid response (HTTP ${response.status})`, response.status);
      }
      if (!response.ok || !body.ok) {
        const description = typeof body.description === "string" ? body.description.slice(0, 500) : "request failed";
        throw new TelegramApiError(`Telegram ${method} failed: ${description}`, response.status);
      }
      return body;
    } catch (error) {
      if (error instanceof TelegramApiError) throw error;
      const message = safeTransportMessage(error, this.token);
      throw new TelegramApiError(`Telegram ${method} failed: ${message}`, 0);
    } finally {
      clearTimeout(timeout);
    }
  }

  async sendMessage(chatId: string, html: string): Promise<TelegramMessageRef> {
    const body = await this.request("sendMessage", {
      chat_id: chatId,
      text: html,
      parse_mode: "HTML",
      disable_web_page_preview: true,
    });
    const messageId = body.result?.message_id;
    const returnedChatId = body.result?.chat?.id;
    if (messageId === undefined || returnedChatId === undefined) {
      throw new TelegramApiError("Telegram sendMessage response omitted message identifiers", 200);
    }
    return { chatId: String(returnedChatId), messageId: String(messageId) };
  }

  async editMessageText(chatId: string, messageId: string, html: string): Promise<void> {
    await this.request("editMessageText", {
      chat_id: chatId,
      message_id: messageId,
      text: html,
      parse_mode: "HTML",
      disable_web_page_preview: true,
    });
  }
}
