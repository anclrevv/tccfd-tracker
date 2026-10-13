# Taichung identity safety audit

Checked: 2026-10-14. Scope: `taichung-fire` (`TXG`) only. This is a
read-only code/fixture audit. It does not alter source keys, reconciliation,
production data, or deployment configuration. Repository evidence is combined
with a 2026-10-14 aggregate-only production D1 read. No individual incident,
address, raw payload, or source key was exported.

## Verdict summary

| Area | Verdict | Meaning |
| --- | --- | --- |
| A. Synthetic material and normalization | `RISK_UNRESOLVED` | The material is deterministic and deliberately preserves the Taichung legacy path, but there is no Taichung-specific uniqueness proof and the delimiter format is not injective for arbitrary source text. |
| B. In-snapshot key collision and `Map` dedupe | `COLLISION_CONFIRMED` (implementation hazard) | Two observations with equal material necessarily produce one source key, and `reconcile.ts` drops all but the last before its ambiguity detector. A natural official Taichung collision was not proven. |
| C. Key churn and mutable-field changes | `RISK_UNRESOLVED` | Location-only correction can be conservatively rekeyed; accepted-time, class, and type changes cannot use the candidate path and may split one logical incident into create/not-listed records. No Taichung longitudinal evidence distinguishes correction from a new incident. |
| D. Same-time controls and cross-page duplication | `RISK_UNRESOLVED` | Pagination is bounded and safe, but no Taichung natural same-time/same-location control or duplicate telemetry exists. Existing fixtures prove silent overlap collapse, not uniqueness. |
| E. Missing-streak and event safety | `PASS` (scoped) | Complete-listing, partial-listing, parser-failure, source-isolation, and threshold behavior are guarded by code and regression tests; identity churn can still produce truthful-looking but potentially split lifecycle events. |

Overall Taichung identity verdict: **`RISK_UNRESOLVED`**. The implementation
is fail-safe for incomplete listings and does not merge competing rows through
the candidate path, but there is insufficient source-specific evidence to call
the four-field synthetic tuple unique or to distinguish source corrections from
new cases. Do not change the production identity strategy based on this note.

## Aggregate production evidence

The source-scoped aggregate returned 37,248 recorded Taichung crawler runs
(32,280 successful), 11,991 stored cases (17 active), 289 location-change
events, 8 reappearances, and 17 identity-ambiguity events; 2 ambiguity events
were observed in the preceding 24 hours. A historical grouping by the current
four stored identity fields found zero repeated stored tuples.

This is useful operational evidence, but is **not** a uniqueness proof. An
exact synthetic-key collision can be lost by the pre-write `Map` before a
second case row exists to appear in this grouping. The aggregate has therefore
not changed the verdict from `RISK_UNRESOLVED`.

## A. Synthetic material and normalization

The Taichung synthetic material is:

```
acceptedAt | caseClass | caseType-or-empty | locationNormalized
```

`reconcileCases` passes an empty namespace for the default `taichung-fire`
source, intentionally retaining the legacy Taichung key algorithm. The digest
is SHA-256 and the complete digest is retained in `source_key`; the case id is
only a prefix of that digest. The database also declares `source_key UNIQUE`.
These properties make ordinary repeated observations deterministic, but they
do not demonstrate that different official incidents have different material.

Normalization evidence:

- accepted times are strictly parsed from Asia/Taipei wall time and converted
  to ISO UTC with second precision;
- class, type, location, and other text pass NFKC/whitespace normalization;
- empty case type becomes `null`, then the empty string in identity material;
- the Taichung municipality prefix is stripped in either traditional or
  simplified form before `locationNormalized` is used.

The join uses a literal `|` without escaping or length-prefixing. If an
identity-critical source field ever contains that character, distinct field
tuples can serialize to the same material. The parser does not reject it.
This is a deterministic format hazard, not evidence that the official source
currently emits such a value.

**Confidence:** high for the behavior; low for real-world uniqueness.

## B. Potential collisions masked by `Map` dedupe

Before any database read or write, reconciliation does:

```ts
const unique = [...new Map(identified.map((item) => [item.sourceKey, item])).values()];
```

The last observation with a duplicate key wins. The dropped observation is not
counted, does not produce `IDENTITY_AMBIGUITY`, and cannot contribute to the
current tuple count. Consequently, the later ambiguity branch cannot detect an
exact material collision: it sees only one row. This hazard applies both to
duplicate rows within one HTML page and to overlap between pages.

The D1 unique constraint would prevent two identical keys from being stored if
the dedupe were removed, but that would be a write failure rather than a safe
identity decision. The present behavior is silent data loss at the observation
boundary. A duplicate whose mutable status, units, or raw location differs is
especially unsafe because the winner silently determines the stored snapshot.

This is a **confirmed implementation hazard** from direct code inspection.
There is no retained Taichung production row-level evidence proving that two
legal official incidents have actually shared all four material fields, so the
natural-source collision verdict remains `RISK_UNRESOLVED`, not a claim about
historical production data.

## C. Source-key churn, location mutation, and type mutation

`changedEvents` records status, dispatch-unit, location, and reappearance
changes. It does not define events for accepted-time, case-class, case-type, or
source-key changes.

The one conservative rekey path is a synthetic observation with no official id
whose accepted time, class, and case type find exactly one existing candidate
in the same source. A location change can therefore update one existing row,
emit `LOCATION_CHANGED`, reset its missing streak, and retain one case record.
If there are multiple candidates, the code inserts a new row and emits
`IDENTITY_AMBIGUITY` rather than guessing.

