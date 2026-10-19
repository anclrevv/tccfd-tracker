-- Generic latest-only snapshots for sources whose rows lack verified
-- cross-polling identity. These rows never enter cases or case_events.
CREATE TABLE live_case_snapshots (
  source_id TEXT PRIMARY KEY,
  snapshot_version TEXT NOT NULL,
  observed_at TEXT NOT NULL,
  received_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  row_count INTEGER NOT NULL CHECK (row_count BETWEEN 0 AND 200),
  validated_rows_json TEXT NOT NULL,
  rows_sha256 TEXT NOT NULL
);
CREATE INDEX idx_live_case_snapshots_expiry ON live_case_snapshots(expires_at);
