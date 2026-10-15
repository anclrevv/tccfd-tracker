import { parseTaoyuanSnapshotBody } from "../sources/adapters/taoyuan-contract";
import { sourceDefinition } from "../sources/registry";
import type { LiveObservation, LiveObservationSnapshot } from "./contracts";
import {
  createLiveObservationSnapshot,
  observationLabel,
  observationSnapshotTimes,
  type ObservationSnapshotOptions,
} from "./adapters";

const SOURCE = sourceDefinition("taoyuan-fire");

/**
 * Parse a complete, already captured TAO snapshot into the map-only research
 * surface. This deliberately does not fetch the official endpoint. The
 * complete bundle parser rejects partial pagination, unknown empty pages, and
 * schema drift before any row is projected.
 */
export function parseTaoyuanLiveObservationSnapshot(
  body: string,
  options: ObservationSnapshotOptions = {},
): LiveObservationSnapshot {
  const parsed = parseTaoyuanSnapshotBody(body, SOURCE);
  const times = observationSnapshotTimes(options);
  const sourceUrl = options.sourceUrl ?? SOURCE.fetchUrl;
  const observations = parsed.observations.map((row, index): LiveObservation => ({
    // This is intentionally snapshot-scoped: it is not a durable source or
    // incident identity, and no cross-poll relationship may be inferred.
    observation_id: `taoyuan-fire:${times.observedAt}:${index}`,
    source_id: "taoyuan-fire",
    observed_at: times.observedAt,
    expires_at: times.expiresAt,
    label: observationLabel(row.acceptedAtRaw, row.caseClassRaw, row.caseTypeRaw,
      row.locationRaw, row.dispatchUnitsRaw, row.rawStatus),
    location: null,
    source_url: sourceUrl,
  }));
  return createLiveObservationSnapshot("taoyuan-fire", observations, times);
}

/** Alias retained for callers that name the source rather than the surface. */
export const parseTaoyuanFireSnapshot = parseTaoyuanLiveObservationSnapshot;

