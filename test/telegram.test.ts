import { describe, expect, it, vi } from "vitest";
import { env } from "cloudflare:workers";
import type { CaseObservation } from "../src/crawler/types";
import { reconcileCases } from "../src/cases/reconcile";
import { escapeTelegramHtml, formatCaseMessage } from "../src/telegram/formatter";
import { processNotificationOutbox, retryDelaySeconds } from "../src/telegram/outbox";
import type { FetchFunction } from "../src/telegram/client";

const observation: CaseObservation = {
  acceptedAt: "2026-09-16T07:05:45.000Z",
  caseClass: "緊急救護",
  caseType: "急病 <測試>",
  district: "豐原區",
  locationRaw: "豐原區 A&B <路>",
  locationNormalized: "豐原區 A&B <路>",
  dispatchUnits: ["A&B分隊"],
  rawStatus: "已出動 <now>",
  normalizedStatus: "DISPATCHED",
  sourceCaseId: null,
};
const now = new Date("2026-09-16T07:06:00.000Z");

async function seedSend(): Promise<string> {
  await reconcileCases(env.DB, [observation], now.toISOString(), { missingThreshold: 3 });
  const row = await env.DB.prepare("SELECT id FROM cases").first<{ id: string }>();
  if (!row) throw new Error("test case was not seeded");
  return row.id;
}

