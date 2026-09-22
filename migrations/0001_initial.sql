PRAGMA foreign_keys = ON;

CREATE TABLE cases (
  id TEXT PRIMARY KEY,
  source_key TEXT NOT NULL UNIQUE,
  source_case_id TEXT,
  accepted_at TEXT NOT NULL,
  case_class TEXT NOT NULL,
  case_type TEXT,
  district TEXT,
  location_raw TEXT,
  location_normalized TEXT,
  dispatch_units_json TEXT NOT NULL DEFAULT '[]',
  raw_status TEXT,
  normalized_status TEXT NOT NULL,
  listing_state TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (listing_state IN ('ACTIVE', 'NOT_LISTED')),
  missing_streak INTEGER NOT NULL DEFAULT 0 CHECK (missing_streak >= 0),
  first_seen_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL,
  completed_at TEXT,
  telegram_chat_id TEXT,
  telegram_message_id TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE case_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  case_id TEXT NOT NULL,
  event_type TEXT NOT NULL,
  old_value TEXT,
  new_value TEXT,
  observed_at TEXT NOT NULL,
  raw_snapshot_json TEXT,
  created_at TEXT NOT NULL,
  FOREIGN KEY (case_id) REFERENCES cases(id) ON DELETE CASCADE
);

CREATE TABLE notification_outbox (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  case_id TEXT NOT NULL,
  case_event_id INTEGER,
  action TEXT NOT NULL CHECK (action IN ('SEND', 'EDIT')),
  payload_json TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('PENDING', 'PROCESSING', 'SENT', 'FAILED')),
  attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  next_attempt_at TEXT,
  last_error TEXT,
  created_at TEXT NOT NULL,
  sent_at TEXT,
  FOREIGN KEY (case_id) REFERENCES cases(id) ON DELETE CASCADE,
  FOREIGN KEY (case_event_id) REFERENCES case_events(id) ON DELETE SET NULL
);

CREATE TABLE crawler_runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  started_at TEXT NOT NULL,
  finished_at TEXT,
  success INTEGER NOT NULL DEFAULT 0 CHECK (success IN (0, 1)),
  http_status INTEGER,
  page_count INTEGER,
  row_count INTEGER,
  ems_count INTEGER,
  new_cases INTEGER,
  updated_cases INTEGER,
  source_last_modified_at TEXT,
  parser_version TEXT,
  error_message TEXT,
  created_at TEXT NOT NULL
);

CREATE INDEX idx_cases_accepted_at ON cases(accepted_at DESC);
CREATE INDEX idx_cases_normalized_status ON cases(normalized_status);
CREATE INDEX idx_cases_district_accepted_at ON cases(district, accepted_at DESC);
CREATE INDEX idx_cases_listing_accepted_at ON cases(listing_state, accepted_at DESC);
CREATE INDEX idx_case_events_case_observed_at ON case_events(case_id, observed_at DESC);
CREATE INDEX idx_notification_outbox_status_next_attempt ON notification_outbox(status, next_attempt_at, id);
CREATE INDEX idx_crawler_runs_started_at ON crawler_runs(started_at DESC);
