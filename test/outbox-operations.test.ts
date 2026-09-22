import { describe, expect, it } from "vitest";
import { env } from "cloudflare:workers";
import { reconcileCases } from "../src/cases/reconcile";
import type { CaseObservation } from "../src/crawler/types";
import { listFailedOutbox, requeueFailedOutbox } from "../src/telegram/operations";

const observation: CaseObservation = {
  acceptedAt: "2026-09-16T07:05:45.000Z",
  caseClass: "緊急救護",
  caseType: "急病",
  district: "豐原區",
  locationRaw: "豐原區中正路",
  locationNormalized: "豐原區中正路",
  dispatchUnits: ["第一分隊"],
  rawStatus: "已出動",
  normalizedStatus: "DISPATCHED",
  sourceCaseId: null,
};

async function failedSend(): Promise<number> {
  await reconcileCases(env.DB, [observation], "2026-09-16T07:06:00.000Z", { missingThreshold: 3 });
  await env.DB.prepare(`
    UPDATE notification_outbox
    SET status = 'FAILED', attempts = 5, last_error = 'https://api.telegram.org/bot123456:secret/sendMessage',
      work_key = NULL
  `).run();
  const row = await env.DB.prepare("SELECT id FROM notification_outbox").first<{ id: number }>();
  if (!row) throw new Error("outbox not seeded");
  return row.id;
}

describe("FAILED outbox operations", () => {
  it("lists only FAILED work with a redacted safe field set", async () => {
    const id = await failedSend();
    const rows = await listFailedOutbox(env.DB);
    expect(rows).toEqual([expect.objectContaining({
      id, case_id: expect.any(String), action: "SEND", attempts: 5,
      last_error: "https://api.telegram.org/bot[REDACTED]/sendMessage",
      created_at: "2026-09-16T07:06:00.000Z",
    })]);
    expect(JSON.stringify(rows)).not.toContain("secret");
  });

  it("requeues exactly one id, resets attempts, and preserves an audit row", async () => {
    const id = await failedSend();
    const result = await requeueFailedOutbox(env.DB, id, new Date("2026-09-16T08:00:00.000Z"));
    expect(result).toMatchObject({ id, action: "SEND", previousAttempts: 5 });
    expect(await env.DB.prepare(`
      SELECT status, attempts, next_attempt_at, last_error, requeued_count, work_key
      FROM notification_outbox WHERE id = ?
    `).bind(id).first()).toMatchObject({
      status: "PENDING", attempts: 0, next_attempt_at: "2026-09-16T08:00:00.000Z",
      last_error: null, requeued_count: 1, work_key: expect.stringMatching(/^send:/u),
    });
    expect(await env.DB.prepare(`
      SELECT outbox_id, previous_attempts, previous_error FROM notification_outbox_manual_retries
    `).first()).toMatchObject({ outbox_id: id, previous_attempts: 5, previous_error: expect.stringContaining("secret") });
    await expect(requeueFailedOutbox(env.DB, id)).rejects.toThrow(/does not exist/u);
  });

  it("refuses an EDIT without a saved Telegram message reference", async () => {
    const id = await failedSend();
    await env.DB.prepare("UPDATE notification_outbox SET action = 'EDIT' WHERE id = ?").bind(id).run();
    await expect(requeueFailedOutbox(env.DB, id)).rejects.toThrow(/no Telegram message reference/u);
    expect(await env.DB.prepare("SELECT status, attempts FROM notification_outbox WHERE id = ?")
      .bind(id).first()).toMatchObject({ status: "FAILED", attempts: 5 });
  });

  it("refuses a SEND that already has Telegram identifiers to reduce duplicate delivery risk", async () => {
    const id = await failedSend();
    await env.DB.prepare(`
      UPDATE cases SET telegram_chat_id = '-1001', telegram_message_id = '77'
    `).run();
    await expect(requeueFailedOutbox(env.DB, id)).rejects.toThrow(/already has/u);
  });
});
