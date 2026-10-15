import { describe, expect, it } from "vitest";
import fixture from "./fixtures/research/new-taipei-firev2-snapshots.json" with { type: "json" };
import {
  FireV2ResearchSchemaError,
  compareFireV2Snapshots,
  parseFireV2Research,
} from "../src/research/nwt-firev2";

describe("New Taipei FireV2 research parser", () => {
  it("preserves coordinate order while refusing incident-location inference", () => {
    const snapshot = parseFireV2Research(fixture.before, "2026-10-15T00:00:00.000Z");
    expect(snapshot.features).toHaveLength(2);
    expect(snapshot.features[0]).toMatchObject({
      feature_id: "sanitized-fire-v2-a",
      geometry_point: { latitude: 25.02, longitude: 121.5 },
      property_point: { latitude: 25.02, longitude: 121.5 },
      geometry_matches_property_point: true,
      incident_location: "not-inferred",
      feature_id_stability: "unproven",
    });
    expect(snapshot.features[0]?.case_list[0]).toMatchObject({
      start_point: { latitude: 25.01, longitude: 121.49 },
      path: [{ latitude: 25.01, longitude: 121.49 }, { latitude: 25.02, longitude: 121.5 }],
    });
  });

  it("compares opaque feature IDs but does not claim identity stability", () => {
    const before = parseFireV2Research(fixture.before, "2026-10-15T00:00:00.000Z");
    const after = parseFireV2Research(fixture.after, "2026-10-15T00:00:05.000Z");
    expect(compareFireV2Snapshots(before, after)).toMatchObject({
      comparable: true,
      retained_feature_ids: ["sanitized-fire-v2-a"],
      added_feature_ids: ["sanitized-fire-v2-c"],
      removed_feature_ids: ["sanitized-fire-v2-b"],
      changed_feature_ids: ["sanitized-fire-v2-a"],
      stability_conclusion: "unproven",
      coordinate_conclusion: "operational-point-only",
    });
  });

  it("ignores non-FireV2 features and fails closed for malformed FireV2 rows", () => {
    const payload = structuredClone(fixture.before) as { data: string };
    const collection = JSON.parse(payload.data) as { features: unknown[] };
    collection.features.unshift({ type: "Feature", properties: { type: "AmbulanceBack" }, geometry: { type: "LineString", coordinates: [] } });
    expect(parseFireV2Research(payload).features).toHaveLength(2);
    const bad = structuredClone(fixture.before) as { data: string };
    const badCollection = JSON.parse(bad.data) as { features: Array<{ properties: { caseList: unknown[] } }> };
    badCollection.features[0]!.properties.caseList = [{ path: [[25, 121]] }];
    bad.data = JSON.stringify(badCollection);
    expect(() => parseFireV2Research(bad)).toThrow(FireV2ResearchSchemaError);
  });
});
