# Public identity safety audit

Checked: 2026-10-14. This is a read-only research record for the currently
configured PUBLIC sources, plus a comparison with the blocked Taipei source.
It records the evidence available at review time; it does not change source
keys, reconciliation, D1 rows, source lifecycle, Collector behavior, or
public visibility.

## Executive summary

The public service is operationally healthy, but none of its 12 listed
sources has a verified immutable official incident identifier in the reviewed
contract. They therefore use source-scoped synthetic material or, for legacy
Taichung, an intentionally un-namespaced backward-compatible synthetic key.
That design is deterministic, but it is not a mathematical uniqueness proof.

The review found no retained natural Taichung collision. It did find a
confirmed implementation hazard: two rows with the same synthetic key are
collapsed by a pre-write `Map`, so an exact collision could be hidden before
the ambiguity detector or D1 can report it. The correct Taichung result is
therefore **`TXG_IDENTITY_RISK_UNRESOLVED`**, not a pass or a claim of a live
collision.

Taipei remains **`TPE_IDENTITY_BLOCKED`**. Its C4 candidate has a decisive
same-snapshot collision in retained diagnostic evidence. A collision-free
period cannot reverse that counterexample.

## Evidence boundary and method

- Reviewed source registry, identity normalization, adapters, parser/pagination
  guards, reconciliation and the public-source predicate.
- Used one bounded, source-scoped aggregate-only production D1 projection for
  Taichung. It returned no case IDs, raw payloads, addresses, source keys, or
  event values.
- Reviewed sanitized fixtures and diagnostics. No production data was
  exported, and no official raw incident payload is committed here.
- Classifications describe observed evidence, not a promise that a feed can
  never collide.

## Taichung detailed audit

TXG material is `acceptedAt | caseClass | caseType-or-empty |
locationNormalized`, hashed with SHA-256. Status and dispatch units are
correctly excluded because they are mutable. A location-only correction can
be conservatively matched only where there is exactly one same-source,
same-time/class/type candidate; competing candidates remain ambiguous rather
than being merged.

The aggregate production projection recorded 37,248 crawler runs (32,280
successful), 11,991 stored cases (17 active), 289 location changes, 8
reappearances, and 17 ambiguity events. A grouping of stored fields found no
repeated tuple. That is useful, but cannot prove uniqueness because the
in-memory key dedupe occurs before an exact collision becomes a second stored
case.

Negative controls now make the boundaries executable:

- equal material with differing status/units yields the same synthetic key;
- a same-time observation at a different normalized location yields another
  key;
- a case-type change yields another key rather than an inferred merge; and
- delimiter ambiguity is demonstrated only with synthetic test text.

The exact-key last-row-wins behavior and the lack of a natural TXG collision
mean that any future identity redesign needs isolated replay, duplicate-key
diagnostics, and natural evidence before it can change production behavior.
See [the detailed TXG audit](taichung-identity-audit.md).

## Twelve-source identity matrix

| Source | Official stable ID | Current evidence classification | Primary limitation |
| --- | --- | --- | --- |
| TXG Taichung | No | `POTENTIAL_IDENTITY_RISK` | Exact key collisions could be hidden before persistence. |
| NAN Nantou | No | `INSUFFICIENT_EVIDENCE` | Minute-level time and unverified natural empty contract. |
| CHA Changhua | No | `INSUFFICIENT_EVIDENCE` | Limited natural lifecycle and valid-empty evidence. |
| TNN Tainan | No verified stable ID | `POTENTIAL_IDENTITY_RISK` | Time/class/location tuple and weak source-specific lifecycle evidence. |
| KHH Kaohsiung | No | `POTENTIAL_IDENTITY_RISK` | Display sequence is not identity; no same-time control. |
| ILA Yilan | No | `POTENTIAL_IDENTITY_RISK` | Valid empty is observed, but identity uniqueness remains unproven. |
| KEL Keelung | No | `POTENTIAL_IDENTITY_RISK` | Sequence/order is mutable; natural identity evidence is limited. |
| HSZ Hsinchu City | No | `POTENTIAL_IDENTITY_RISK` | No case-type field in the synthetic tuple. |
| MIA Miaoli | No | `POTENTIAL_IDENTITY_RISK` | No case-type field and limited lifecycle controls. |
| YUN Yunlin | No | `POTENTIAL_IDENTITY_RISK` | Annotation/sequence is deliberately rejected as identity. |
| CYQ Chiayi County | No | `POTENTIAL_IDENTITY_RISK` | Valid-empty and higher-concurrency evidence remain limited. |
| TTT Taitung | No | `LOW_OBSERVED_RISK` | Best bounded evidence of this group, but no official ID or valid-empty proof. |

Each classification includes source contract, timestamp/location precision,
pagination and empty behavior, observed evidence, confidence, and limitations
in [the supporting matrix](public-identity-matrix-evidence.md). In particular,
`LOW_OBSERVED_RISK` does **not** mean collision-free.

## Negative controls and safety controls

The audit preserves these safeguards:

1. Parser, transport, pagination, or completeness failure is not an empty
   listing and must not advance missing streaks.
2. Reconciliation is source-scoped; public API queries enforce the configured
   public-source allowlist, including case event detail.
3. Candidate matching does not automatically merge multiple candidates.
4. Partial listings do not cause `CASE_NOT_LISTED`; exact-key reappearance is
   distinct from an asserted operational redispatch.
5. Shadow and diagnostic sources stay outside public cases, events, history,
   analytics, and map/feed views.

Known test/control gaps are recorded in
[the negative-controls audit](public-identity-negative-controls.md). They are
research inputs, not permission to loosen the existing guards.

## Taipei comparison and decision

TPE's public API has no verified official ID, public detail parameter, or
immutable row ID. The long-running diagnostic observer recorded a real C4
collision: two rows in one valid snapshot had the same
`inTime + dpKdid + csKindName + csCodeName + csPlaceFuzzy` candidate. C1-C3
also collided repeatedly. Status, row index, coordinate fields, and a quiet
observation period are not safe replacements.

Consequently, no Taipei adapter, Shadow ingestion, or Public rollout is
permitted by this review. The only potentially safe next evidence is a
verified official stable ID/detail contract, or an independently reviewed
source-specific design that survives all retained collision and mutation
controls in isolation first. See [the TPE comparison](taipei-identity-comparison.md).

## Production impact and recommended next stage

This audit has **no production runtime impact**: no D1 schema/data change, no
Worker deployment, no identity/reconciliation change, no Collector change,
and no lifecycle/configuration change.

Recommended next stage:

1. Add isolated duplicate-key/cross-page-overlap telemetry and replay only
   after a separately reviewed design; do not silently alter current identity.
2. Capture bounded, source-scoped natural evidence for the highest-risk
   public synthetic sources: simultaneous same-tuple rows, type/location/time
   corrections, and pagination overlap.
3. Continue TPE diagnostic collection, but reopen identity review only when
   decisive official-ID or detail-contract evidence appears.
4. Keep TAO/CYI Shadow and TPE/PIF Diagnostic. This audit does not promote
   any source.

## Limitations

Production aggregates cannot reveal a collision that was discarded before a
case row was written. Conversely, a clean observation window is not proof of
future uniqueness. The safest conclusion is evidence-bounded: retain the
current fail-closed behavior, publish no claim of collision-free synthetic
identity, and require both deterministic negative controls and decisive
natural source evidence before changing it.
