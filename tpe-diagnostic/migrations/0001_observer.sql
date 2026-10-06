-- Dedicated diagnostic database. Never bind this database to tcfd-tracker.
CREATE TABLE observations (
  id TEXT PRIMARY KEY,
  fetched_at TEXT NOT NULL,
  outcome TEXT NOT NULL,
  http_status INTEGER,
  content_type TEXT,
  response_sha256 TEXT,
  body_bytes INTEGER,
  total INTEGER,
  row_count INTEGER,
  top_keys_json TEXT,
  row_keys_json TEXT,
  schema_fingerprint TEXT,
  rows_json TEXT,
  error_code TEXT
);
CREATE INDEX idx_observations_time ON observations(fetched_at DESC);

CREATE TABLE diagnostic_signals (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  observation_id TEXT NOT NULL REFERENCES observations(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  candidate TEXT,
  details_json TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX idx_signals_kind_time ON diagnostic_signals(kind, created_at DESC);

-- Candidate state is evidence for diagnostic reappearance only; it is not a case table.
CREATE TABLE candidate_state (
  candidate TEXT PRIMARY KEY,
  first_seen_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL,
  last_absent_at TEXT,
  last_status TEXT NOT NULL
);

CREATE TABLE observer_slots (
  slot TEXT PRIMARY KEY,
  claimed_at TEXT NOT NULL
);

-- A bounded, longer-lived copy of decisive evidence; no precise csPlace/coordinates.
CREATE TABLE pinned_evidence (
  kind TEXT NOT NULL,
  candidate TEXT NOT NULL,
  first_seen_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL,
  occurrences INTEGER NOT NULL DEFAULT 1,
  sanitized_json TEXT NOT NULL,
  PRIMARY KEY (kind, candidate)
);
