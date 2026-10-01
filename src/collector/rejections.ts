export type CollectorRejection =
  | "signature_failure" | "replay_rejected" | "timestamp_rejected" | "source_unauthorized"
  | "body_hash_failure" | "oversized_payload" | "invalid_protocol" | "invalid_observation";

const COLUMNS: Record<CollectorRejection, string> = {
  signature_failure: "signature_failure_count",
  replay_rejected: "replay_rejected_count",
  timestamp_rejected: "timestamp_rejected_count",
  source_unauthorized: "source_unauthorized_count",
  body_hash_failure: "body_hash_failure_count",
  oversized_payload: "oversized_payload_count",
  invalid_protocol: "invalid_protocol_count",
  invalid_observation: "invalid_observation_count",
};

// The column is selected exclusively from a closed internal map, never a
// request value. Only a collector ID found in the secret binding reaches here.
export async function recordCollectorRejection(db: D1Database, collectorId: string, reason: CollectorRejection): Promise<void> {
  const column = COLUMNS[reason];
  const now = new Date().toISOString();
  await db.prepare(`INSERT INTO collector_rejection_metrics
    (collector_id, last_rejection_at, last_reason, ${column}) VALUES (?, ?, ?, 1)
    ON CONFLICT(collector_id) DO UPDATE SET last_rejection_at = excluded.last_rejection_at,
      last_reason = excluded.last_reason, ${column} = ${column} + 1`)
    .bind(collectorId, now, reason).run();
}
