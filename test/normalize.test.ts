import { describe, expect, it } from "vitest";
import {
  extractDistrict,
  normalizeAcceptedAt,
  normalizeLocation,
  normalizeStatus,
  normalizeUnits,
  normalizeWhitespace,
} from "../src/crawler/normalize";

describe("normalization", () => {
  it("converts Asia/Taipei source time to UTC ISO 8601", () => {
    expect(normalizeAcceptedAt("2026/09/16 15:05:45")).toBe("2026-09-16T07:05:45.000Z");
    expect(normalizeAcceptedAt("2026/09/16　15:05:45")).toBe("2026-09-16T07:05:45.000Z");
  });

  it("rejects impossible source time", () => {
    expect(() => normalizeAcceptedAt("2026/02/30 15:05:45")).toThrow(/Invalid accepted time/u);
  });

  it("normalizes whitespace without deleting meaningful address components", () => {
    expect(normalizeWhitespace(" 北屯區\u3000崇德路\u00a0二段 ")).toBe("北屯區 崇德路 二段");
    expect(normalizeLocation("台中市西屯區西屯路二段208巷")).toBe("西屯區西屯路二段208巷");
    expect(normalizeLocation("西屯區西屯路二段209巷")).not.toBe(normalizeLocation("西屯區西屯路二段208巷"));
  });

  it("extracts a district only when the location begins with one", () => {
    expect(extractDistrict("豐原區中正路737巷")).toBe("豐原區");
    expect(extractDistrict("中正路737巷")).toBeNull();
  });

  it("normalizes and de-duplicates multiple dispatch units while keeping order", () => {
    expect(normalizeUnits("四平分隊, 水湳分隊、四平分隊")).toEqual(["四平分隊", "水湳分隊"]);
  });

  it.each([
    ["已出動", "DISPATCHED"],
    ["已到達", "ARRIVED_SCENE"],
    ["送醫中", "TRANSPORTING"],
    ["已離院", "LEFT_HOSPITAL"],
    ["返隊中", "RETURNING"],
    ["已返隊", "RETURNED"],
    ["等待支援", "UNKNOWN"],
    ["", "UNKNOWN"],
  ] as const)("maps status %s without enforcing a state machine", (raw, expected) => {
    expect(normalizeStatus(raw)).toBe(expected);
  });
});
