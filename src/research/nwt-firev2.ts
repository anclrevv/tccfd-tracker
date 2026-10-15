/**
 * Research-only FireV2 inspection.
 *
 * This module deliberately does not produce cases, incident locations, or
 * stable source IDs.  It records the observed wire shapes and reports what
 * would still need to be proven before an adapter could be proposed.
 */

type RecordValue = Record<string, unknown>;

export interface FireV2Coordinate {
  latitude: number;
  longitude: number;
}

export interface FireV2RowObservation {
  row_index: number;
  start_point_key: string | number | null;
  start_point_info: string | null;
  start_point: FireV2Coordinate | null;
  path: readonly FireV2Coordinate[];
}

export interface FireV2FeatureObservation {
  feature_index: number;
  feature_id: string;
  feature_id_stability: "unproven";
  geometry_point: FireV2Coordinate;
  property_point: FireV2Coordinate | null;
  geometry_matches_property_point: boolean;
  case_list: readonly FireV2RowObservation[];
  incident_location: "not-inferred";
}

export interface FireV2ResearchSnapshot {
  source: "new-taipei-fire-v2-research";
  observed_at: string;
  features: readonly FireV2FeatureObservation[];
  findings: readonly string[];
}

export interface FireV2SnapshotComparison {
  comparable: boolean;
  retained_feature_ids: readonly string[];
  added_feature_ids: readonly string[];
  removed_feature_ids: readonly string[];
  changed_feature_ids: readonly string[];
  stability_conclusion: "unproven";
  coordinate_conclusion: "operational-point-only";
  blockers: readonly string[];
}

export class FireV2ResearchSchemaError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "FireV2ResearchSchemaError";
  }
}

function record(value: unknown, field: string): RecordValue {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new FireV2ResearchSchemaError(`${field} must be an object`);
  }
  return value as RecordValue;
}

function text(value: unknown, field: string): string;
function text(value: unknown, field: string, nullable: true): string | null;
function text(value: unknown, field: string, nullable = false): string | null {
  if (value === null && nullable) return null;
  if (typeof value !== "string" || !value.trim() || value.length > 240) {
    throw new FireV2ResearchSchemaError(`${field} must be bounded text`);
  }
  return value.trim();
}

function coordinate(value: unknown, field: string, order: "lat-lng" | "lng-lat"): FireV2Coordinate {
  if (!Array.isArray(value) || value.length !== 2 || !value.every((item) => typeof item === "number" && Number.isFinite(item))) {
    throw new FireV2ResearchSchemaError(`${field} must be a finite coordinate pair`);
  }
  const first = value[0] as number;
  const second = value[1] as number;
  const latitude = order === "lat-lng" ? first : second;
  const longitude = order === "lat-lng" ? second : first;
  if (latitude < -90 || latitude > 90 || longitude < -180 || longitude > 180) {
    throw new FireV2ResearchSchemaError(`${field} is outside geographic bounds`);
  }
  return { latitude, longitude };
}

function optionalCoordinate(value: unknown, field: string, order: "lat-lng" | "lng-lat"): FireV2Coordinate | null {
  if (value === undefined || value === null) return null;
  return coordinate(value, field, order);
}

function parseRow(value: unknown, rowIndex: number): FireV2RowObservation {
  const row = record(value, `caseList[${rowIndex}]`);
  const key = row.startPointKey;
  if (key !== undefined && typeof key !== "string" && typeof key !== "number") {
    throw new FireV2ResearchSchemaError(`caseList[${rowIndex}].startPointKey must be text or number`);
  }
  const rawPath = row.path;
  if (!Array.isArray(rawPath) || rawPath.length < 2 || rawPath.length > 1_000) {
    throw new FireV2ResearchSchemaError(`caseList[${rowIndex}].path must contain 2-1000 points`);
  }
  return {
    row_index: rowIndex,
    start_point_key: key === undefined ? null : key,
    start_point_info: text(row.startPointInfo, `caseList[${rowIndex}].startPointInfo`, true),
    // Existing observations consistently use [latitude, longitude] here.
    start_point: optionalCoordinate(row.startPoint, `caseList[${rowIndex}].startPoint`, "lat-lng"),
    path: rawPath.map((point, pointIndex) => coordinate(point, `caseList[${rowIndex}].path[${pointIndex}]`, "lat-lng")),
  };
}

