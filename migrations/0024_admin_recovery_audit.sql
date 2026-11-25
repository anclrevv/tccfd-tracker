CREATE TABLE fd_admin_audit_next (
  id TEXT PRIMARY KEY NOT NULL, created_at INTEGER NOT NULL,
  actor_id TEXT NOT NULL, central_user_id TEXT NOT NULL,
  action TEXT NOT NULL CHECK(action IN ('bootstrap','grant','revoke','recover'))
);
INSERT INTO fd_admin_audit_next SELECT id,created_at,actor_id,central_user_id,action FROM fd_admin_audit;
DROP TABLE fd_admin_audit;
ALTER TABLE fd_admin_audit_next RENAME TO fd_admin_audit;
