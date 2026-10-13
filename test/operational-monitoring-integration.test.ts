import { describe, expect, it } from "vitest";

import { evaluateOperationalAlertPolicy } from "../src/monitoring/alert-policy";
import { evaluateSourceHealth } from "../src/monitoring/source-health";
import { evaluateTaoyuanMultipageCanary } from "../src/monitoring/taoyuan-multipage-canary";

const now = "2026-10-13T06:00:00.000Z";

describe("operational monitoring integration", () => {
  it("keeps a recovered parser warning separate from an operational outage", () => {
    const health = evaluateSourceHealth({
      sourceId: "tainan-fire",
      cadenceMinutes: 5,
      now,
      lastSuccessfulAt: "2026-10-13T05:57:00.000Z",
      latestOutcome: "SUCCESS",
      parserFailures: 3,
      recentFailures: 3,
    });

    const policy = evaluateOperationalAlertPolicy({ now, source: health });

    expect(health.operational.status).toBe("HEALTHY");
    expect(health.historical.status).toBe("WARNING");
    expect(policy.activeAlerts).toEqual([
      expect.objectContaining({
        kind: "PARSER_FAILURE_REPEAT",
        severity: "WARNING",
        outage: false,
        qualityWarning: true,
      }),
    ]);
  });

  it("reports a natural one-page Taoyuan run as an informational pending canary", () => {
    const canary = evaluateTaoyuanMultipageCanary({
      runs: [{
        id: 81,
        source_id: "taoyuan-fire",
        finished_at: "2026-10-13T05:55:00.000Z",
        outcome: "COMPLETED",
        success: true,
        page_count: 1,
        source_page_count: 1,
        row_count: 8,
        listing_complete: true,
      }],
    });
    const policy = evaluateOperationalAlertPolicy({ now, canary });

    expect(canary.status).toBe("NATURAL_MULTIPAGE_PENDING");
    expect(policy.activeAlerts).toEqual([
      expect.objectContaining({
        kind: "TAO_MULTIPAGE_CANARY",
        severity: "INFO",
        outage: false,
      }),
    ]);
    expect(policy.notifications).toEqual([]);
  });

  it("emits one recovery after a cadence-aware stale source becomes fresh", () => {
    const stale = evaluateSourceHealth({
      sourceId: "taoyuan-fire",
      cadenceMinutes: 5,
      now,
      lastSuccessfulAt: "2026-10-13T05:00:00.000Z",
      latestOutcome: "FAILED",
      consecutiveFailures: 4,
    });
    const incident = evaluateOperationalAlertPolicy({ now, source: stale });
    const recovered = evaluateOperationalAlertPolicy({
      now: "2026-10-13T06:05:00.000Z",
      source: evaluateSourceHealth({
        sourceId: "taoyuan-fire",
        cadenceMinutes: 5,
        now: "2026-10-13T06:05:00.000Z",
        lastSuccessfulAt: "2026-10-13T06:04:00.000Z",
        latestOutcome: "SUCCESS",
      }),
      previous: incident.state,
    });

    expect(incident.activeAlerts.some((alert) => alert.severity === "CRITICAL")).toBe(true);
    expect(recovered.activeAlerts).toEqual([]);
    expect(recovered.recoveredAlerts.length).toBeGreaterThan(0);
    expect(recovered.recoveredAlerts.every((alert) => alert.severity === "RECOVERED")).toBe(true);
  });
});
