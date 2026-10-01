-- Fixed-cardinality operational counters. No request body, signature, nonce,
-- secret, IP address, or unauthenticated collector ID is persisted.
CREATE TABLE collector_rejection_metrics (
  collector_id TEXT PRIMARY KEY,
  last_rejection_at TEXT NOT NULL,
  last_reason TEXT NOT NULL,
  signature_failure_count INTEGER NOT NULL DEFAULT 0,
  replay_rejected_count INTEGER NOT NULL DEFAULT 0,
  timestamp_rejected_count INTEGER NOT NULL DEFAULT 0,
  source_unauthorized_count INTEGER NOT NULL DEFAULT 0,
  body_hash_failure_count INTEGER NOT NULL DEFAULT 0,
  oversized_payload_count INTEGER NOT NULL DEFAULT 0,
  invalid_protocol_count INTEGER NOT NULL DEFAULT 0,
  invalid_observation_count INTEGER NOT NULL DEFAULT 0
);
