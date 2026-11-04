-- Isolated, short-lived archive login state. No case or collector tables change.
CREATE TABLE archive_login_sessions (
  token_hash TEXT PRIMARY KEY,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX idx_archive_login_sessions_expiry ON archive_login_sessions(expires_at);

CREATE TABLE archive_login_attempts (
  attempt_key TEXT NOT NULL,
  window_id INTEGER NOT NULL,
  attempt_count INTEGER NOT NULL CHECK (attempt_count > 0),
  PRIMARY KEY (attempt_key, window_id)
);
CREATE INDEX idx_archive_login_attempts_window ON archive_login_attempts(window_id);
