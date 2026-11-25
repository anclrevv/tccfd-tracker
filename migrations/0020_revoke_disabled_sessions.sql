-- A previously disabled mapping may have retained unexpired sessions.
DELETE FROM fd_central_archive_sessions
WHERE central_user_id IN (SELECT central_user_id FROM fd_archive_users WHERE active = 0);

CREATE INDEX fd_central_archive_sessions_user ON fd_central_archive_sessions(central_user_id);

-- SQLite runs the trigger in the same statement transaction as the update.
CREATE TRIGGER fd_archive_revoke_on_disable
AFTER UPDATE OF active ON fd_archive_users
WHEN OLD.active = 1 AND NEW.active = 0
BEGIN
  DELETE FROM fd_central_archive_sessions WHERE central_user_id = NEW.central_user_id;
END;
