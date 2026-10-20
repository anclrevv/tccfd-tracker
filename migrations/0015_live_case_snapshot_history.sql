-- Immutable, source-scoped versions of complete LIVE_UNRESOLVED listings.
-- Every successful observation gets a version. Identical list payloads share
-- a content-addressed blob, preserving observation times without JSON churn.
CREATE TABLE live_case_snapshot_contents (
  source_id TEXT NOT NULL,
  rows_sha256 TEXT NOT NULL,
  row_count INTEGER NOT NULL CHECK (row_count BETWEEN 0 AND 200),
  validated_rows_json TEXT NOT NULL,
  PRIMARY KEY (source_id, rows_sha256)
);
CREATE TABLE live_case_snapshot_history (
  source_id TEXT NOT NULL,
  snapshot_version TEXT NOT NULL,
  observed_at TEXT NOT NULL,
  received_at TEXT NOT NULL,
  row_count INTEGER NOT NULL CHECK (row_count BETWEEN 0 AND 200),
  rows_sha256 TEXT NOT NULL,
  PRIMARY KEY (source_id, snapshot_version),
  FOREIGN KEY (source_id, rows_sha256)
    REFERENCES live_case_snapshot_contents(source_id, rows_sha256)
);
CREATE INDEX idx_live_case_history_source_time
  ON live_case_snapshot_history(source_id, observed_at DESC);
