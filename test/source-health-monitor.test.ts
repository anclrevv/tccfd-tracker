import { describe, expect, it } from "vitest";
import {
  evaluateSourceHealth,
  monitorSourceHealth,
  sourceHealthThresholds,
} from "../src/monitoring/source-health";

const now = "2026-10-13T00:00:00.000Z";

describe("source-health monitor", () => {
  it("derives freshness windows from each source cadence", () => {
    const fast = sourceHealthThresholds({ sourceId: "fast", cadenceMinutes: 1 });
    const slow = sourceHealthThresholds({ sourceId: "slow", cadenceMinutes: 15 });

    expect(fast.delayedAfterMinutes).toBe(3);
    expect(fast.staleAfterMinutes).toBe(6);
    expect(slow.delayedAfterMinutes).toBe(45);
    expect(slow.staleAfterMinutes).toBe(90);
    expect(slow.staleAfterMinutes).not.toBe(fast.staleAfterMinutes);
  });

  it("does not turn a recovered parser/schema failure into a current incident", () => {
    const result = evaluateSourceHealth({
      source: { id: "taichung-fire", displayName: "臺中市消防局", crawl: { intervalMinutes: 1 } },
      now,
      lastSuccessfulAt: "2026-10-12T23:59:00.000Z",
      latestOutcome: "SUCCESS",
      parserFailures: 1,
      schemaFailures: 2,
      failureKind: "ParserStructureError",
    });

    expect(result.status).toBe("HISTORICAL_QUALITY_WARNING");
    expect(result.operational).toEqual({ status: "HEALTHY", reasons: [] });
    expect(result.historical.warnings).toEqual(expect.arrayContaining(["PARSER_FAILURE", "SCHEMA_FAILURE"]));
    expect(result.summary).toContain("taichung-fire");
  });

  it("classifies stale direct sources as current operational failures", () => {
    const result = evaluateSourceHealth({
      sourceId: "slow-source",
      displayName: "Slow source",
      cadenceMinutes: 15,
      now,
      lastSuccessfulAt: "2026-10-12T21:00:00.000Z",
      latestOutcome: "FAILED",
      consecutiveFailures: 3,
      failureKind: "NETWORK",
    });

    expect(result.status).toBe("CURRENT_OPERATIONAL_FAILURE");
    expect(result.freshness.state).toBe("STALE");
    expect(result.operational.reasons).toEqual(expect.arrayContaining([
      "STALE_SOURCE", "LATEST_ATTEMPT_FAILED", "CONSECUTIVE_FAILURES",
    ]));
    expect(result.historical.warnings).toContain("CONSECUTIVE_FAILURES");
  });

  it("treats a cadence-relative delay as current, not as a silent quality warning", () => {
    const result = evaluateSourceHealth({
      sourceId: "delayed-source",
      cadenceMinutes: 10,
      now,
      lastSuccessfulAt: "2026-10-12T23:20:00.000Z",
      latestOutcome: "SUCCESS",
    });

    expect(result.freshness.state).toBe("DELAYED");
    expect(result.status).toBe("CURRENT_OPERATIONAL_FAILURE");
    expect(result.operational.reasons).toContain("SOURCE_FRESHNESS_DELAYED");
  });

  it("keeps one transient failed attempt out of the outage plane while the source is fresh", () => {
    const result = evaluateSourceHealth({
      sourceId: "transient-source",
      cadenceMinutes: 5,
      now,
      lastSuccessfulAt: "2026-10-12T23:59:00.000Z",
      latestOutcome: "FAILED",
      consecutiveFailures: 1,
      failureKind: "HTTP_500",
    });

    expect(result.status).toBe("HISTORICAL_QUALITY_WARNING");
    expect(result.operational).toEqual({ status: "HEALTHY", reasons: [] });
    expect(result.historical.warnings).toContain("UNKNOWN_FAILURE");
  });

  it("tracks collector hand-off delay independently of source fetch freshness", () => {
    const result = evaluateSourceHealth({
      sourceId: "collector-source",
      cadenceMinutes: 5,
      transport: "COLLECTOR",
      now,
      lastSuccessfulAt: "2026-10-12T23:59:00.000Z",
      latestOutcome: "SUCCESS",
      collector: {
        fetchedAt: "2026-10-12T22:00:00.000Z",
        receivedAt: "2026-10-12T22:00:30.000Z",
        completedAt: "2026-10-12T23:30:00.000Z",
        lastSeenAt: "2026-10-12T23:59:30.000Z",
        lastKind: "OBSERVATION",
      },
    });

    expect(result.freshness.state).toBe("FRESH");
    expect(result.collector.ingestionDelayMinutes).toBe(90);
    expect(result.collector.ingestionDelayExceeded).toBe(true);
    expect(result.status).toBe("CURRENT_OPERATIONAL_FAILURE");
    expect(result.operational.reasons).toContain("COLLECTOR_INGESTION_DELAY");
    expect(result.historical.warnings).toContain("COLLECTOR_INGESTION_DELAY");
  });

  it("requires a collector heartbeat when collector transport is selected", () => {
    const result = evaluateSourceHealth({
      sourceId: "collector-source",
      cadenceMinutes: 5,
      transport: "COLLECTOR",
      now,
      lastSuccessfulAt: "2026-10-12T23:59:00.000Z",
      latestOutcome: "SUCCESS",
    });

    expect(result.status).toBe("CURRENT_OPERATIONAL_FAILURE");
    expect(result.operational.reasons).toContain("COLLECTOR_OFFLINE");
  });

  it("accepts a source registry-like cadence and exposes a monitor alias", () => {
    const input = {
      source: { id: "registry-source", displayName: "Registry source", crawl: { intervalMinutes: 10 } },
      now,
      lastSuccessfulAt: now,
    } as const;
    expect(monitorSourceHealth(input)).toMatchObject({
      sourceId: "registry-source",
      status: "HEALTHY",
      freshness: { state: "FRESH" },
    });
  });
});
