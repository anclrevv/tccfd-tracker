# Conservative identity revision research

Checked: 2026-10-12. This document describes an offline research system. It does
not change production source keys, reconciliation, cases, events or lifecycle.

## Problem

TAO and CYI have no verified official incident identifier. Their current source
keys include fields such as case type or location which the official listing may
revise. A revision can therefore appear as a new key followed by the old key
leaving the listing. Removing mutable fields is not safe either: TAO contains a
decisive counterexample in which two incidents with the same accepted time,
class, location and dispatch units, but different types, overlap in time.

The research model separates three concepts:

1. an observed row in a particular snapshot;
2. the existing production source key;
3. an evidence-backed relationship which may or may not represent one logical
   incident.

A relationship never mutates production data. Similarity can nominate a pair,
but cannot merge it.

## Architecture

`src/research/identity/` is an offline TypeScript module with no imports from the
production ingestion or reconciliation entry points.

- `model.ts` defines source-scoped observations, snapshots, relationship evidence,
  impact reports and replay results.
- `analyzer.ts` validates complete successful snapshots, evaluates every 1→1,
  1→N, N→1 and N→N candidate edge, and emits auditable classifications.
- `replay.ts` deterministically compares the current grouping, a confirmed-only
  relationship strategy and an intentionally unsafe no-type strategy.
- `identity-research/capture.mjs` is the bounded evidence store. The standalone
  `identity-research/pi-capture.ts` runner validates TAO/CYI official responses
  and passes adjacent valid snapshots through the same analyzer and replay. It
  has no imports from reconciliation, D1, Collector submission, cases, events,
  outbox, or the production Worker entry point.

## Classification rules

| Classification | Required evidence | Production implication |
| --- | --- | --- |
| `CONFIRMED_REVISION` | Same verified official ID, or separately curated decisive evidence that excludes a legal concurrent incident | Candidate for a later source-specific staging design; no action now |
| `POSSIBLE_REVISION` | Plausible one-to-one continuity, but no decisive identifier/raw continuity | Keep observations separate |
| `CONFIRMED_DISTINCT_CASES` | Different official IDs or a verified overlap/negative control | Must never merge |
| `AMBIGUOUS` | Competing candidates or evidence supports more than one legal explanation | Quarantine relationship; keep separate |
| `INSUFFICIENT_EVIDENCE` | Too little immutable evidence | Keep separate |

Failed, incomplete, cross-source or scope-mismatched snapshots produce no
relationships. They are never interpreted as empty snapshots.

## Evidence inventory and impact

The sanitized fixtures under `test/fixtures/research/` were recovered from a
read-only D1 query log. Upstream HTML and complete source-key strings were not
retained and are explicitly not reconstructed.

| Source | Observed key switches | Possible revisions | Confirmed logical revisions | Other ambiguity |
| --- | ---: | ---: | ---: | --- |
| TAO | 21 | 21 | 0 | 1 location change candidate |
| CYI | 3 | 3 | 0 | No simultaneous-case evidence; max natural concurrency remained 1 |

Observed fact: each of the 24 pairs consists of two different stored case records,
with the second first seen about one polling interval after the first was last
seen. Research inference: they are strong revision candidates. They are not
confirmed duplicate logical incidents because the decisive upstream continuity
evidence is unavailable.

Current grouping therefore retains two logical records for every pair. The
confirmed-only replay does the same. The unsafe `DROP_CASE_TYPE` replay reduces
candidate splits, but it also merges the known TAO overlapping negative control;
that is a confirmed false merge and rejects this strategy.

The TAO `後寮二路 → 後興路二段` pair remains `POSSIBLE_REVISION` with a
`SOURCE_DATA_AMBIGUOUS` research conclusion: it may be a location correction or
a distinct incident. It must not be merged.

## Negative controls

Tests preserve:

- same-time/same-class TAO rows at different locations and dispatched units;
- overlapping TAO rows with the same time/class/location/units but different
  types;
- the existing PIF same-minute/same-class/same-location collision;
- cross-source TAO/CYI comparisons.

The analyzer either leaves these possible/ambiguous or marks a curated overlap as
confirmed distinct. It never produces a confirmed revision from similarity alone.

## Candidate approaches

| Approach | Correctness | Main risk | Verdict |
| --- | --- | --- | --- |
| Official stable ID | Highest | ID semantics/reset scope must still be verified | Preferred when available |
| Immutable composite | Simple | No currently observed field set excludes legal collision and revision | Not available |
| Conservative revision relationship | Auditable and reversible | Needs decisive source-specific evidence before any merge | Recommended research direction |
| Diagnostic-only alias | Can preserve hypotheses without changing cases | Complexity and misuse as authority | Useful only in isolated staging/research |
| Unresolved quarantine | Avoids false merge | Retains known false splits | Current safe default |

Rejected approaches include row position, dispatch units, status, a similarity
threshold, and simply dropping case type or location. All are mutable, ambiguous,
or have a real counterexample.

## Proposed future implementation stages

1. Capture bounded pre/post evidence when a key/type/location anomaly is detected.
2. Curate decisive source-specific revision and distinct-case controls.
3. Replay a proposed relationship policy against all controls and historical data.
4. Run an isolated staging alias table that does not alter source keys or events.
5. Compare created/not-listed/reappeared metrics and manually audit every merge.
6. Only after source-specific acceptance, design a reversible migration with the
   old identity path retained for rollback.

No source is ready for that staging step today. TAO still lacks confirmed logical
continuity, valid-empty evidence and status semantics. CYI lacks decisive
continuity and simultaneous-case evidence. The TPE/PIF Pi long-term aggregate
reports have now been recovered: TPE contains a decisive C4 collision and PIF
contains no new stable identifier or timestamp precision.

