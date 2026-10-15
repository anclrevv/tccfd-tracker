import { describe, expect, it } from "vitest";
import { parsePingtungFireHtml, parseTaipeiFireJson, validateCoordinate } from "../src/observations";
import pingtung from "./fixtures/sources/observations/pingtung-normal.html?raw";
import taipei from "./fixtures/sources/observations/taipei-normal.json?raw";

describe("offline live observation adapters", () => {
  it("keeps same-snapshot Pingtung rows distinct without incident IDs", () => {
    const result = parsePingtungFireHtml(pingtung, { observedAt: "2026-10-01T11:10:00Z", now: "2026-10-01T11:10:01Z", ttlSeconds: 60 });
    expect(result.observations).toHaveLength(2);
    expect(result.observations[0]!.observation_id).not.toBe(result.observations[1]!.observation_id);
    expect(result.observations.every((row) => !("incident_id" in row))).toBe(true);
    expect(result.stale).toBe(false);
  });

  it("marks expired snapshots stale and validates declared Taipei coordinate precision", () => {
    const result = parseTaipeiFireJson(taipei, { observedAt: "2026-10-01T11:10:00Z", now: "2026-10-01T11:11:00Z", ttlSeconds: 60 });
    expect(result.stale).toBe(true);
    expect(result.observations[0]!.location?.precision).toBe("ROAD");
    expect(() => validateCoordinate({ latitude: 25.05, longitude: 121.52, precision: "ROAD" })).toThrow(/decimal places/);
  });

  it("accepts only the official Taipei envelope and never invents coordinate precision", () => {
    const result = parseTaipeiFireJson(taipei);
    expect(result.observations[0]!.location).toBeNull();
    expect(() => parseTaipeiFireJson(JSON.stringify({ data: [] }))).toThrow(/official JSON envelope/);
  });
});
