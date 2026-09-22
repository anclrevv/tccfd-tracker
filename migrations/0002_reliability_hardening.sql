ALTER TABLE case_events ADD COLUMN event_key TEXT;

CREATE UNIQUE INDEX idx_case_events_event_key
  ON case_events(event_key)
  WHERE event_key IS NOT NULL;

ALTER TABLE notification_outbox ADD COLUMN work_key TEXT;
ALTER TABLE notification_outbox ADD COLUMN event_count INTEGER NOT NULL DEFAULT 0 CHECK (event_count >= 0);
ALTER TABLE notification_outbox ADD COLUMN requeued_count INTEGER NOT NULL DEFAULT 0 CHECK (requeued_count >= 0);
ALTER TABLE notification_outbox ADD COLUMN last_requeued_at TEXT;
ALTER TABLE notification_outbox ADD COLUMN lease_owner TEXT;

CREATE INDEX idx_notification_outbox_case_order
  ON notification_outbox(case_id, status, id);

CREATE UNIQUE INDEX idx_notification_outbox_work_key
  ON notification_outbox(work_key)
  WHERE work_key IS NOT NULL;

CREATE TABLE notification_outbox_events (
  outbox_id INTEGER NOT NULL,
  case_event_id INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (outbox_id, case_event_id),
  FOREIGN KEY (outbox_id) REFERENCES notification_outbox(id) ON DELETE CASCADE,
  FOREIGN KEY (case_event_id) REFERENCES case_events(id) ON DELETE CASCADE
);

CREATE INDEX idx_notification_outbox_events_event
  ON notification_outbox_events(case_event_id, outbox_id);

CREATE TABLE notification_outbox_manual_retries (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  outbox_id INTEGER NOT NULL,
  previous_attempts INTEGER NOT NULL,
  previous_error TEXT,
  requeued_at TEXT NOT NULL,
  created_at TEXT NOT NULL,
  FOREIGN KEY (outbox_id) REFERENCES notification_outbox(id) ON DELETE CASCADE
);

CREATE INDEX idx_notification_outbox_manual_retries_outbox
  ON notification_outbox_manual_retries(outbox_id, requeued_at DESC);

CREATE TABLE crawler_leases (
  name TEXT PRIMARY KEY,
  owner_token TEXT NOT NULL,
  acquired_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

ALTER TABLE crawler_runs ADD COLUMN outcome TEXT NOT NULL DEFAULT 'FAILED'
  CHECK (outcome IN ('RUNNING', 'COMPLETED', 'FAILED', 'SKIPPED'));
ALTER TABLE crawler_runs ADD COLUMN skipped_reason TEXT;
ALTER TABLE crawler_runs ADD COLUMN error_type TEXT;
ALTER TABLE crawler_runs ADD COLUMN duration_ms INTEGER CHECK (duration_ms IS NULL OR duration_ms >= 0);

UPDATE crawler_runs SET outcome = 'COMPLETED' WHERE success = 1;

-- Keep existing primary links; unknown v1 links cannot be reconstructed reliably.
INSERT INTO notification_outbox_events (outbox_id, case_event_id, created_at)
SELECT id, case_event_id, created_at FROM notification_outbox WHERE case_event_id IS NOT NULL;
UPDATE notification_outbox SET event_count = 1 WHERE case_event_id IS NOT NULL;
