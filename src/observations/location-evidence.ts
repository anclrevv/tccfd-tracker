import { validateCoordinate } from "./adapters";
import type { LiveObservationCoordinate } from "./contracts";

/**
 * Location evidence is deliberately separate from the live observation
 * adapter.  A source field can be useful for display and still be unsafe to
 * treat as a public coordinate.  These results contain only field names and
 * a bounded reason; they never retain an address or source coordinate value.
 */
export type LocationEvidenceReason =
  | "NO_COORDINATE_FIELD"
  | "PROJECTED_COORDINATES_WITHOUT_VERIFIED_CRS"
  | "SOURCE_COORDINATES_WITHOUT_VERIFIED_PUBLIC_PRECISION"
  | "TEXT_ADDRESS_WITHOUT_VERIFIED_PUBLIC_PRECISION"
  | "NO_PUBLIC_ADDRESS";

export type ObservationLocationSourceId =
  | "taipei-fire"
  | "pingtung-fire"
  | "taoyuan-fire"
  | "chiayi-city-fire";

export interface UnverifiedLocationEvidence<SourceId extends ObservationLocationSourceId> {
  source_id: SourceId;
  /** A coordinate is not emitted until the source contract is verified. */
  location: null;
  source_crs: null;
  public_precision: null;
  provenance: "OFFICIAL_FIELD_UNVERIFIED";
  observed_fields: readonly string[];
  reason: LocationEvidenceReason;
}

export interface TaipeiVerifiedCoordinateDeclaration {
  source_id: "taipei-fire";
  /** Taipei must explicitly publish WGS84 before values can be used as lat/lon. */
  source_crs: "WGS84";
  public_precision: "ROAD" | "DISTRICT";
  latitude: number;
  longitude: number;
  /** A stable reference to the reviewed official contract or documentation. */
  provenance_ref: string;
}

function record(value: unknown): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error("Location evidence must be an object");
  }
  return value as Record<string, unknown>;
}

/**
 * Taipei currently exposes fuzzyX/fuzzyY (and occasionally csX/csY) as map
 * input, but the public contract does not declare their CRS or display
 * precision.  Even values that happen to be numerically plausible latitude
 * and longitude must therefore remain unverified.
 */
export function inspectTaipeiLocationEvidence(value: unknown): UnverifiedLocationEvidence<"taipei-fire"> {
  const row = record(value);
  const observedFields = ["fuzzyX", "fuzzyY", "csX", "csY"]
    .filter((field) => Object.prototype.hasOwnProperty.call(row, field));
  let reason: LocationEvidenceReason = "NO_COORDINATE_FIELD";
  if (observedFields.includes("fuzzyX") || observedFields.includes("fuzzyY")) {
    reason = "PROJECTED_COORDINATES_WITHOUT_VERIFIED_CRS";
  } else if (observedFields.includes("csX") || observedFields.includes("csY")) {
    reason = "SOURCE_COORDINATES_WITHOUT_VERIFIED_PUBLIC_PRECISION";
  }
  return {
    source_id: "taipei-fire",
    location: null,
    source_crs: null,
    public_precision: null,
    provenance: "OFFICIAL_FIELD_UNVERIFIED",
    observed_fields: observedFields,
    reason,
  };
}

/**
 * Pingtung's five-column table contains a text address only.  Until the
 * source publishes a verified precision/coordinate contract, the address is
 * evidence for a label, never a coordinate input or geocoding instruction.
 */
export function inspectPingtungLocationEvidence(value: unknown): UnverifiedLocationEvidence<"pingtung-fire"> {
  const row = record(value);
  const location = row.location;
  const hasAddress = typeof location === "string" && location.trim().length > 0;
  return {
    source_id: "pingtung-fire",
    location: null,
    source_crs: null,
    public_precision: null,
    provenance: "OFFICIAL_FIELD_UNVERIFIED",
    observed_fields: hasAddress ? ["location"] : [],
    reason: hasAddress ? "TEXT_ADDRESS_WITHOUT_VERIFIED_PUBLIC_PRECISION" : "NO_PUBLIC_ADDRESS",
  };
}

function inspectTextLocationEvidence<SourceId extends "taoyuan-fire" | "chiayi-city-fire">(
  sourceId: SourceId,
  value: unknown,
): UnverifiedLocationEvidence<SourceId> {
  const row = record(value);
  // TAO/CYI parser rows use `locationRaw`; accepting the official `location`
  // spelling as well keeps this inspector useful with compact source fixtures.
  // This is a source-contract quarantine, not a parser or geocoder.
  const field = typeof row.locationRaw === "string" ? "locationRaw"
    : typeof row.location === "string" ? "location" : null;
  const hasAddress = field !== null && (row[field] as string).trim().length > 0;
  const observedFields = hasAddress && field !== null ? [field] : [];
  return {
    source_id: sourceId,
    location: null,
    source_crs: null,
    public_precision: null,
    provenance: "OFFICIAL_FIELD_UNVERIFIED",
    observed_fields: observedFields,
    reason: hasAddress ? "TEXT_ADDRESS_WITHOUT_VERIFIED_PUBLIC_PRECISION" : "NO_PUBLIC_ADDRESS",
  };
}

/**
 * Taoyuan exposes a text 發生地點 column.  The existing background geocoder
 * is for persisted Case rows only; it is not a safe coordinate pathway for
 * short-lived observations, so this result always remains location-null.
 */
export function inspectTaoyuanLocationEvidence(value: unknown): UnverifiedLocationEvidence<"taoyuan-fire"> {
  return inspectTextLocationEvidence("taoyuan-fire", value);
}

/**
 * Chiayi City exposes a text 案發地點 column but no source coordinate or
 * public precision contract.  Keep the map-only observation unlocated.
 */
export function inspectChiayiCityLocationEvidence(value: unknown): UnverifiedLocationEvidence<"chiayi-city-fire"> {
  return inspectTextLocationEvidence("chiayi-city-fire", value);
}

/**
 * Future Taipei coordinate declarations must carry all three provenance
 * controls.  This is intentionally not used by the current adapter: there
 * is no verified declaration to pass here today.
 */
export function validateTaipeiVerifiedCoordinate(value: unknown): LiveObservationCoordinate {
  const row = record(value);
  if (row.source_id !== "taipei-fire" || row.source_crs !== "WGS84" ||
      (row.public_precision !== "ROAD" && row.public_precision !== "DISTRICT") ||
      typeof row.provenance_ref !== "string" || row.provenance_ref.trim().length === 0) {
    throw new Error("Taipei coordinate provenance is not verified");
  }
  const coordinate = validateCoordinate({
    latitude: row.latitude,
    longitude: row.longitude,
    precision: row.public_precision,
  });
  if (!coordinate) throw new Error("Taipei coordinate declaration is missing");
  return coordinate;
}
