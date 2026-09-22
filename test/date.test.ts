import { describe, expect, it } from "vitest";
import { taipeiDate, taipeiDayRange } from "../src/api/date";

describe("Taipei calendar dates", () => {
  it("uses the Asia/Taipei day across UTC midnight", () => {
    expect(taipeiDate(new Date("2026-09-16T16:30:00.000Z"))).toBe("2026-09-17");
  });

  it("returns a UTC half-open range", () => {
    expect(taipeiDayRange("2026-09-16")).toEqual({
      date: "2026-09-16",
      start: "2026-09-15T16:00:00.000Z",
      end: "2026-09-16T16:00:00.000Z",
    });
  });

  it("rejects malformed and impossible dates", () => {
    expect(taipeiDayRange("2026-2-03")).toBeNull();
    expect(taipeiDayRange("2026-02-30")).toBeNull();
  });
});
