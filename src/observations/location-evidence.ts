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

export interface UnverifiedLocationEvidence<SourceId extends "taipei-fire" | "pingtung-fire"> {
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