## Bounded evidence capture

The standalone capture helper accepts only seven narrow anomaly triggers. It
stores canonical JSON atomically in a `0700` directory with `0600` files,
deduplicates by SHA-256, rejects secret/raw-body fields, and defaults to 21 days,
200 files and 20 MiB. Corrupt, expired and abandoned partial files are cleaned;
cleanup errors remain visible. Capture failures return `FAILED` and cannot alter
ingestion. Evidence records carry an explicit provenance plus before/after
observation IDs, times, source keys, competing candidates and classification.
The deployable bundle runs under an independent Pi user timer and is never
connected to the production Collector.

Example sanitized record:

```json
{
  "source_id": "taoyuan-fire",
  "trigger_type": "CASE_TYPE_MUTATION",
  "snapshot_before_id": "before-1",
  "snapshot_after_id": "after-1",
  "changed_fields": ["case_type"],
  "research_classification": "POSSIBLE_REVISION"
}
```

## Pi observer evidence recovery

On 2026-10-12 the existing Raspberry Pi Connect session provided non-root,
read-only access to both bounded observer stores. The production Collector and
both observer timers remained active; both observer oneshot services most
recently exited successfully. TPE used 34 MiB, PIF used 57 MiB, and neither store
had files older than the 21-day retention boundary.

The aggregate reports are preserved as sanitized test fixtures. TPE reported
7,206 successful observations and one C4 collision containing two rows, so the
candidate is now `TPE_COMPOSITE_REJECTED`. PIF reported 6,459 successful
observations, no hidden ID and no second-level timestamp; its zero C4 collisions
in this window do not override the existing decisive collision fixture. Sixty
PIF schema-drift failures were correctly fail-closed rather than treated as an
empty listing.

The historical PIF drift window retained only `SCHEMA_DRIFT_ROW_3`, timestamps,
and aggregate counts. Its exact row shape cannot be reconstructed, so the root
cause remains `PIF_SCHEMA_DRIFT_CAUSE_UNRESOLVED`. The observer now retains only
a sanitized structural fingerprint for future failures: cell count, empty-cell
indexes, timestamp shape and attribute names. It omits cell text and raw HTML
from failure records and keeps the five-column parser guard unchanged.

No raw row, location text, credential, environment file, production case or
production D1 data was copied into Git. The existing TPE/PIF observer units were
left unchanged; this sprint installed only the isolated TAO/CYI capture unit and
timer, plus its mode-0700 local state directory. The two aggregate handoff JSON
reports remain the only sanitized historical evidence committed to Git.

## Pi capture operations

The isolated checkout is `/home/andrew/tccfd-identity-capture`; private state is
`/home/andrew/.local/state/tccfd-identity-capture`. The systemd user service and
timer live under `identity-research/systemd/`. The timer is staggered at minute
03 and every five minutes thereafter with a small randomized delay. A lock file
prevents overlap. Requests use a 20-second timeout, manual redirects and a 1 MiB
body cap; there is no retry storm.
Continuous identical parser/contract failures capture only their first evidence
record; later repetitions increment failure counters but are suppressed until a
valid snapshot clears the condition. This prevents a persistent upstream drift
from exhausting the 200-file cap in hours.

Canary and reporting commands:

```sh
systemctl --user start tccfd-identity-capture.service
systemctl --user status tccfd-identity-capture.service
node /home/andrew/tccfd-identity-capture/pi-capture.bundle.mjs report
```

Rollback preserves evidence: disable and stop only the new timer, then restore
the prior standalone bundle if needed. Do not touch `tccfd-collector.timer`, the
TPE/PIF observer timers, production environment files, or production D1.

## Test matrix

Automated coverage includes unchanged cases, type/location/status/dispatch
changes, row reorder, simultaneous similar cases, all candidate cardinalities,
disappearance/reappearance, source isolation, failure/incomplete snapshots,
historical TAO/CYI fixtures, PIF collision, deterministic replay, retention,
limits, permissions, corruption, interrupted writes, duplicate/concurrent
capture, capture/cleanup failure and restart-safe reporting.

## Public-readiness implication

TAO and CYI remain Shadow. TPE and PIF remain Diagnostic/identity blocked. A
reduced false-split count is not sufficient for promotion; a proposal must first
show no false merge on all negative controls and pass a separate source-specific
staging and rollback review.

## Formal case versus map-only observation

The research module also emits an `IdentityStabilitySummary` across adjacent
complete polls and a surface comparison. This makes the cross-poll question
explicit instead of treating a lower duplicate count as proof of identity. The
summary counts case-type and location mutation candidates, same-time/
same-location many-to-many edges, key switches, and key reappearances. A failed
or incomplete poll remains a blocked pair and is never treated as an empty
listing.

For both TAO and CYI, the sanitized replay still supports only `POSSIBLE_REVISION`
relationships for observed type changes (TAO: 21; CYI: 3), with no confirmed
official ID. TAO also retains a confirmed overlapping multi-case negative
control and an unresolved location mutation. Dropping case type would therefore
reduce apparent splits by accepting a known false merge. These observations
block a persisted formal Case and any lifecycle/event interpretation.

At most, a separate map-only `LIVE_OBSERVATION` research projection could show a
fresh source-scoped snapshot row with a short TTL. Such a projection would use
an observation ID only, fail closed on transport/parse/completeness failure, and
exclude reconciliation, history, events, analytics and case detail. It would
not assert continuity across polls and would not make TAO or CYI eligible for
the existing production `LIVE_OBSERVATION` contract. The safe recommendation is
therefore **formal case: blocked; map-only: conditional research only** until
source-scoped stable IDs or decisive revision/distinct-case evidence are
obtained and replayed through an isolated rollback-reviewed staging design.
