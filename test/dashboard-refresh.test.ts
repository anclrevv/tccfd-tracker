import { describe, expect, it } from "vitest";
import {
  LIVE_DASHBOARD_JS,
  LIVE_RECOVERY_COOLDOWN_MS,
  LIVE_REFRESH_CADENCES_MS,
  LIVE_REFRESH_JITTER_MS,
  LIVE_REFRESH_MAX_BACKOFF_MS,
  calculateLiveRefreshDelay,
} from "../src/dashboard/live-script";

describe("live dashboard refresh scheduling", () => {
  it("keeps independent endpoint cadences", () => {
    expect(LIVE_REFRESH_CADENCES_MS).toEqual({
      cases: 60_000,
      stats: 180_000,
      health: 60_000,
      nwt: 300_000,
    });
  });

  it("adds deterministic bounded jitter without changing the base cadence", () => {
    expect(calculateLiveRefreshDelay(60_000, 0, 0)).toBe(60_000);
    expect(calculateLiveRefreshDelay(60_000, 0, 0.5)).toBe(62_500);
    expect(calculateLiveRefreshDelay(60_000, 0, 1)).toBe(60_000 + LIVE_REFRESH_JITTER_MS);
    expect(calculateLiveRefreshDelay(180_000, 0, 1)).toBe(180_000 + LIVE_REFRESH_JITTER_MS);
  });

  it("backs failures off exponentially and caps every retry at five minutes", () => {
    expect(calculateLiveRefreshDelay(60_000, 1, 0)).toBe(60_000);
    expect(calculateLiveRefreshDelay(60_000, 2, 0)).toBe(120_000);
    expect(calculateLiveRefreshDelay(60_000, 3, 0)).toBe(240_000);
    expect(calculateLiveRefreshDelay(60_000, 4, 0)).toBe(LIVE_REFRESH_MAX_BACKOFF_MS);
    expect(calculateLiveRefreshDelay(60_000, 20, 1)).toBe(LIVE_REFRESH_MAX_BACKOFF_MS);
    expect(calculateLiveRefreshDelay(LIVE_REFRESH_CADENCES_MS.nwt, 0, 1)).toBe(300_000 + LIVE_REFRESH_JITTER_MS);
    expect(calculateLiveRefreshDelay(LIVE_REFRESH_CADENCES_MS.nwt, 1, 1)).toBe(LIVE_REFRESH_MAX_BACKOFF_MS);
  });

  it("serializes refresh work and bounds recovery-triggered refreshes", () => {
    expect(LIVE_RECOVERY_COOLDOWN_MS).toBe(15_000);
    expect(LIVE_DASHBOARD_JS).toContain("if (state.refreshing) { requested.forEach");
    expect(LIVE_DASHBOARD_JS).toContain("state.pendingRefreshKinds.add(kind)");
    expect(LIVE_DASHBOARD_JS).toContain("function refreshAfterRecovery(silent)");
    expect(LIVE_DASHBOARD_JS).toContain("now - state.lastRecoveryRefreshAt < LIVE_RECOVERY_COOLDOWN_MS");
    expect(LIVE_DASHBOARD_JS).toContain('new Set(["cases","health",...dueRefreshKinds(now)])');
  });

  it("uses edge caching only for public cacheable reads", () => {
    expect(LIVE_DASHBOARD_JS).toContain('getJson(summaryUrl,true)');
    expect(LIVE_DASHBOARD_JS).toContain('getJson("/api/v1/meta",true)');
    expect(LIVE_DASHBOARD_JS).toContain('fetch("/api/v1/health/compact",{headers:');
    expect(LIVE_DASHBOARD_JS).toContain('fetch("/api/resources/new-taipei",{headers:');
    expect(LIVE_DASHBOARD_JS).toContain('getJson("/api/v1/cases?" + params.toString())');
    expect(LIVE_DASHBOARD_JS).toContain('getJson("/api/v1/cases/" + encodeURIComponent(id))');
  });
});
