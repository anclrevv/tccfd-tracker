-- Immutable, source-scoped versions of complete LIVE_UNRESOLVED listings.
-- A version is an official-list observation, never a permanent case identity.
CREATE TABLE live_case_snapshot_history (
  source_id TEXT NOT NULL,
  snapshot_version TEXT NOT NULL,
  observed_at TEXT NOT NULL,
  received_at TEXT NOT NULL,
  row_count INTEGER NOT NULL CHECK (row_count BETWEEN 0 AND 200),
  validated_rows_json TEXT NOT NULL,
  rows_sha256 TEXT NOT NULL,
  PRIMARY KEY (source_id, snapshot_version)
);
CREATE INDEX idx_live_case_history_source_time
  ON live_case_snapshot_history(source_id, observed_at DESC);
