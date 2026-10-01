import {
  OUTBOX_BATCH_SIZE,
  OUTBOX_LEASE_SECONDS,
  OUTBOX_MAX_BATCH_SIZE,
  TELEGRAM_BACKOFF_BASE_SECONDS,
  TELEGRAM_BACKOFF_MAX_SECONDS,
} from "../config";
import { TelegramClient, TelegramApiError, type FetchFunction } from "./client";
import { formatCaseMessage } from "./formatter";

interface OutboxRow {
  id: number;
  case_id: string;
  action: "SEND" | "EDIT";
  payload_json: string;
  status: "PENDING" | "PROCESSING";
  attempts: number;
  lease_owner: string | null;
}

interface TelegramCaseRow {
  id: string;
  source_id: string;
  jurisdiction_code: string;
  accepted_at: string;
  case_class: string;
  case_type: string | null;
  location_raw: string | null;
  dispatch_units_json: string;
  raw_status: string | null;
  listing_state: "ACTIVE" | "NOT_LISTED";
  updated_at: string;
  telegram_chat_id: string | null;
  telegram_message_id: string | null;
}

export interface ProcessOutboxOptions {
  botToken: string;
  channelId: string;
  maxAttempts: number;
  now?: Date;
  batchSize?: number;
  fetchFunction?: FetchFunction;
}

export interface ProcessOutboxResult {
  processed: number;
  sent: number;
  retried: number;
  failed: number;
  deferred: number;
  leaseLost: number;
}

function addSeconds(date: Date, seconds: number): string {
  return new Date(date.getTime() + seconds * 1_000).toISOString();
}

export function retryDelaySeconds(attempt: number): number {
  return Math.min(TELEGRAM_BACKOFF_MAX_SECONDS, TELEGRAM_BACKOFF_BASE_SECONDS * 2 ** Math.max(0, attempt - 1));
}

function safeError(error: unknown): string {
  return (error instanceof Error ? error.message : "Unknown Telegram outbox error")
    .replace(/bot\d+:[A-Za-z0-9_-]+/gu, "bot[REDACTED]")
    .slice(0, 1_000);
}

function parseUnits(json: string): string[] {
  try {
    const value: unknown = JSON.parse(json);
    if (Array.isArray(value) && value.every((unit) => typeof unit === "string")) return value;
  } catch {
    // Handled below as a permanent processing error.
  }
  throw new Error("Stored dispatch_units_json is invalid");
}

async function claimOutboxRow(
  db: D1Database,
  row: OutboxRow,
  nowIso: string,
  leaseUntil: string,
  ownerToken: string,
): Promise<OutboxRow | null> {
  return db.prepare(`
    UPDATE notification_outbox
    SET status = 'PROCESSING', next_attempt_at = ?, work_key = NULL, lease_owner = ?
    WHERE id = ?
      AND status = ?
      AND (next_attempt_at IS NULL OR next_attempt_at <= ?)
    RETURNING id, case_id, action, payload_json, status, attempts, lease_owner
  `).bind(leaseUntil, ownerToken, row.id, row.status, nowIso).first<OutboxRow>();
}

async function deferEditWaitingForSend(
  db: D1Database,
  row: OutboxRow,
  ownerToken: string,
  now: Date,
): Promise<boolean> {
  const pendingSend = await db.prepare(`
    SELECT id, status FROM notification_outbox
    WHERE case_id = ? AND action = 'SEND' AND status != 'SENT' AND id < ?
    LIMIT 1
  `).bind(row.case_id, row.id).first<{ id: number; status: string }>();
  if (!pendingSend) return false;
  const deferred = await db.prepare(`
    UPDATE notification_outbox
    SET status = 'PENDING', next_attempt_at = ?, last_error = ?, lease_owner = NULL
    WHERE id = ? AND status = 'PROCESSING' AND lease_owner = ?
  `).bind(
    addSeconds(now, TELEGRAM_BACKOFF_BASE_SECONDS),
    pendingSend.status === "FAILED" ? "Waiting for failed SEND to be manually requeued" : "Waiting for SEND notification",
    row.id,
    ownerToken,
  ).run();
  if ((deferred.meta.changes ?? 0) !== 1) return false;
  await db.prepare(`
    UPDATE OR IGNORE notification_outbox SET work_key = ?
    WHERE id = ? AND status = 'PENDING' AND work_key IS NULL
  `).bind(`edit:${row.case_id}`, row.id).run();
  return true;
}

async function beginAttempt(db: D1Database, rowId: number, ownerToken: string): Promise<number | null> {
  const claimed = await db.prepare(`
    UPDATE notification_outbox SET attempts = attempts + 1
    WHERE id = ? AND status = 'PROCESSING' AND lease_owner = ?
    RETURNING attempts
  `).bind(rowId, ownerToken).first<{ attempts: number }>();
  return claimed?.attempts ?? null;
}

async function recordFailure(
  db: D1Database,
  row: OutboxRow,
  ownerToken: string,
  attempts: number,
  error: unknown,
  now: Date,
  maxAttempts: number,
): Promise<"retried" | "failed" | null> {
  const terminal = attempts >= maxAttempts;
  const updated = await db.prepare(`
    UPDATE notification_outbox SET
      status = ?, attempts = ?, next_attempt_at = ?, last_error = ?, lease_owner = NULL
    WHERE id = ? AND status = 'PROCESSING' AND lease_owner = ?
  `).bind(
    terminal ? "FAILED" : "PENDING",
    attempts,
    terminal ? null : addSeconds(now, retryDelaySeconds(attempts)),
    safeError(error),
    row.id,
    ownerToken,
  ).run();
  if ((updated.meta.changes ?? 0) !== 1) return null;
  if (!terminal) {
    await db.prepare(`
      UPDATE OR IGNORE notification_outbox SET work_key = ?
      WHERE id = ? AND status = 'PENDING' AND work_key IS NULL
    `).bind(`${row.action.toLowerCase()}:${row.case_id}`, row.id).run();
  }
  return terminal ? "failed" : "retried";
}

