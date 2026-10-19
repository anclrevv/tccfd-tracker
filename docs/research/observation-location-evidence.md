# TPE / PIF / TAO / CYI observation location evidence

This note records the location gate for the map-only observation prototypes.
It is based on the existing bounded source probes, the Taipei diagnostic JSON
parser, the Pingtung diagnostic table parser, the validated TAO multipage
parser, the CYI fragment parser, and sanitized fixtures. No new official probe
was needed for this decision.

## Taipei (`taipei-fire`)

The public response contains `fuzzyX`/`fuzzyY` and, for some rows,
`csX`/`csY`. The response and the public page do not declare a source CRS or a
public display precision for those fields. The values are therefore retained
as observed source fields by diagnostics only; they are not interpreted as
WGS84 latitude/longitude and do not produce a `LiveObservationCoordinate`.
The reviewed official front-end selects the fuzzy or more detailed pair as map
input (depending on case type and `fuzzyAble`) and calls the map with those
values, but that behavior is not a CRS or public-precision declaration.

The source-scoped gate in `src/observations/location-evidence.ts` requires a
future declaration to provide `source_crs: "WGS84"`, `public_precision`, and a
provenance reference before validating a coordinate. The current Taipei
adapter has no such declaration and remains `location: null`.

On 2026-10-20, the official `accCase` public page was rechecked. Its JavaScript
explicitly publishes 12 Leaflet latitude/longitude `districtCenters` as a
fallback when a row cannot be safely placed. The same page comments that its
case point icon is intentionally not displayed. TWFET therefore uses only
these public *district representative points* for Taipei `LIVE_UNRESOLVED`
map markers, through `src/api/taipei-district-centers.ts`. It does **not**
convert or publish `csX/csY` or `fuzzyX/fuzzyY`, geocode the text location, or
claim an incident coordinate. Unknown districts remain unlocated. The API
marks the coordinate `DISTRICT` / `OFFICIAL_DISTRICT_CENTER`, and the map
labels it “行政區代表點，非案件發生位置”. This is a presentation fallback, not a change
to observation location provenance or permanent case identity.

## Pingtung (`pingtung-fire`)

The official `News119` table exposes a text `發生地點` field and a
minute-precision `受理時間`. The address is useful for the display label but
does not establish a coordinate or a safe public precision. The gate therefore
always returns `location: null` for the current source contract; it performs no
implicit geocoding and stores no raw address in its evidence result.

## Taoyuan (`taoyuan-fire`)

The validated server-rendered multipage listing exposes a text `發生地點`
(`locationRaw`) field and no coordinate field, CRS declaration, or public
display precision. The existing background Nominatim path is explicitly scoped
to persisted Case rows and its geocode cache; it is not an observation source
contract and cannot be applied to a short-lived row. The TAO evidence gate
therefore records only the field name and returns `location: null`.

## Chiayi City (`chiayi-city-fire`)

The validated fire-only fragment exposes a text `案發地點` (`locationRaw`)
field. The source contract has no coordinate field, CRS declaration, or public
display precision. Although a text address can be useful for a persisted Case
geocoding query, it does not make an observation coordinate source-safe. The CYI
evidence gate therefore records only the field name and returns `location:
null`.

## Invariants

- Numeric plausibility is not provenance. Taipei projected-looking values
  cannot become latitude/longitude without a verified CRS and precision.
- A source address is not a coordinate. Pingtung remains null until the
  source publishes a safe, verified location contract.
- A persisted-Case geocoder is not an observation coordinate contract. TAO and
  CYI remain null; no Nominatim query is queued from these map-only rows.
- The evidence result is source-scoped, bounded, and fail-closed; it is not a
  case identity, persistence record, or reconciliation input.
