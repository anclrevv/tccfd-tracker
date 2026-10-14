-- TWFET operations extensions.  This migration is additive-only: it does not
-- touch cases, case_events, crawler_runs, source identity, or reconciliation.
-- Rollback means disabling the writers or returning to a compatible Worker;
-- do not drop these tables during an incident.

-- Aggregate, sanitized pre-dedup telemetry.  It deliberately has no source
-- keys, case IDs, raw payloads, locations, or official identifiers.
CREATE TABLE identity_collision_telemetry (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  source_id TEXT NOT NULL,
  snapshot_id TEXT NOT NULL,
  recorded_at TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('OK', 'PARTIAL', 'FAILED', 'DISABLED')),
  candidates_seen INTEGER NOT NULL CHECK (candidates_seen >= 0),
  candidates_analyzed INTEGER NOT NULL CHECK (candidates_analyzed >= 0),
  input_rejected INTEGER NOT NULL CHECK (input_rejected >= 0),
  input_truncated INTEGER NOT NULL CHECK (input_truncated IN (0, 1)),
  duplicate_source_key_groups INTEGER NOT NULL CHECK (duplicate_source_key_groups >= 0),
  duplicate_source_key_candidates INTEGER NOT NULL CHECK (duplicate_source_key_candidates >= 0),
  exact_duplicate_pairs INTEGER NOT NULL CHECK (exact_duplicate_pairs >= 0),
  same_key_different_content_pairs INTEGER NOT NULL CHECK (same_key_different_content_pairs >= 0),
  cross_page_overlap_pairs INTEGER NOT NULL CHECK (cross_page_overlap_pairs >= 0),
  identity_ambiguity_groups INTEGER NOT NULL CHECK (identity_ambiguity_groups >= 0),
  potential_false_merge_groups INTEGER NOT NULL CHECK (potential_false_merge_groups >= 0),
  potential_false_split_pairs INTEGER NOT NULL CHECK (potential_false_split_pairs >= 0),
  finding_counts_json TEXT NOT NULL,
  error_codes_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE (source_id, snapshot_id)
);
CREATE INDEX idx_identity_collision_telemetry_source_recorded
  ON identity_collision_telemetry(source_id, recorded_at DESC);

-- Separate from the existing case Telegram outbox.  These rows are delivery
-- metadata for operational monitoring alerts only.
CREATE TABLE ops_alert_delivery_state (
  dedupe_key TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  source_id TEXT,
  state TEXT NOT NULL CHECK (state IN ('ACTIVE', 'RECOVERED')),
  severity TEXT NOT NULL,
  summary TEXT NOT NULL,
  first_seen_at TEXT NOT NULL,
  last_observed_at TEXT NOT NULL,
  last_delivered_at TEXT,
  baseline_established INTEGER NOT NULL DEFAULT 0 CHECK (baseline_established IN (0, 1)),
  occurrence_count INTEGER NOT NULL DEFAULT 1 CHECK (occurrence_count >= 1),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX idx_ops_alert_delivery_state_status
  ON ops_alert_delivery_state(state, updated_at DESC);

CREATE TABLE ops_alert_delivery_outbox (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  idempotency_key TEXT NOT NULL UNIQUE,
  dedupe_key TEXT NOT NULL,
  kind TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('ACTIVE', 'RECOVERED')),
  severity TEXT NOT NULL,
  source_id TEXT,
  summary TEXT NOT NULL,
  observed_at TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('PENDING', 'PROCESSING', 'SENT', 'FAILED')),
  attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  next_attempt_at TEXT,
  lease_owner TEXT,
  lease_until TEXT,
  last_error TEXT,
  delivered_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX idx_ops_alert_delivery_outbox_due
  ON ops_alert_delivery_outbox(status, next_attempt_at, id);
CREATE INDEX idx_ops_alert_delivery_outbox_lease
  ON ops_alert_delivery_outbox(status, lease_until, id);

-- This one-row marker makes the initial delivery enablement a durable
-- baseline, preventing pre-existing ACTIVE alerts from being sent as new.
CREATE TABLE ops_alert_delivery_bootstrap (
  singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
  initialized_at TEXT NOT NULL
);
