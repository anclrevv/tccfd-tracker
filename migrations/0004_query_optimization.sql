-- Keep the once-per-minute maintenance paths off full table scans.
CREATE INDEX IF NOT EXISTS idx_crawler_runs_outcome_started_at
  ON crawler_runs(outcome, started_at);

CREATE INDEX IF NOT EXISTS idx_crawler_runs_success_id
  ON crawler_runs(success, id DESC);

CREATE INDEX IF NOT EXISTS idx_cases_active_status_accepted_at
  ON cases(listing_state, normalized_status, accepted_at DESC);

CREATE INDEX IF NOT EXISTS idx_cases_synthetic_candidate
  ON cases(source_case_id, accepted_at, case_class, case_type);
