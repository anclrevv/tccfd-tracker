import { describe, expect, it } from "vitest";
import {
  NWT_RESOURCE_FRESH_TTL_MS,
  NWT_RESOURCE_POLL_INTERVAL_MS,
  NWT_RESOURCE_STALE_TTL_MS,
  nwtResourceFreshness,
  nwtResourceTaskCount,
  nwtFreshnessDelay,
  shouldPollNwtResources,
} from "../src/dashboard/nwt-resource-presentation";

const observedAt = "2026-10-16T00:00:00.000Z";
const observedAtMs = Date.parse(observedAt);

describe("NWT resource map presentation guard", () => {
  it("independently classifies fresh, stale, and expired snapshots", () => {
    expect(nwtResourceFreshness(observedAt, false, observedAtMs + NWT_RESOURCE_FRESH_TTL_MS)).toBe("fresh");
    expect(nwtResourceFreshness(observedAt, false, observedAtMs + NWT_RESOURCE_FRESH_TTL_MS + 1)).toBe("stale");
    expect(nwtResourceFreshness(observedAt, false, observedAtMs + NWT_RESOURCE_STALE_TTL_MS + 1)).toBe("expired");
    expect(nwtResourceFreshness(observedAt, true, observedAtMs)).toBe("stale");
  });

  it("fails closed for missing or malformed observation timestamps", () => {
    expect(nwtResourceFreshness(null, false, observedAtMs)).toBe("expired");
    expect(nwtResourceFreshness("not-a-time", false, observedAtMs)).toBe("expired");
  });

  it("uses a bounded periodic probe even after an endpoint has been disabled", () => {
    expect(shouldPollNwtResources(0, observedAtMs)).toBe(true);
    expect(shouldPollNwtResources(observedAtMs, observedAtMs + NWT_RESOURCE_POLL_INTERVAL_MS - 1)).toBe(false);
    expect(shouldPollNwtResources(observedAtMs, observedAtMs + NWT_RESOURCE_POLL_INTERVAL_MS)).toBe(true);
  });

  it("counts tasks rather than hospitals and distinguishes empty from unavailable", () => {
    const snapshot = { observed_at: observedAt, stale: false,
      hospitals: [{ tasks: [{}, {}] }, { tasks: [{}] }] };
    expect(nwtResourceTaskCount(snapshot, observedAtMs)).toBe(3);
    expect(nwtResourceTaskCount({ ...snapshot, hospitals: [] }, observedAtMs)).toBe(0);
    expect(nwtResourceTaskCount({ ...snapshot, stale: true }, observedAtMs)).toBe(3);
    expect(nwtResourceTaskCount(snapshot, observedAtMs + NWT_RESOURCE_STALE_TTL_MS + 1)).toBeNull();
    expect(nwtResourceTaskCount(null, observedAtMs)).toBeNull();
  });

  it("schedules exact freshness boundaries with a fake clock", () => {
    expect(nwtFreshnessDelay(observedAt, false, observedAtMs)).toBe(NWT_RESOURCE_FRESH_TTL_MS + 1);
    expect(nwtFreshnessDelay(observedAt, false, observedAtMs + NWT_RESOURCE_FRESH_TTL_MS + 1))
      .toBe(NWT_RESOURCE_STALE_TTL_MS - NWT_RESOURCE_FRESH_TTL_MS);
    expect(nwtFreshnessDelay(observedAt, true, observedAtMs)).toBe(NWT_RESOURCE_STALE_TTL_MS + 1);
    expect(nwtFreshnessDelay(observedAt, true, observedAtMs + NWT_RESOURCE_STALE_TTL_MS + 1)).toBe(0);
  });
});
