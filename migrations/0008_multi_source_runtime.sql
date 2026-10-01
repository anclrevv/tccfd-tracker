-- Record the concrete adapter used for each crawl and support the source and
-- jurisdiction-scoped reads used by the nationwide API/dashboard.
ALTER TABLE crawler_runs ADD COLUMN adapter_id TEXT;
ALTER TABLE geocode_cache ADD COLUMN source_id TEXT NOT NULL DEFAULT 'taichung-fire';

CREATE INDEX IF NOT EXISTS idx_cases_source_accepted_at
  ON cases(source_id, accepted_at DESC);

CREATE INDEX IF NOT EXISTS idx_cases_jurisdiction_accepted_at
  ON cases(jurisdiction_code, accepted_at DESC);

CREATE INDEX IF NOT EXISTS idx_crawler_runs_source_outcome_started
  ON crawler_runs(source_id, outcome, started_at DESC);

CREATE INDEX IF NOT EXISTS idx_geocode_cache_source_status
  ON geocode_cache(source_id, status, updated_at);
