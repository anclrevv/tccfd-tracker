-- Additive collector metadata only. Raw response bodies are never persisted.
CREATE TABLE collector_nonces (
  collector_id TEXT NOT NULL,
  nonce TEXT NOT NULL,
  received_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  PRIMARY KEY (collector_id, nonce)
);
CREATE INDEX idx_collector_nonces_expires ON collector_nonces(expires_at);

CREATE TABLE collector_observations (
  observation_key TEXT PRIMARY KEY,
  collector_id TEXT NOT NULL,
  source_id TEXT NOT NULL,
  fetched_at TEXT NOT NULL,
  received_at TEXT NOT NULL,
  body_sha256 TEXT NOT NULL,
  body_bytes INTEGER NOT NULL,
  parser_version TEXT,
  status TEXT NOT NULL CHECK(status IN ('PROCESSING', 'COMPLETED', 'FAILED')),
  owner_token TEXT NOT NULL,
  row_count INTEGER,
  error_type TEXT,
  completed_at TEXT
);
CREATE INDEX idx_collector_observations_source_received
  ON collector_observations(source_id, received_at DESC);
CREATE INDEX idx_collector_observations_source_order
  ON collector_observations(source_id, status, fetched_at DESC);

CREATE TABLE collector_status (
  collector_id TEXT NOT NULL,
  source_id TEXT NOT NULL,
  last_seen_at TEXT NOT NULL,
  last_kind TEXT NOT NULL CHECK(last_kind IN ('HEARTBEAT', 'FETCH_FAILURE')),
  last_fetch_error TEXT,
  PRIMARY KEY (collector_id, source_id)
);
