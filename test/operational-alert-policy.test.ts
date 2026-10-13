import { describe, expect, it } from "vitest";
import { evaluateOperationalAlertPolicy } from "../src/monitoring/alert-policy";
import type { TaoyuanCanaryReport } from "../src/monitoring/taoyuan-multipage-canary";

const now = "2026-10-13T00:00:00.000Z";

const canary = (status: TaoyuanCanaryReport["status"]): TaoyuanCanaryReport => ({
  source_id: "taoyuan-fire", status, timestamp: now, generated_at: null, parser_version: "test",
  page_count: status === "NATURAL_MULTIPAGE_CONFIRMED" ? 2 : null, source_page_count: 2, total_rows: 1,
  listing_complete: status === "NATURAL_MULTIPAGE_CONFIRMED", collector_outcome: null, worker_outcome: null,
  duplicates: { count: 0, detected: false }, reconciliation_errors: { count: 0, detected: false, details: [] },
  case_not_listed: { count: null, abnormal: false }, reasons: [], evidence: { run_id: null, source: "none", natural_multipage: status === "NATURAL_MULTIPAGE_CONFIRMED" },
});

describe("operational alert policy", () => {
  it("keeps repeated parser/schema history as warning quality alerts, not outages", () => {
    const result = evaluateOperationalAlertPolicy({ now, source: {
      sourceId: "source-a", cadenceMinutes: 1, lastSuccessfulAt: now, parserFailures: 3, schemaFailures: 3,
    } });
    expect(result.alerts).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: "PARSER_FAILURE_REPEAT", severity: "WARNING", outage: false, qualityWarning: true }),
      expect.objectContaining({ kind: "SCHEMA_FAILURE_REPEAT", severity: "WARNING", outage: false, qualityWarning: true }),
    ]));
    expect(result.alerts.some((alert) => alert.kind === "INGESTION_FAILURE")).toBe(false);
  });

  it("isolates collector stale and ingestion failures", () => {
    const result = evaluateOperationalAlertPolicy({ now,
      collector: { sourceId: "source-a", lastSeenAt: "2026-10-12T23:00:00.000Z", staleAfterMinutes: 10 },
      ingestion: { sourceId: "source-b", failed: true, consecutiveFailures: 3 },
    });
    expect(result.alerts).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: "COLLECTOR_STALE", severity: "CRITICAL", outage: true }),
      expect.objectContaining({ kind: "INGESTION_FAILURE", severity: "CRITICAL", outage: true }),
    ]));
  });

  it("does not emit an outage for one transient ingestion failure", () => {
    const result = evaluateOperationalAlertPolicy({ now,
      ingestion: { sourceId: "source-a", failed: true, consecutiveFailures: 1 },
    });
    expect(result.alerts).toHaveLength(0);
  });

  it("covers Taoyuan canary success and fail-closed states", () => {
    expect(evaluateOperationalAlertPolicy({ now, canary: canary("NATURAL_MULTIPAGE_CONFIRMED") }).alerts[0]).toMatchObject({
      kind: "TAO_MULTIPAGE_CANARY", severity: "INFO", outage: false,
    });
    expect(evaluateOperationalAlertPolicy({ now, canary: canary("MULTIPAGE_FAIL_CLOSED") }).alerts[0]).toMatchObject({
      kind: "TAO_MULTIPAGE_CANARY", severity: "CRITICAL", outage: true,
    });
  });

  it("reports Pi disk and inactive timer independently", () => {
    const result = evaluateOperationalAlertPolicy({ now, disk: { id: "pi", freePercent: 10 }, timers: [
      { name: "collector.timer", active: true, lastTriggerAt: "2026-10-12T23:00:00.000Z", inactiveAfterMinutes: 10 },
    ] });
    expect(result.alerts).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: "PI_DISK", severity: "WARNING", outage: false }),
      expect.objectContaining({ kind: "TIMER_INACTIVE", severity: "CRITICAL", outage: true }),
    ]));
  });

  it("deduplicates within cooldown, supports suppression, and emits recovery", () => {
    const first = evaluateOperationalAlertPolicy({ now, collector: { sourceId: "source-a", stale: true } });
    expect(first.emittedAlerts).toHaveLength(1);
    const second = evaluateOperationalAlertPolicy({ now: "2026-10-13T00:05:00.000Z", previous: first.state,
      collector: { sourceId: "source-a", stale: true } });
    expect(second.alerts[0]).toMatchObject({ deduplicated: true });
    expect(second.emittedAlerts).toHaveLength(0);
    const afterCooldown = evaluateOperationalAlertPolicy({ now: "2026-10-13T00:20:00.000Z", previous: second.state,
      collector: { sourceId: "source-a", stale: true } });
    expect(afterCooldown.emittedAlerts).toHaveLength(1);
    const deduplicatedAgain = evaluateOperationalAlertPolicy({ now: "2026-10-13T00:25:00.000Z", previous: afterCooldown.state,
      collector: { sourceId: "source-a", stale: true } });
    expect(deduplicatedAgain.emittedAlerts).toHaveLength(0);
    const suppressed = evaluateOperationalAlertPolicy({ now, suppress: true, collector: { sourceId: "source-a", stale: true } });
    expect(suppressed.emittedAlerts).toHaveLength(0);
    const recovered = evaluateOperationalAlertPolicy({ now: "2026-10-13T00:20:00.000Z", previous: first.state });
    expect(recovered.recoveredAlerts[0]).toMatchObject({ severity: "RECOVERED", state: "RECOVERED" });
  });

  it("never enables or queues external notifications", () => {
    const result = evaluateOperationalAlertPolicy({ now, collector: { stale: true } });
    expect(result.externalNotificationsEnabled).toBe(false);
    expect(result.notifications).toEqual([]);
  });
});
