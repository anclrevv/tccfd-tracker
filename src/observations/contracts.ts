/**
 * A short-lived, map-only record from an official source that lacks a verified
 * immutable incident identifier.  It is deliberately not a Case and must
 * never be passed to reconciliation or the public case/statistics APIs.
 */
export interface LiveObservationCoordinate {
  latitude: number;
  longitude: number;
  /** Public display precision of this coordinate, never inferred. */
  precision: "ROAD" | "DISTRICT";
}

export interface LiveObservation {
  /** Stable only within the source snapshot; never an incident ID. */
  observation_id: string;
  source_id: "taipei-fire" | "pingtung-fire" | "taoyuan-fire" | "chiayi-city-fire";
  observed_at: string;
  expires_at: string;
  label: string;
  location: LiveObservationCoordinate | null;
  source_url: string;
}

export interface LiveObservationSnapshot {
  kind: "LIVE_OBSERVATION";
  source_id: LiveObservation["source_id"];
  observed_at: string;
  expires_at: string;
  stale: boolean;
  observations: readonly LiveObservation[];
}

/** Guardrail used by adapters and integration tests. */
export function isLiveObservationSnapshot(value: LiveObservationSnapshot): boolean {
  return value.kind === "LIVE_OBSERVATION"
    && value.observations.every((entry) => entry.source_id === value.source_id
      && entry.observed_at === value.observed_at
      && entry.expires_at === value.expires_at);
}
