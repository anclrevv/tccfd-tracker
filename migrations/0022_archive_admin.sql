-- Candidate only: site-specific administrators manage archive mappings.
CREATE TABLE fd_archive_admins (
  central_user_id TEXT PRIMARY KEY NOT NULL REFERENCES fd_archive_users(central_user_id),
  active INTEGER NOT NULL DEFAULT 1 CHECK(active IN (0,1))
);
CREATE TABLE fd_admin_audit (
  id TEXT PRIMARY KEY NOT NULL,
  created_at INTEGER NOT NULL,
  actor_id TEXT NOT NULL,
  central_user_id TEXT NOT NULL,
  action TEXT NOT NULL CHECK(action IN ('bootstrap'))
);
-- A disabled user's administrator privilege must not revive on re-enable.
CREATE TRIGGER fd_archive_admin_disable_on_user_disable
AFTER UPDATE OF active ON fd_archive_users
WHEN OLD.active = 1 AND NEW.active = 0
BEGIN
  UPDATE fd_archive_admins SET active=0 WHERE central_user_id=NEW.central_user_id;
END;
