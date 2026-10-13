# Taipei identity comparison and blocked-source decision

Checked: 2026-10-14. Scope: `taipei-fire` (`TPE`) and a comparison with the
existing `taichung-fire` (`TXG`) synthetic identity. This is a read-only
research note. It does not add an adapter, change source keys, alter
reconciliation or migrations, or enable TPE ingestion.

## Decision

Keep Taipei **Diagnostic / `TPE_IDENTITY_BLOCKED`**. The previously promising
four-field candidate is rejected as a universal identity because the
long-term observer retained one decisive same-snapshot collision: two distinct
official rows produced the same C4 candidate at
`2026-10-10T14:51:04.869Z`. A later period without another collision would not
undo that counterexample and must not be used to re-accept C4.

There is no verified official stable incident/row ID, detail parameter, or
separate immutable second-resolution identifier in the observed anonymous
contract. `inTime` has second-level precision, but it is an event time rather
than an ID; the C1/same-second collisions and the C4 collision demonstrate that
precision alone is insufficient.

## Public contract and evidence boundary

The public page is [Taipei Fire Bureau 119 live case information](https://service119.tfd.gov.tw/service119/accCase).
Its anonymous case-list request is:

```
POST https://service119.tfd.gov.tw/service119/citizenCase/caseList
Content-Type: application/x-www-form-urlencoded
body: t=<random value>
```

The response observed by the bounded probes is an object with `total` and
`rows`. The row-key union is:

```
inTime, dpKdid, csKindName, csCodeName, caseStatus,
csPlaceFuzzy, fuzzyAble, fuzzyX, fuzzyY, csPlace, csX, csY
```

The first seven fields are strings; `fuzzyX` and `fuzzyY` are finite numbers;
the precise `csPlace`, `csX`, and `csY` fields occur only in some rows. The
official page's visible result headings are受理時間, 案類, 發生地點, and
執行狀況. The public UI and the inspected scripts showed no case-detail link
or request carrying a row identifier. `dpKdid` is a classification value,
not an incident identifier.

The repository's discovery record and isolated observer are the primary
evidence. The observer stores raw anonymous rows only in its separate,
short-retention Pi state; Git retains aggregate counts and a candidate hash,
not locations, coordinates, or row contents. The current aggregate fixture is
`test/fixtures/research/taipei-observer-evidence.json`; the decisive sanitized
record is `test/fixtures/research/taipei-c4-collision.json`.

## Long-term TPE observer result

The recovered 2026-10-06 through 2026-10-11 report contains:

| Measure | Aggregate |
| --- | ---: |
| Observations / successful | 7,207 / 7,206 |
| Row instances | 126,123 |
| Distinct C4 candidates | 2,199 |
| Collision groups reported at C1/C2/C3/C4 | 125 / 54 / 54 / 1 |
| Same-second pairs | 125 |
| Status transitions | 4,554 |
| Location-mutation candidates | 57 |
| Disappearances / reappearances | 2,204 / 20 |
| Schema changes | 46 |
| Completeness changes / valid-empty candidates | 0 / 0 |
| Official-ID candidates | none |

The report's collision counters are diagnostic aggregates, not a claim that
each counter represents a distinct underlying incident. The C4 case is
different: it is a retained real counterexample with two rows in one valid
snapshot, `candidateCount: 2`, `rowCount: 2`, and sanitized candidate digest
`3342afcb6000edfaf2e69f754844b5de2648f18e7230d08504c76a55dafe1a50`.

The observer labels the candidate levels as follows:

| Level | Candidate | What the evidence says |
| --- | --- | --- |
| C1 | `inTime` | Not unique: 125 same-second pairs were observed. |
| C2 | `inTime + dpKdid` | Not unique: 54 collision groups were reported. |
| C3 | C2 + `csKindName + csCodeName` | Not unique: 54 collision groups were reported. |
| C4 | C3 + `csPlaceFuzzy` | Rejected: two simultaneous rows shared it. |

The diagnostic implementation deliberately keeps collisions out of its
candidate-state map. It emits `DIAG_COLLISION` and pins level-4 evidence; it
never treats the last row as authoritative and never turns diagnostic
continuity into a production case merge.

## TXG comparison

TXG has a different public shape: a six-column HTML listing with accepted
time, class, type, location, dispatch unit, and status. No official ID was
found. Its existing legacy identity material is:

```
acceptedAt | caseClass | caseType-or-empty | locationNormalized
```

`acceptedAt` is parsed to an Asia/Taipei ISO timestamp with seconds. Class,
type, and location are whitespace/NFKC normalized; the municipality prefix is
removed from the location. Status and dispatch units are deliberately absent
from identity because they are mutable. The default `taichung-fire` path has
an empty source namespace for backward compatibility; other sources are
namespaced before hashing.

The difference is not that TXG's tuple is proven unique. The Taichung audit
classifies its source-specific uniqueness as `RISK_UNRESOLVED` and records a
confirmed implementation hazard: reconciliation deduplicates equal source
keys with a last-row-wins `Map` before its ambiguity detector. No natural TXG
collision was retained, but that absence is not a proof. TPE is stricter:
its closest analogue, C4, has an actual distinct-row collision and is
therefore rejected rather than merely unresolved.

| Question | TXG current tuple | TPE C1-C4 study |
| --- | --- | --- |
| Official stable ID | Not found | Not found; no candidate field in the 12-field union |
| Time precision | Seconds after normalization | Seconds in `inTime` |
| Candidate location | Normalized source location | Public fuzzy location (`csPlaceFuzzy`) |
| Mutable fields excluded | Status, dispatch units | Status, precise location/coordinates, row position |
| Natural collision result | None retained; uniqueness unresolved | C4 collision confirmed; candidate rejected |
| Completeness evidence | Bounded HTML pagination; incomplete listing fails closed | `total === rows.length` and no pagination clue; no observed drift |
| Production state | Existing legacy path only | Diagnostic; no adapter or Shadow ingestion |

Neither source should infer identity from a collision-free short window.

## Negative controls and what they exclude

The following controls are source evidence or explicit observer behavior, not
identity acceptance criteria:

1. **Status mutation.** A candidate stayed C4-stable while `caseStatus`
   changed from `已派遣` to `已出勤` over nine consecutive snapshots. Status
   cannot be identity material.
2. **Row-position mutation.** New rows entering and old rows leaving changed
   shared row indexes at least 18 times. Position is not an ID.
3. **Precise-field mutation.** `csPlace`, `csX`, or `csY` can change while
   C4 remains stable. These fields are not safe immutable identity, and the
   public UI uses the fuzzy location for display/map behavior.
4. **Fuzzy-location mutation.** A C3 match whose `csPlaceFuzzy` changed is
   diagnosed as a location mutation candidate; the changed C4 appears while
   the old C4 disappears. This is continuity evidence for research only, not
   an automatic merge.
5. **Same-second and C4 collision.** C1 already collides repeatedly, and the
   retained C4 collision proves that adding the observed class/type/fuzzy
   location fields still cannot distinguish every legal simultaneous row.
   Any strategy that drops type or location must also pass the existing
   synthetic-identity negative control in which two same-time, same-class,
   same-location rows have different case types; otherwise it would create a
   false merge.
6. **Missing/failed response.** Invalid JSON, schema drift, body-limit,
   transport failure, incomplete `total`/row count, and pagination clues are
   diagnostic failures or contract changes. They are never interpreted as an
   empty listing and never advance absence/reappearance state.
7. **Reappearance.** The observer records a reappearance candidate only after
   a prior absence of the same C4. That is useful evidence for a later alias
   study, not proof that the C4 is a logical incident ID.

## Completeness and list behavior

The official EasyUI datagrid was observed with `pagination:false` and a
`pageSize` setting, but a widget setting does not prove that the server returns
the full list. The observer consequently uses a narrow contract:

- `total` must be a non-negative safe integer and `rows` must be an array of
  at most 200 valid rows;
- a response is `complete` only when `total === rows.length`;
- any top-level key other than `total` and `rows`, or pagination-like key such
  as `page`, `pages`, `next`, `limit`, or `offset`, raises a pagination/contract
  clue;
- incomplete or contract-changed snapshots do not update candidate absence
  state; an empty response is a `TPE_VALID_EMPTY_CANDIDATE` clue, not a
  validated source-empty contract.

The recovered long-term report saw no completeness change and no valid-empty
candidate, but that only says the bounded period did not exercise those
branches. It is not evidence that the endpoint has a permanent complete-list
or empty-list guarantee.

## Mutations and lifecycle implications

The observer saw 4,554 status transitions, 57 location-mutation candidates,
and 20 reappearance candidates. A status update can preserve C4, but that is
only one mutable-field control. A fuzzy-location correction changes C4 and
therefore presents as one disappearance plus one appearance; it cannot be
merged safely without source continuity evidence. A reappearance may represent
the same incident returning to the list or a distinct later row that happens
to share the candidate, so it remains diagnostic.

Adopting C4 in production would also create a silent collision problem: two
rows in one snapshot would map to one key. The observer avoids this with
`uniqueRows` filtering and evidence pinning. Production reconciliation has a
different last-row-wins dedupe hazard for exact source-key collisions, as
documented by the TXG audit. Neither behavior is a safe basis for accepting a
known-colliding TPE key.

## Potentially safe alternatives

These are research options, not a proposal to enable TPE:

- **Official stable row/incident ID (preferred).** Use only after the source
  documents or demonstrates its scope, reset behavior, and stability across
  status/location changes and reappearance. Keep the source namespace in the
  key and reject duplicate IDs in one complete snapshot.
- **Official detail contract.** A public detail request carrying a stable
  incident number could supply the missing immutable link, but a URL or
  parameter that merely changes map display, query ordering, or workflow state
  is not sufficient.
- **Immutable composite with an official guarantee.** A tuple could be
  considered only if the source contract identifies every component as
  immutable and complete, and decisive same-time/same-location negative
  controls show distinct rows cannot collide. The existing C4 tuple fails this
  test and must remain rejected.
- **Diagnostic-only revision/alias evidence.** Preserve current source keys
  and case rows while recording a candidate relationship in an isolated
  research store. A possible location correction or reappearance may then be
  audited without changing case lifecycle or notifications.
- **Unresolved quarantine (current default).** Keep TPE outside ingestion and
  continue bounded aggregate observation; this is the only option supported by
  current evidence.

Row index, status, dispatch/category codes, map coordinates, response hash,
and a collision-free observation window are not safe alternatives.

## Decisive evidence required before reopening TPE identity

Reopen review only if at least one of these is obtained, and do not infer it
from “no new C4 collision”:

1. The anonymous official response adds a documented stable incident/row ID,
   or a public detail endpoint exposes one. Evidence must show the same ID
   across status changes, location corrections, disappearance/reappearance,
   and row reordering, while simultaneous rows have different IDs.
2. The source owner publishes a complete-list and identity contract that
   defines an immutable identifier and its retention/reset semantics, followed
   by bounded raw/fixture evidence validating those claims.
3. If no ID is available, a separately reviewed source-specific identity model
   must explain how it excludes legal simultaneous rows, pass all retained
   collision and mutation controls, and operate only in an isolated staging
   alias/revision table first. A reduced false-split count is not sufficient.

Until then, preserve `TPE_IDENTITY_BLOCKED`, the C4 collision fixture, and the
observer's fail-closed behavior. Do not create a Taipei adapter, add TPE to
`INGEST_SOURCE_IDS` or `PUBLIC_SOURCE_IDS`, or treat the endpoint's current
seconds field as an immutable case identifier.

## Evidence inspected

- `docs/source-discovery/taipei.md` (bounded anonymous endpoint and identity
  probes through 2026-10-12);
- `tpe-diagnostic/README.md`, `tpe-diagnostic/core.ts`, and
  `tpe-diagnostic/worker.ts` (contract guards, C1-C4 diagnostics,
  completeness, mutation, and reappearance behavior);
- `test/fixtures/research/taipei-observer-evidence.json` and
  `test/fixtures/research/taipei-c4-collision.json` (sanitized long-term
  aggregate and decisive collision evidence);
- `test/tpe-diagnostic.test.ts` (regression controls for schema, pagination,
  status/location changes, reappearance, and ID-field discovery);
- `src/crawler/identity.ts`, `src/crawler/normalize.ts`,
  `src/sources/registry.ts`, `src/sources/adapters/taichung.ts`,
  `docs/sources/taichung-fire.md`, and
  `docs/research/taichung-identity-audit.md` (TXG comparison);
- current anonymous official TPE page, checked conservatively on 2026-10-14:
  [public page](https://service119.tfd.gov.tw/service119/accCase). The response
  and script contract is from the bounded anonymous probes recorded above; no
  authenticated or private endpoint was used, and no high-frequency probing
  was performed.