export async function processNotificationOutbox(
  db: D1Database,
  options: ProcessOutboxOptions,
): Promise<ProcessOutboxResult> {
  const now = options.now ?? new Date();
  const nowIso = now.toISOString();
  const batchSize = Math.min(Math.max(options.batchSize ?? OUTBOX_BATCH_SIZE, 1), OUTBOX_MAX_BATCH_SIZE);
  const rows = await db.prepare(`
    SELECT id, case_id, action, payload_json, status, attempts, lease_owner
    FROM notification_outbox
    WHERE status IN ('PENDING', 'PROCESSING')
      AND (next_attempt_at IS NULL OR next_attempt_at <= ?)
    ORDER BY id ASC
    LIMIT ?
  `).bind(nowIso, batchSize).all<OutboxRow>();
  const client = new TelegramClient(options.botToken, options.fetchFunction);
  const result: ProcessOutboxResult = {
    processed: 0, sent: 0, retried: 0, failed: 0, deferred: 0, leaseLost: 0,
  };

  for (const row of rows.results) {
    const claimTime = options.now ?? new Date();
    const claimNowIso = claimTime.toISOString();
    const ownerToken = crypto.randomUUID();
    const claimed = await claimOutboxRow(
      db,
      row,
      claimNowIso,
      addSeconds(claimTime, OUTBOX_LEASE_SECONDS),
      ownerToken,
    );
    if (!claimed) continue;
    result.processed += 1;
    let attempts: number | null = null;
    try {
      const payload: unknown = JSON.parse(claimed.payload_json);
      if (
        typeof payload !== "object" || payload === null || !("caseId" in payload) ||
        typeof payload.caseId !== "string" || payload.caseId !== claimed.case_id
      ) {
        throw new Error("Invalid outbox payload");
      }
      const caseRow = await db.prepare(`
        SELECT id, source_id, jurisdiction_code, accepted_at, case_class, case_type, location_raw, dispatch_units_json,
          raw_status, listing_state, updated_at, telegram_chat_id, telegram_message_id
        FROM cases WHERE id = ?
      `).bind(claimed.case_id).first<TelegramCaseRow>();
      if (!caseRow) throw new Error("Outbox case no longer exists");

      if (claimed.action === "EDIT" && (!caseRow.telegram_chat_id || !caseRow.telegram_message_id)) {
        if (await deferEditWaitingForSend(db, claimed, ownerToken, claimTime)) {
          result.deferred += 1;
          continue;
        }
        throw new Error("Cannot EDIT before Telegram message identifiers exist");
      }

      attempts = await beginAttempt(db, claimed.id, ownerToken);
      if (attempts === null) {
        result.leaseLost += 1;
        continue;
      }
      const message = formatCaseMessage({
        sourceId: caseRow.source_id,
        jurisdictionCode: caseRow.jurisdiction_code,
        acceptedAt: caseRow.accepted_at,
        caseClass: caseRow.case_class,
        caseType: caseRow.case_type,
        location: caseRow.location_raw,
        dispatchUnits: parseUnits(caseRow.dispatch_units_json),
        rawStatus: caseRow.raw_status,
        listingState: caseRow.listing_state,
        updatedAt: caseRow.updated_at,
      });

      if (claimed.action === "SEND") {
        const sent = await client.sendMessage(options.channelId, message);
        const completion = await db.batch([
          db.prepare(`
            UPDATE cases SET telegram_chat_id = ?, telegram_message_id = ?
            WHERE id = ? AND EXISTS (
              SELECT 1 FROM notification_outbox
              WHERE id = ? AND status = 'PROCESSING' AND lease_owner = ?
            )
          `).bind(sent.chatId, sent.messageId, claimed.case_id, claimed.id, ownerToken),
          db.prepare(`
            UPDATE notification_outbox
            SET status = 'SENT', sent_at = ?, next_attempt_at = NULL, last_error = NULL,
              lease_owner = NULL, work_key = NULL
            WHERE id = ? AND status = 'PROCESSING' AND lease_owner = ?
          `).bind(claimNowIso, claimed.id, ownerToken),
        ]);
        if ((completion[1]?.meta.changes ?? 0) !== 1) {
          result.leaseLost += 1;
          continue;
        }
      } else {
        try {
          await client.editMessageText(caseRow.telegram_chat_id!, caseRow.telegram_message_id!, message);
        } catch (error) {
          if (!(error instanceof TelegramApiError) || !error.message.toLowerCase().includes("message is not modified")) {
            throw error;
          }
        }
        const completion = await db.prepare(`
          UPDATE notification_outbox
          SET status = 'SENT', sent_at = ?, next_attempt_at = NULL, last_error = NULL,
            lease_owner = NULL, work_key = NULL
          WHERE id = ? AND status = 'PROCESSING' AND lease_owner = ?
        `).bind(claimNowIso, claimed.id, ownerToken).run();
        if ((completion.meta.changes ?? 0) !== 1) {
          result.leaseLost += 1;
          continue;
        }
      }
      result.sent += 1;
    } catch (error) {
      attempts ??= await beginAttempt(db, claimed.id, ownerToken);
      if (attempts === null) {
        result.leaseLost += 1;
        continue;
      }
      const outcome = await recordFailure(
        db,
        claimed,
        ownerToken,
        attempts,
        error,
        claimTime,
        options.maxAttempts,
      );
      if (outcome === null) result.leaseLost += 1;
      else result[outcome] += 1;
    }
  }
  return result;
}