The following changes do not use that candidate match because its lookup is
exact on accepted time, class, and type:

- accepted-time correction;
- class correction;
- case-type correction.

Those observations normally become a new source key and a new `CASE_CREATED`.
The old row may later become `CASE_NOT_LISTED`; there is no event linking the
two as a possible revision. This can be a false split, but it is preferable to
an automatic merge while source continuity is unknown. It also means that a
type mutation cannot be “fixed” by dropping case type: the existing identity
research explicitly records same-material negative controls where that would
false-merge distinct incidents.

No Taichung-specific adjacent-snapshot, reappearance, location-correction, or
case-type mutation evidence is retained in this checkout. Therefore churn is
not classified as confirmed revision or confirmed distinct cases.

**Confidence:** high for control flow; low for the logical interpretation of a
Taichung upstream mutation.

## D. Same-time controls and cross-page duplication

The repository has no Taichung natural control showing two simultaneous rows
with the same accepted time and normalized location. Existing cross-source
research controls demonstrate why this evidence matters, but must not be
presented as Taichung observations. The general reconcile tests exercise one
base row, location correction, missing/reappearance, source isolation, and
partial listings; they do not establish Taichung tuple uniqueness.

Pagination behavior is bounded and fail-closed:

- only same-origin, same-path page variants are accepted;
- every required page through the configured bound must be reachable;
- when the declared page count exceeds the bound, `listingComplete` is false;
- incomplete listings do not advance missing streaks;
- all page observations are combined before the source-key `Map` dedupe.

The official-pagination crawler test deliberately serves the same normal
fixture for page two and still expects three persisted rows, which proves that
cross-page exact overlap is collapsed before reconciliation. It does not count
duplicates or preserve a duplicate diagnostic. The source-probe pagination test
similarly verifies page and alias traversal, not identity uniqueness.

**Deterministic negative controls now retained:**

1. `test/taichung-identity-audit.test.ts` proves that two hypothetical rows
   with equal four-field material but different status/units receive the same
   legacy key. It is a collision condition, not a natural TXG claim.
2. The same test proves that a same-time row at a different location remains
   distinct, while a case-type correction changes the legacy key rather than
   being similarity-merged.
3. It also pins the literal-delimiter non-injectivity with deliberately
   synthetic text. That protects the audit finding without alleging that the
   official feed emits `|`.
4. Existing reconcile/crawler tests retain the location-only single-candidate,
   competing-candidate ambiguity, partial-listing, reappearance, and
   pagination safety controls. They do not turn an exact same-key duplicate
   into a diagnostic; that is the remaining implementation-risk finding.

The controls make the current behavior explicit, but they cannot prove source
uniqueness. Until decisive natural observations and a safe duplicate handling
design exist, the correct D verdict is `RISK_UNRESOLVED`.

## E. Missing-streak, event, and cross-source safety

For a complete successful listing, each active row not in `seenCaseIds` gets a
bounded missing streak. It becomes `NOT_LISTED` only at the configured
threshold and emits one `CASE_NOT_LISTED` event. A reappearing row resets the
streak and emits `CASE_REAPPEARED`. Observed rows reset their streak to zero.

When `listingComplete` is false, no missing-streak or not-listed update is
generated. Fetch/parser failures happen before reconciliation and therefore do
not advance missing state. The source filter on active rows, source-scoped
candidate lookup, and source namespace for non-default sources prevent one
municipality from driving another municipality's lifecycle.

Changed status, units, and location events are written in the same D1 batch as
the row update and are coalesced into outbox work. A location-only synthetic
rekey therefore has an auditable event path. A type/class/time churn-created
row instead has a normal `CASE_CREATED` path and may later create a
`CASE_NOT_LISTED` for the prior row; this is operationally safe from data
corruption but can inflate notification and lifecycle metrics. Exact duplicate
keys removed by the `Map` never enter either event path.

The scoped E verdict is `PASS` for missing-streak and event safety under the
validated complete/partial/error contracts, with the identity-churn caveat
above. It is not a pass on synthetic identity uniqueness.

## Evidence and limitations

Evidence inspected:

- `src/crawler/identity.ts`, `src/crawler/normalize.ts`;
- `src/cases/reconcile.ts`, `src/cases/events.ts`;
- `src/crawler/parser.ts`, `src/crawler/pagination.ts`, `src/crawler/fetch.ts`;
- Taichung registry/source note and migration `0001_initial.sql` / `0007_source_scope.sql`;
- `test/parser.test.ts`, `test/crawler.test.ts`, `test/source-probe.test.ts`,
  and `test/reconcile.test.ts`;
- existing sanitized identity research notes (used only for methodology and
  controls, not as Taichung production evidence).
- one source-scoped aggregate D1 projection on 2026-10-14 (counts only; no
  case identifiers, locations, or event payloads returned).

The audit adds no executable production behavior. The repository's full test
gate was run by the orchestrator after P0 and passed (41 files, 346 tests);
this note does not claim a separate Taichung runtime experiment.
No individual production incident, address, raw HTML body, or production D1
row was copied into this note.

## Safe next step

Keep `taichung-fire` on its existing production identity path. Collect only
sanitized, source-scoped aggregate evidence for duplicate material, maximum
simultaneous rows, key switches, location/type/time mutations, page overlap,
missing streaks, and ambiguity events. Promote any future identity change only
after the negative controls above pass and natural Taichung evidence is
available; do not infer proof from a clean short window or from a reduced
false-split count.
