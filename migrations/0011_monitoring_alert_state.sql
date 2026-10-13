-- Isolated monitoring state only. This migration does not alter cases,
-- case_events, crawler_runs, collector tables, or reconciliation data.
--
-- Rollback assessment: all monitoring tables are additive and have no dependencies from
-- production ingestion. A rollback should first stop the monitoring writer,
-- export all five monitoring tables if their history is needed, then drop only the
-- monitoring_* tables in a separately
-- reviewed migration. Never roll this back by editing an applied migration.
CREATE TABLE monitoring_alert_state (
  dedupe_key TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  source_id TEXT,
  state TEXT NOT NULL CHECK (state IN ('ACTIVE', 'RECOVERED')),
  severity TEXT NOT NULL CHECK (severity IN ('INFO', 'WARNING', 'CRITICAL', 'RECOVERED')),
  summary TEXT NOT NULL,
  outage INTEGER NOT NULL CHECK (outage IN (0, 1)),
  quality_warning INTEGER NOT NULL CHECK (quality_warning IN (0, 1)),
  first_seen_at TEXT NOT NULL,
  last_observed_at TEXT NOT NULL,
  last_notification_eligible INTEGER NOT NULL DEFAULT 0 CHECK (last_notification_eligible IN (0, 1)),
  last_notification_at TEXT,
  occurrence_count INTEGER NOT NULL DEFAULT 1 CHECK (occurrence_count >= 0),
  recovery_at TEXT,
  reasons_json TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX idx_monitoring_alert_state_status
  ON monitoring_alert_state(state, updated_at DESC);
CREATE INDEX idx_monitoring_alert_state_source
  ON monitoring_alert_state(source_id, updated_at DESC);

CREATE TABLE monitoring_alert_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  dedupe_key TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('ACTIVE', 'RECOVERED')),
  severity TEXT NOT NULL CHECK (severity IN ('INFO', 'WARNING', 'CRITICAL', 'RECOVERED')),
  source_id TEXT,
  observed_at TEXT NOT NULL,
  recorded_at TEXT NOT NULL,
  notification_eligible INTEGER NOT NULL CHECK (notification_eligible IN (0, 1)),
  summary TEXT NOT NULL,
  reasons_json TEXT NOT NULL DEFAULT '[]',
  UNIQUE (dedupe_key, state, observed_at)
);
CREATE INDEX idx_monitoring_alert_events_key_time
  ON monitoring_alert_events(dedupe_key, observed_at DESC);
CREATE INDEX idx_monitoring_alert_events_recorded
  ON monitoring_alert_events(recorded_at DESC);

-- TAO canary data is metadata-only. It intentionally keeps the historical
-- proof of a safe natural multi-page observation separate from current page
-- health: a later single-page listing must not erase prior evidence.
CREATE TABLE monitoring_taoyuan_canary_state (
  source_id TEXT PRIMARY KEY,
  historical_status TEXT NOT NULL CHECK (historical_status IN ('UNCONFIRMED', 'CONFIRMED')),
  first_confirmed_at TEXT,
  first_confirmed_run_id INTEGER,
  first_confirmed_parser_version TEXT,
  first_confirmed_page_count INTEGER,
  first_confirmed_source_page_count INTEGER,
  first_confirmed_total_rows INTEGER,
  first_confirmed_listing_complete INTEGER,
  first_confirmed_duplicate_count INTEGER NOT NULL DEFAULT 0,
  first_confirmed_reconciliation_error_count INTEGER NOT NULL DEFAULT 0,
  current_status TEXT NOT NULL,
  current_observed_at TEXT,
  current_run_id INTEGER,
  current_parser_version TEXT,
  current_page_count INTEGER,
  current_source_page_count INTEGER,
  current_total_rows INTEGER,
  current_listing_complete INTEGER,
  current_duplicate_count INTEGER NOT NULL DEFAULT 0,
  current_reconciliation_error_count INTEGER NOT NULL DEFAULT 0,
  current_case_not_listed_count INTEGER,
  current_abnormal_case_not_listed INTEGER NOT NULL DEFAULT 0,
  last_evidence_key TEXT,
  updated_at TEXT NOT NULL
);

CREATE TABLE monitoring_taoyuan_canary_evidence (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  source_id TEXT NOT NULL,
  observation_key TEXT NOT NULL,
  observed_at TEXT NOT NULL,
  report_status TEXT NOT NULL,
  historical_confirmation INTEGER NOT NULL,
  current_status TEXT NOT NULL,
  crawler_run_id INTEGER,
  parser_version TEXT,
  page_count INTEGER,
  source_page_count INTEGER,
  total_rows INTEGER,
  listing_complete INTEGER,
  duplicate_count INTEGER NOT NULL,
  reconciliation_error_count INTEGER NOT NULL,
  case_not_listed_count INTEGER,
  abnormal_case_not_listed INTEGER NOT NULL,
  reasons_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE (source_id, observation_key)
);
CREATE INDEX idx_monitoring_tao_canary_evidence_observed
  ON monitoring_taoyuan_canary_evidence(source_id, observed_at DESC);

-- The monitor's own heartbeat is also isolated from ingestion. Error details
-- are deliberately bounded and sanitized by the runtime before persistence.
CREATE TABLE monitoring_runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  started_at TEXT NOT NULL,
  finished_at TEXT,
  status TEXT NOT NULL CHECK (status IN ('RUNNING', 'COMPLETED', 'FAILED')),
  source_count INTEGER NOT NULL DEFAULT 0 CHECK (source_count >= 0),
  active_alert_count INTEGER NOT NULL DEFAULT 0 CHECK (active_alert_count >= 0),
  recovered_alert_count INTEGER NOT NULL DEFAULT 0 CHECK (recovered_alert_count >= 0),
  error_type TEXT,
  error_message TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX idx_monitoring_runs_finished ON monitoring_runs(finished_at DESC);
