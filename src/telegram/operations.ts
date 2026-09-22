export interface FailedOutboxItem {
  id: number;
  case_id: string;
  action: "SEND" | "EDIT";
  attempts: number;
  last_error: string | null;
  created_at: string;
}

export interface RequeueFailedOutboxResult {
  id: number;
  caseId: string;
  action: "SEND" | "EDIT";
  previousAttempts: number;
  requeuedAt: string;
}

interface FailedOutboxRow {
  id: number;
  case_id: string;
  action: "SEND" | "EDIT";
  attempts: number;
  last_error: string | null;
  created_at: string;
  telegram_chat_id: string | null;
  telegram_message_id: string | null;
}

function boundedLimit(limit: number): number {
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
    throw new Error("FAILED outbox list limit must be an integer from 1 to 100");
  }
  return limit;
}

function redactError(message: string | null): string | null {
  return message?.replace(/bot\d+:[A-Za-z0-9_-]+/gu, "bot[REDACTED]") ?? null;
}

export async function listFailedOutbox(db: D1Database, limit = 50): Promise<FailedOutboxItem[]> {
  const rows = await db.prepare(`
    SELECT id, case_id, action, attempts, last_error, created_at
    FROM notification_outbox
    WHERE status = 'FAILED'
    ORDER BY id ASC
    LIMIT ?
  `).bind(boundedLimit(limit)).all<Omit<FailedOutboxRow, "telegram_chat_id" | "telegram_message_id">>();
  return rows.results.map((row) => ({
    id: row.id,
    case_id: row.case_id,
    action: row.action,
    attempts: row.attempts,
    last_error: redactError(row.last_error),
    created_at: row.created_at,
  }));
}

export async function requeueFailedOutbox(
  db: D1Database,
  id: number,
  now = new Date(),
): Promise<RequeueFailedOutboxResult> {
  if (!Number.isSafeInteger(id) || id < 1) throw new Error("Outbox id must be a positive integer");
  const row = await db.prepare(`
    SELECT o.id, o.case_id, o.action, o.attempts, o.last_error, o.created_at,
      c.telegram_chat_id, c.telegram_message_id
    FROM notification_outbox o
    JOIN cases c ON c.id = o.case_id
    WHERE o.id = ? AND o.status = 'FAILED'
  `).bind(id).first<FailedOutboxRow>();
  if (!row) throw new Error(`FAILED outbox ${id} does not exist`);
  if (row.action === "EDIT" && (!row.telegram_chat_id || !row.telegram_message_id)) {
    throw new Error(`FAILED EDIT outbox ${id} has no Telegram message reference`);
  }
  if (row.action === "SEND" && (row.telegram_chat_id || row.telegram_message_id)) {
    throw new Error(`FAILED SEND outbox ${id} already has a Telegram message reference`);
  }
  const workKey = `${row.action.toLowerCase()}:${row.case_id}`;
  const conflict = await db.prepare(`
    SELECT id FROM notification_outbox WHERE work_key = ? AND id != ? LIMIT 1
  `).bind(workKey, id).first<{ id: number }>();
  if (conflict) throw new Error(`Outbox ${id} conflicts with active work ${conflict.id}`);

  const at = now.toISOString();
  const results = await db.batch([
    db.prepare(`
      INSERT INTO notification_outbox_manual_retries (
        outbox_id, previous_attempts, previous_error, requeued_at, created_at
      )
      SELECT id, attempts, last_error, ?, ?
      FROM notification_outbox WHERE id = ? AND status = 'FAILED'
    `).bind(at, at, id),
    db.prepare(`
      UPDATE notification_outbox SET
        status = 'PENDING', attempts = 0, next_attempt_at = ?, last_error = NULL,
        lease_owner = NULL, work_key = ?, requeued_count = requeued_count + 1,
        last_requeued_at = ?
      WHERE id = ? AND status = 'FAILED'
    `).bind(at, workKey, at, id),
  ]);
  if ((results[1]?.meta.changes ?? 0) !== 1) {
    throw new Error(`FAILED outbox ${id} was already requeued`);
  }
  return { id, caseId: row.case_id, action: row.action, previousAttempts: row.attempts, requeuedAt: at };
}
