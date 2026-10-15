# Taipei and Pingtung observation location evidence

This note records the location gate for the map-only observation prototypes.
It is based on the existing bounded source probes, the Taipei diagnostic JSON
parser, the Pingtung diagnostic table parser, and sanitized fixtures. No new
official probe was needed for this decision.

## Taipei (`taipei-fire`)

The public response contains `fuzzyX`/`fuzzyY` and, for some rows,
`csX`/`csY`. The response and the public page do not declare a source CRS or a
public display precision for those fields. The values are therefore retained
as observed source fields by diagnostics only; they are not interpreted as
WGS84 latitude/longitude and do not produce a `LiveObservationCoordinate`.

The source-scoped gate in `src/observations/location-evidence.ts` requires a
future declaration to provide `source_crs: "WGS84"`, `public_precision`, and a
provenance reference before validating a coordinate. The current Taipei
adapter has no such declaration and remains `location: null`.

## Pingtung (`pingtung-fire`)

The official `News119` table exposes a text `發生地點` field and a
minute-precision `受理時間`. The address is useful for the display label but
does not establish a coordinate or a safe public precision. The gate therefore
always returns `location: null` for the current source contract; it performs no
implicit geocoding and stores no raw address in its evidence result.

## Invariants

- Numeric plausibility is not provenance. Taipei projected-looking values
  cannot become latitude/longitude without a verified CRS and precision.
- A source address is not a coordinate. Pingtung remains null until the
  source publishes a safe, verified location contract.
- The evidence result is source-scoped, bounded, and fail-closed; it is not a
  case identity, persistence record, or reconciliation input.
