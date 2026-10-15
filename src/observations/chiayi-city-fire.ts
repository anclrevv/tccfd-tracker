import { parseChiayiCityHtml } from "../sources/adapters/chiayi";
import { sourceDefinition } from "../sources/registry";
import type { LiveObservation, LiveObservationSnapshot } from "./contracts";
import {
  createLiveObservationSnapshot,
  observationLabel,
  observationSnapshotTimes,
  type ObservationSnapshotOptions,
} from "./adapters";

const SOURCE = sourceDefinition("chiayi-city-fire");

/**
 * Parse the validated 嘉義市 fire-only HTML fragment into a short-lived,
 * map-only research snapshot. The parser is intentionally city-specific: it
 * accepts the legally observed empty marker only for CYI and never broadens
 * that contract to 嘉義縣 or other coverage.
 */
export function parseChiayiCityLiveObservationSnapshot(
  body: string,
  options: ObservationSnapshotOptions = {},
): LiveObservationSnapshot {
  const parsed = parseChiayiCityHtml(body);
  const times = observationSnapshotTimes(options);
  const sourceUrl = options.sourceUrl ?? SOURCE.fetchUrl;
  const observations = parsed.observations.map((row, index): LiveObservation => ({
    observation_id: `chiayi-city-fire:${times.observedAt}:${index}`,
    source_id: "chiayi-city-fire",
    observed_at: times.observedAt,
    expires_at: times.expiresAt,
    label: observationLabel(row.acceptedAtRaw, row.caseClassRaw, row.caseTypeRaw,
      row.locationRaw, row.dispatchUnitsRaw, row.rawStatus),
    location: null,
    source_url: sourceUrl,
  }));
  return createLiveObservationSnapshot("chiayi-city-fire", observations, times);
}

/** Alias retained for callers that name the source rather than the surface. */
export const parseChiayiCityFireSnapshot = parseChiayiCityLiveObservationSnapshot;

