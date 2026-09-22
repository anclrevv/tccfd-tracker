-- Analytics groups event activity by bounded observation-time ranges.
CREATE INDEX IF NOT EXISTS idx_case_events_observed_at_event_type
  ON case_events(observed_at, event_type);