/** Parse only FireV2 features from an official response-shaped payload. */
export function parseFireV2Research(payload: unknown, observedAt = new Date().toISOString()): FireV2ResearchSnapshot {
  const envelope = record(payload, "response");
  if (envelope.status !== 200) throw new FireV2ResearchSchemaError("response status must be 200");
  const rawData = envelope.data;
  let data: unknown;
  try { data = typeof rawData === "string" ? JSON.parse(rawData) : rawData; } catch { throw new FireV2ResearchSchemaError("data is not valid JSON"); }
  const collection = record(data, "data");
  if (collection.type !== "FeatureCollection" || !Array.isArray(collection.features)) {
    throw new FireV2ResearchSchemaError("data must be a GeoJSON FeatureCollection");
  }
  const features: FireV2FeatureObservation[] = [];
  collection.features.forEach((value, featureIndex) => {
    const feature = record(value, `features[${featureIndex}]`);
    const properties = record(feature.properties, `features[${featureIndex}].properties`);
    if (properties.type !== "FireV2") return;
    const geometry = record(feature.geometry, `features[${featureIndex}].geometry`);
    if (geometry.type !== "Point") throw new FireV2ResearchSchemaError(`features[${featureIndex}] geometry must be Point`);
    const featureId = text(properties.featureId, `features[${featureIndex}].properties.featureId`);
    const point = coordinate(geometry.coordinates, `features[${featureIndex}].geometry.coordinates`, "lng-lat");
    const propertyPoint = properties.lat === undefined && properties.lng === undefined
      ? null
      : coordinate([properties.lat, properties.lng], `features[${featureIndex}].properties.lat/lng`, "lat-lng");
    const rows = properties.caseList;
    if (!Array.isArray(rows) || rows.length === 0) throw new FireV2ResearchSchemaError(`features[${featureIndex}].properties.caseList is invalid`);
    features.push({
      feature_index: featureIndex,
      feature_id: featureId,
      feature_id_stability: "unproven",
      geometry_point: point,
      property_point: propertyPoint,
      geometry_matches_property_point: propertyPoint === null || (point.latitude === propertyPoint.latitude && point.longitude === propertyPoint.longitude),
      case_list: rows.map(parseRow),
      incident_location: "not-inferred",
    });
  });
  return {
    source: "new-taipei-fire-v2-research",
    observed_at: new Date(observedAt).toISOString(),
    features,
    findings: [
      "GeoJSON geometry coordinates are interpreted as [longitude, latitude].",
      "caseList.startPoint and caseList.path are retained as observed [latitude, longitude] pairs.",
      "The point and feature metadata are operational vehicle/task positions; incident location is not inferred.",
      "featureId and startPointKey are opaque candidates; cross-refresh stability remains unproven.",
    ],
  };
}

export function compareFireV2Snapshots(before: FireV2ResearchSnapshot, after: FireV2ResearchSnapshot): FireV2SnapshotComparison {
  const blockers: string[] = [];
  if (before.source !== after.source) blockers.push("SOURCE_MISMATCH");
  const oldById = new Map(before.features.map((feature) => [feature.feature_id, feature]));
  const newById = new Map(after.features.map((feature) => [feature.feature_id, feature]));
  const retained = [...oldById.keys()].filter((id) => newById.has(id)).sort();
  const added = [...newById.keys()].filter((id) => !oldById.has(id)).sort();
  const removed = [...oldById.keys()].filter((id) => !newById.has(id)).sort();
  const changed = retained.filter((id) => JSON.stringify(oldById.get(id)) !== JSON.stringify(newById.get(id))).sort();
  return {
    comparable: blockers.length === 0,
    retained_feature_ids: retained,
    added_feature_ids: added,
    removed_feature_ids: removed,
    changed_feature_ids: changed,
    stability_conclusion: "unproven",
    coordinate_conclusion: "operational-point-only",
    blockers,
  };
}
