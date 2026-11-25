-- Local prototype only. Separate tables ensure legacy sessions cannot cross the boundary.
CREATE TABLE fd_archive_users (
  central_user_id TEXT PRIMARY KEY,
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0,1))
);
CREATE TABLE fd_central_archive_sessions (
  token_hash TEXT PRIMARY KEY,
  central_user_id TEXT NOT NULL REFERENCES fd_archive_users(central_user_id),
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX fd_central_archive_sessions_expiry ON fd_central_archive_sessions(expires_at);
