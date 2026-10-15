import { describe, expect, it } from "vitest";
import {
  isLiveObservationSnapshot,
  parseChiayiCityLiveObservationSnapshot,
  parseTaoyuanLiveObservationSnapshot,
} from "../src/observations";
import taoBundle from "./fixtures/sources/observations/taoyuan-complete-bundle.json?raw";
import taoPage1 from "./fixtures/sources/taoyuan/multipage-page1.html?raw";
import taoEmpty from "./fixtures/sources/taoyuan/valid-empty.html?raw";
import cityNormal from "./fixtures/sources/chiayi-city/normal.html?raw";
import cityEmpty from "./fixtures/sources/chiayi-city/valid-empty.html?raw";

describe("isolated TAO/CYI LIVE_OBSERVATION projections", () => {
  it("projects every complete TAO page while keeping rows snapshot-scoped and distinct", () => {
    const result = parseTaoyuanLiveObservationSnapshot(taoBundle, {
      observedAt: "2026-10-15T00:00:00Z",
      now: "2026-10-15T00:00:01Z",
      ttlSeconds: 60,
    });
    expect(isLiveObservationSnapshot(result)).toBe(true);
    expect(result.source_id).toBe("taoyuan-fire");
    expect(result.observations).toHaveLength(2);
    expect(new Set(result.observations.map((row) => row.observation_id)).size).toBe(2);
    expect(result.observations.every((row) => row.location === null)).toBe(true);
    expect(result.observations.every((row) => !Object.hasOwn(row, "sourceCaseId"))).toBe(true);

    const nextPoll = parseTaoyuanLiveObservationSnapshot(taoBundle, {
      observedAt: "2026-10-15T00:01:00Z",
      now: "2026-10-15T00:01:01Z",
      ttlSeconds: 60,
    });
    expect(nextPoll.observations[0]!.observation_id).not.toBe(result.observations[0]!.observation_id);
  });

  it("fails closed for a partial TAO page and an unknown zero-row page", () => {
    expect(() => parseTaoyuanLiveObservationSnapshot(taoPage1)).toThrow(/complete validated snapshot bundle/);
    expect(() => parseTaoyuanLiveObservationSnapshot(taoEmpty)).toThrow(/verified official empty contract/);
  });

  it("keeps CYI fire-only rows map-only and applies TTL/stale state", () => {
    const result = parseChiayiCityLiveObservationSnapshot(cityNormal, {
      observedAt: "2026-10-15T00:00:00Z",
      now: "2026-10-15T00:01:00Z",
      ttlSeconds: 60,
    });
    expect(result.source_id).toBe("chiayi-city-fire");
    expect(result.stale).toBe(true);
    expect(result.observations).toHaveLength(1);
    expect(result.observations[0]).toMatchObject({ source_id: "chiayi-city-fire", location: null });
    expect(result.observations[0]!.label).toContain("火災");
  });

  it("accepts only CYI's validated legal empty response", () => {
    const result = parseChiayiCityLiveObservationSnapshot(cityEmpty, {
      observedAt: "2026-10-15T00:00:00Z",
      now: "2026-10-15T00:00:01Z",
    });
    expect(result.observations).toEqual([]);
    expect(() => parseChiayiCityLiveObservationSnapshot(cityEmpty.replace("無相關資訊", "系統維護中"))).toThrow();
  });
});

