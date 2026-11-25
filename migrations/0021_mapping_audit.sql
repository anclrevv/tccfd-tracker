-- Candidate only. Operator authentication must be provided by a reviewed caller.
CREATE TABLE fd_mapping_audit (
  id TEXT PRIMARY KEY NOT NULL,
  created_at INTEGER NOT NULL,
  actor_id TEXT NOT NULL,
  central_user_id TEXT NOT NULL,
  action TEXT NOT NULL CHECK(action IN ('add','disable','enable'))
);
