/**
 * Internal operations projection for a future authenticated surface.
 *
 * There is deliberately no public `/ops/monitoring` route yet: a hidden URL
 * is not authorization. This helper exposes only monitoring metadata to an
 * authenticated caller and never returns cases, event payloads, collector
 * credentials, or private-network details.
 */

import type { AppConfig } from "../config";
import { listMonitoringAlertStates } from "./alert-state-store";
import { readMonitoringData } from "./data-adapter";
import { readTaoyuanCanaryState, listRecentTaoyuanCanaryEvidence } from "./taoyuan-canary-store";
import { evaluateSourceHealth } from "./source-health";

export interface MonitoringRunRow {
  id: number;
  started_at: string;
  finished_at: string | null;
  status: "RUNNING" | "COMPLETED" | "FAILED";
  source_count: number;
  active_alert_count: number;
  recovered_alert_count: number;
  error_type: string | null;
  error_message: string | null;
}
/** Bounded internal read model; authorization is the responsibility of its future route. */
export async function readOperationsMonitoring(
  db: D1Database,
  config: AppConfig,
  now = new Date(),
) {
  const projection = await readMonitoringData(db, config, { now });
  const operationalHealth = projection.sources.map((source) => evaluateSourceHealth({
    sourceId: source.sourceId,
    displayName: source.displayName,
    municipality: source.municipality,
    cadenceMinutes: source.cadence.effectiveCadenceMinutes,
    now,
    lastSuccessfulAt: source.latestSuccessfulObservationAt,
    latestAttemptAt: source.latestAttemptAt,
    latestOutcome: source.latestOutcome,
    consecutiveFailures: source.consecutiveFailures,
    recentFailures: source.failureCounts.total,
    parserFailures: source.failureCounts.parser,
    schemaFailures: source.failureCounts.schema,
    reconciliationFailures: source.failureCounts.reconciliation,
    failureKind: source.latestFailureKind,
    transport: source.transport,
    collector: source.transport === "COLLECTOR" ? {
      lastSeenAt: source.collector.lastSeenAt,
      fetchedAt: source.collector.latestFetchedAt,
      receivedAt: source.collector.latestReceivedAt,
      completedAt: source.collector.latestCompletedAt,
      ...(source.collector.lastKind ? { lastKind: source.collector.lastKind } : {}),
    } : null,
  }));
  const [activeAlerts, recoveredAlerts, taoyuanState, taoyuanEvidence, latestRun] = await Promise.all([
    listMonitoringAlertStates(db, { state: "ACTIVE", limit: 50 }),
    listMonitoringAlertStates(db, { state: "RECOVERED", limit: 50 }),
    readTaoyuanCanaryState(db),
    listRecentTaoyuanCanaryEvidence(db, 20),
    db.prepare(`SELECT id, started_at, finished_at, status, source_count,
      active_alert_count, recovered_alert_count, error_type, error_message
      FROM monitoring_runs ORDER BY id DESC LIMIT 1`).first<MonitoringRunRow>(),
  ]);
  return {
    generatedAt: now.toISOString(),
    sourceHealth: operationalHealth,
    currentAlerts: activeAlerts,
    recoveredAlerts,
    taoyuanMultipage: { state: taoyuanState, recentEvidence: taoyuanEvidence },
    latestMonitoringExecution: latestRun ?? null,
  };
}
