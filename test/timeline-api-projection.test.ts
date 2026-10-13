import { describe, expect, it } from "vitest";
import { projectPublicEvent, projectPublicEvents } from "../src/api/event-public-projection";

const base = {
  id: 1,
  observed_at: "2026-09-16T07:00:00.000Z",
  observed_at_taipei: "2026/09/16 15:00:00",
  created_at: "2026-09-16T07:00:00.000Z",
};

describe("public event projection", () => {
  it("keeps canonical old/new values while omitting internal snapshots", () => {
    const event = projectPublicEvent({
      ...base,
      event_type: "STATUS_CHANGED",
      old_value: JSON.stringify({ raw: "已出動", normalized: "DISPATCHED" }),
      new_value: JSON.stringify({ raw: "已返隊", normalized: "RETURNED" }),
    }, { publicLocationPrecision: "FULL" });
    expect(event.old_value).toBe('{"raw":"已出動","normalized":"DISPATCHED"}');
    expect(event.new_value).toBe('{"raw":"已返隊","normalized":"RETURNED"}');
    expect(event).not.toHaveProperty("raw_snapshot");
  });

  it.each(["FULL", "ROAD", "DISTRICT"] as const)("applies %s precision to both location sides", (precision) => {
    const event = projectPublicEvent({
      ...base,
      event_type: "LOCATION_CHANGED",
      old_value: JSON.stringify({ raw: "豐原區中正路737巷55弄123號", normalized: "豐原區中正路737巷55弄123號" }),
      new_value: JSON.stringify({ raw: "豐原區中山路9號", normalized: "豐原區中山路9號" }),
    }, { publicLocationPrecision: precision }, "豐原區");
    expect(event.old_value).toBe(precision === "FULL" ? "豐原區中正路737巷55弄123號" : precision === "ROAD" ? "豐原區中正路" : "豐原區");
    expect(event.new_value).toBe(precision === "FULL" ? "豐原區中山路9號" : precision === "ROAD" ? "豐原區中山路" : "豐原區");
  });

  it("redacts source and identity references and safely preserves legacy text", () => {
    const events = projectPublicEvents([
      { ...base, id: 1, event_type: "CASE_CREATED", old_value: null, new_value: "official:secret-case" },
      { ...base, id: 2, event_type: "IDENTITY_AMBIGUITY", old_value: '["case_secret"]', new_value: "synthetic:secret" },
      { ...base, id: 3, event_type: "LEGACY_EVENT", old_value: null, new_value: "legacy-value" },
    ], { publicLocationPrecision: "ROAD" });
    expect(JSON.stringify(events)).not.toContain("official:secret-case");
    expect(JSON.stringify(events)).not.toContain("synthetic:secret");
    expect(JSON.stringify(events)).toContain("legacy-value");
  });

  it("keeps malformed values text-safe without throwing", () => {
    const event = projectPublicEvent({
      ...base,
      event_type: "UNITS_CHANGED",
      old_value: "<script>alert(1)</script>",
      new_value: null,
    }, { publicLocationPrecision: "DISTRICT" });
    expect(event.old_value).toBe("<script>alert(1)</script>");
    expect(event.new_value).toBeNull();
  });

  it("does not treat malformed structured location as a full-precision address", () => {
    const event = projectPublicEvent({
      ...base,
      event_type: "LOCATION_CHANGED",
      old_value: "{\"raw\":\"豐原區中正路737巷55弄123號\"",
      new_value: null,
    }, { publicLocationPrecision: "DISTRICT" }, "豐原區");
    expect(event.old_value).toBeNull();
  });
});