describe("Telegram formatter and outbox", () => {
  it("escapes all Telegram HTML metacharacters from source text", () => {
    expect(escapeTelegramHtml("A&B <C>")).toBe("A&amp;B &lt;C&gt;");
    const message = formatCaseMessage({
      acceptedAt: observation.acceptedAt,
      caseClass: "火災 <測試>",
      caseType: observation.caseType,
      location: observation.locationRaw,
      dispatchUnits: observation.dispatchUnits,
      rawStatus: observation.rawStatus,
      listingState: "ACTIVE",
      updatedAt: now.toISOString(),
    });
    expect(message).toContain("急病 &lt;測試&gt;");
    expect(message).toContain("臺中市即時災情 · 火災 &lt;測試&gt;");
    expect(message).toContain("A&amp;B &lt;路&gt;");
    expect(message).not.toContain("<測試>");
    expect(message).toContain("資料來源：臺中市政府消防局「即時災情」");
  });

  it("formats municipality and attribution from the case source registry", () => {
    const message = formatCaseMessage({
      sourceId: "kaohsiung-fire",
      jurisdictionCode: "KHH",
      acceptedAt: observation.acceptedAt,
      caseClass: "火災",
      caseType: "建築物火災",
      location: "三民區測試路",
      dispatchUnits: ["第一分隊"],
      rawStatus: "已派遣",
      listingState: "ACTIVE",
      updatedAt: now.toISOString(),
    });
    expect(message).toContain("高雄市即時災情 · 火災");
    expect(message).toContain("資料來源：高雄市政府消防局119即時案件");
    expect(message).not.toContain("臺中市即時災情");
  });

  it("processes SEND and stores Telegram message identifiers", async () => {
    await seedSend();
    const fetchFunction = vi.fn<FetchFunction>(async () => Response.json({
      ok: true,
      result: { message_id: 321, chat: { id: -100123 } },
    }));
    const result = await processNotificationOutbox(env.DB, {
      botToken: "test-token",
      channelId: "@tcfd",
      maxAttempts: 5,
      now,
      fetchFunction,
    });
    expect(result.sent).toBe(1);
    expect(await env.DB.prepare("SELECT telegram_chat_id, telegram_message_id FROM cases").first())
      .toMatchObject({ telegram_chat_id: "-100123", telegram_message_id: "321" });
    expect(await env.DB.prepare("SELECT status FROM notification_outbox").first())
      .toMatchObject({ status: "SENT" });
    const request = fetchFunction.mock.calls[0];
    expect(String(request?.[0])).toContain("/sendMessage");
    expect(String(request?.[1]?.body)).toContain("&lt;測試&gt;");
  });

  it("uses editMessageText for updates instead of sending a new message", async () => {
    await seedSend();
    await env.DB.prepare("UPDATE cases SET telegram_chat_id = '-100123', telegram_message_id = '321'").run();
    await env.DB.prepare("UPDATE notification_outbox SET status = 'SENT'").run();
    await reconcileCases(env.DB, [{ ...observation, rawStatus: "已到達", normalizedStatus: "ARRIVED_SCENE" }],
      "2026-09-16T07:07:00.000Z", { missingThreshold: 3 });
    const fetchFunction = vi.fn<FetchFunction>(async () => Response.json({ ok: true, result: { message_id: 321 } }));
    const result = await processNotificationOutbox(env.DB, {
      botToken: "test-token",
      channelId: "@tcfd",
      maxAttempts: 5,
      now: new Date("2026-09-16T07:07:01.000Z"),
      fetchFunction,
    });
    expect(result.sent).toBe(1);
    expect(String(fetchFunction.mock.calls[0]?.[0])).toContain("/editMessageText");
    expect(String(fetchFunction.mock.calls[0]?.[1]?.body)).toContain('"message_id":"321"');
  });

  it("coalesces repeated pending EDITs and sends only the latest case state", async () => {
    await seedSend();
    await env.DB.prepare("UPDATE cases SET telegram_chat_id = '-100123', telegram_message_id = '321'").run();
    await env.DB.prepare("UPDATE notification_outbox SET status = 'SENT', work_key = NULL").run();
    await reconcileCases(env.DB, [{
      ...observation,
      rawStatus: "已到達",
      normalizedStatus: "ARRIVED_SCENE",
    }], "2026-09-16T07:07:00.000Z", { missingThreshold: 3 });
    await reconcileCases(env.DB, [{
      ...observation,
      rawStatus: "已到達",
      normalizedStatus: "ARRIVED_SCENE",
      dispatchUnits: ["最新分隊"],
    }], "2026-09-16T07:08:00.000Z", { missingThreshold: 3 });

    expect(await env.DB.prepare(`
      SELECT COUNT(*) AS count FROM notification_outbox WHERE action = 'EDIT'
    `).first()).toMatchObject({ count: 1 });
    expect(await env.DB.prepare(`
      SELECT event_count FROM notification_outbox WHERE action = 'EDIT'
    `).first()).toMatchObject({ event_count: 2 });

    const fetchFunction = vi.fn<FetchFunction>(async () => Response.json({ ok: true, result: { message_id: 321 } }));
    const result = await processNotificationOutbox(env.DB, {
      botToken: "test-token",
      channelId: "@tcfd",
      maxAttempts: 5,
      now: new Date("2026-09-16T07:08:01.000Z"),
      fetchFunction,
    });
    expect(result.sent).toBe(1);
    expect(fetchFunction).toHaveBeenCalledTimes(1);
    expect(String(fetchFunction.mock.calls[0]?.[1]?.body)).toContain("最新分隊");
    expect(String(fetchFunction.mock.calls[0]?.[1]?.body)).toContain("已到達");
    expect(await env.DB.prepare("SELECT COUNT(*) AS count FROM case_events").first()).toMatchObject({ count: 3 });
  });

  it("defers EDIT while a failed SEND is waiting, then preserves SEND-before-EDIT order", async () => {
    await seedSend();
    const failedSend = vi.fn<FetchFunction>(async () => Response.json(
      { ok: false, description: "temporary failure" },
      { status: 500 },
    ));
    await processNotificationOutbox(env.DB, {
      botToken: "test-token",
      channelId: "@tcfd",
      maxAttempts: 5,
      now,
      fetchFunction: failedSend,
    });
    await reconcileCases(env.DB, [{
      ...observation,
      rawStatus: "已到達",
      normalizedStatus: "ARRIVED_SCENE",
    }], "2026-09-16T07:06:01.000Z", { missingThreshold: 3 });

    const shouldNotCallTelegram = vi.fn<FetchFunction>();
    const deferred = await processNotificationOutbox(env.DB, {
      botToken: "test-token",
      channelId: "@tcfd",
      maxAttempts: 5,
      now: new Date("2026-09-16T07:06:02.000Z"),
      fetchFunction: shouldNotCallTelegram,
    });
    expect(deferred.deferred).toBe(1);
    expect(shouldNotCallTelegram).not.toHaveBeenCalled();

    const calls: string[] = [];
    const successful = vi.fn<FetchFunction>(async (input) => {
      calls.push(String(input));
      if (String(input).includes("sendMessage")) {
        return Response.json({ ok: true, result: { message_id: 321, chat: { id: -100123 } } });
      }
      return Response.json({ ok: true, result: { message_id: 321 } });
    });
    const recovered = await processNotificationOutbox(env.DB, {
      botToken: "test-token",
      channelId: "@tcfd",
      maxAttempts: 5,
      now: new Date("2026-09-16T07:06:32.000Z"),
      fetchFunction: successful,
    });
    expect(recovered.sent).toBe(2);
    expect(calls[0]).toContain("sendMessage");
    expect(calls[1]).toContain("editMessageText");
  });

  it("recovers an expired PROCESSING lease", async () => {
    await seedSend();
    await env.DB.prepare("UPDATE cases SET telegram_chat_id = '-100123', telegram_message_id = '321'").run();
    await env.DB.prepare("UPDATE notification_outbox SET status = 'SENT', work_key = NULL").run();
    await reconcileCases(env.DB, [{
      ...observation,
      rawStatus: "已到達",
      normalizedStatus: "ARRIVED_SCENE",
    }], "2026-09-16T07:07:00.000Z", { missingThreshold: 3 });
    await env.DB.prepare(`
      UPDATE notification_outbox
      SET status = 'PROCESSING', next_attempt_at = '2026-09-16T07:07:30.000Z', work_key = NULL
      WHERE action = 'EDIT'
    `).run();
    const fetchFunction = vi.fn<FetchFunction>(async () => Response.json({ ok: true, result: { message_id: 321 } }));
    const result = await processNotificationOutbox(env.DB, {
      botToken: "test-token",
      channelId: "@tcfd",
      maxAttempts: 5,
      now: new Date("2026-09-16T07:07:31.000Z"),
      fetchFunction,
    });
    expect(result.sent).toBe(1);
    expect(fetchFunction).toHaveBeenCalledTimes(1);
  });

  it("prevents an expired processor from overwriting the newer lease owner", async () => {
    await seedSend();
    let finishFirst: ((response: Response) => void) | undefined;
    const firstFetch = vi.fn<FetchFunction>(() => new Promise<Response>((resolve) => { finishFirst = resolve; }));
    const first = processNotificationOutbox(env.DB, {
      botToken: "test-token",
      channelId: "@tcfd",
      maxAttempts: 5,
      now,
      fetchFunction: firstFetch,
    });
    await vi.waitFor(async () => {
      expect(await env.DB.prepare("SELECT status, attempts FROM notification_outbox").first())
        .toMatchObject({ status: "PROCESSING", attempts: 1 });
    });

    const secondFetch = vi.fn<FetchFunction>(async () => Response.json({
      ok: true,
      result: { message_id: 222, chat: { id: -100222 } },
    }));
    const second = await processNotificationOutbox(env.DB, {
      botToken: "test-token",
      channelId: "@tcfd",
      maxAttempts: 5,
      now: new Date(now.getTime() + 61_000),
      fetchFunction: secondFetch,
    });
    expect(second.sent).toBe(1);

    if (!finishFirst) throw new Error("first Telegram call did not start");
    finishFirst(Response.json({ ok: true, result: { message_id: 111, chat: { id: -100111 } } }));
    const stale = await first;
    expect(stale).toMatchObject({ sent: 0, leaseLost: 1 });
    expect(await env.DB.prepare("SELECT telegram_chat_id, telegram_message_id FROM cases").first())
      .toMatchObject({ telegram_chat_id: "-100222", telegram_message_id: "222" });
    expect(await env.DB.prepare("SELECT status, attempts FROM notification_outbox").first())
      .toMatchObject({ status: "SENT", attempts: 2 });
  });

  it("retries with bounded exponential backoff and eventually marks FAILED", async () => {
    await seedSend();
    const fetchFunction = vi.fn<FetchFunction>(async () => Response.json(
      { ok: false, description: "temporary failure" },
      { status: 500 },
    ));
    await processNotificationOutbox(env.DB, {
      botToken: "secret-token",
      channelId: "@tcfd",
      maxAttempts: 2,
      now,
      fetchFunction,
    });
    expect(await env.DB.prepare("SELECT status, attempts, next_attempt_at, last_error FROM notification_outbox").first())
      .toMatchObject({
        status: "PENDING",
        attempts: 1,
        next_attempt_at: "2026-09-16T07:06:30.000Z",
      });
    await processNotificationOutbox(env.DB, {
      botToken: "secret-token",
      channelId: "@tcfd",
      maxAttempts: 2,
      now: new Date("2026-09-16T07:06:31.000Z"),
      fetchFunction,
    });
    expect(await env.DB.prepare("SELECT status, attempts, next_attempt_at FROM notification_outbox").first())
      .toMatchObject({ status: "FAILED", attempts: 2, next_attempt_at: null });
  });

  it("caps retry delay", () => {
    expect(retryDelaySeconds(1)).toBe(30);
    expect(retryDelaySeconds(2)).toBe(60);
    expect(retryDelaySeconds(99)).toBe(1_800);
  });
});
