-- Private shared annotations for authenticated archive users; no incident records are altered.
CREATE TABLE archive_case_notes (
  case_id TEXT PRIMARY KEY REFERENCES cases(id) ON DELETE CASCADE,
  note TEXT NOT NULL CHECK (length(note) <= 2000),
  revision INTEGER NOT NULL CHECK (revision > 0),
  updated_at TEXT NOT NULL
);
