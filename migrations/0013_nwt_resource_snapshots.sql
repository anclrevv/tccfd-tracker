-- Isolated, additive-only NWT map-resource transport. These rows are never
-- read by case reconciliation, case APIs, statistics, or notification outbox.
CREATE TABLE nwt_resource_nonces (
  collector_id TEXT NOT NULL,
  nonce TEXT NOT NULL,
  received_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  PRIMARY KEY (collector_id, nonce)
);
CREATE INDEX idx_nwt_resource_nonces_expires ON nwt_resource_nonces(expires_at);

CREATE TABLE nwt_resource_snapshots (
  source_id TEXT PRIMARY KEY CHECK(source_id = 'new-taipei-resource-map'),
  observed_at TEXT NOT NULL,
  received_at TEXT NOT NULL,
  geojson_sha256 TEXT NOT NULL,
  snapshot_json TEXT NOT NULL,
  expires_at TEXT NOT NULL
);
