# New Taipei FireV2 research proposal

Status: **research-only / `NWT_SEMANTIC_BLOCKED`** (2026-10-15)

This proposal is intentionally not an adapter and does not alter the source registry, feature flags, routing, dashboard, or production settings. It parses sanitized response-shaped fixtures only so that future evidence can be compared without silently turning an operational map layer into incident records.

## Observed contract

- The public rescue endpoint returns a wrapper with `status=200` and `data` containing a serialized GeoJSON `FeatureCollection`.
- `properties.type === "FireV2"` identifies the fire-vehicle presentation observed by the official UI. The parser keeps only these features and ignores `AmbulanceBack`.
- GeoJSON `geometry.coordinates` are `[longitude, latitude]`. In the sanitized observations, they equal `properties.lng/lat`; this establishes duplication, not incident meaning.
- `caseList.startPoint` and every `caseList.path` point are observed as `[latitude, longitude]` pairs. `path` is a route with at least two points; `startPointInfo` is vehicle text and `startPointKey` is an opaque row key.
- `featureId` and `startPointKey` are retained as opaque candidates. One short-interval observation can show retained IDs, but cannot prove that an ID is a stable official incident or vehicle identity across refreshes.

## Safety conclusions

The geometry point is an operational vehicle/task point, not a confirmed incident location. The parser therefore emits `incident_location: "not-inferred"` and never produces a case ID, case timestamp, case type, or incident coordinate. A retained feature ID with changed route/point is reported as a changed observation, not a revised incident.

## Re-opening criteria

FireV2 can be reconsidered only after bounded evidence supplies (1) an official explanation of point and path semantics, (2) a deterministic identity whose stability is demonstrated across independent refreshes, and (3) incident fields such as accepted time, incident type/status, and a complete-list contract. Until then, the textual case-feed track remains unavailable and no ingestion is proposed.
