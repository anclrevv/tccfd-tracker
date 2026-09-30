-- Prepare case and crawler records for multiple independently reconciled
-- municipal sources. Existing rows remain attributed to the only verified
-- source; adding a new source still requires its own reviewed parser.
ALTER TABLE cases ADD COLUMN source_id TEXT NOT NULL DEFAULT 'taichung-fire';
ALTER TABLE cases ADD COLUMN jurisdiction_code TEXT NOT NULL DEFAULT 'TXG';

ALTER TABLE crawler_runs ADD COLUMN source_id TEXT NOT NULL DEFAULT 'taichung-fire';

CREATE INDEX idx_cases_source_listing_accepted_at
  ON cases(source_id, listing_state, accepted_at DESC);

CREATE INDEX idx_cases_source_identity_candidate
  ON cases(source_id, source_case_id, accepted_at, case_class, case_type);

CREATE INDEX idx_crawler_runs_source_success_id
  ON crawler_runs(source_id, success, id DESC);
