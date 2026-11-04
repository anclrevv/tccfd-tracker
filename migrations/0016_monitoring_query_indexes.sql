-- Add only read-path indexes. Existing cases, events, collector payloads and
-- monitoring records are unchanged. Apply after a verified production backup.
CREATE INDEX idx_crawler_runs_source_id_desc
  ON crawler_runs(source_id, id DESC);

CREATE INDEX idx_crawler_runs_source_started_desc
  ON crawler_runs(source_id, started_at DESC, id DESC);

CREATE INDEX idx_collector_observations_source_fetched_desc
  ON collector_observations(source_id, fetched_at DESC, observation_key DESC);
