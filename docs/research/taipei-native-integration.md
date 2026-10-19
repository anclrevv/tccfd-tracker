# Taipei native integration status

## Contract

`taipei-fire` now has a source-scoped `taipei-json` adapter for the verified
anonymous POST contract at `service119.tfd.gov.tw/service119/citizenCase/caseList`.
The adapter sends only the documented `t` form field, enforces HTTPS, a bounded
JSON response, the `total === rows.length` completeness rule, a 200-row limit,
and fails closed for unknown schema or an unverified empty response.

The adapter maps the official time, class, type, status, and fuzzy place fields
into the existing case observation contract. `sourceCaseId` remains null:
`dpKdid` is not treated as an official case identifier, and the fuzzy coordinate
fields are not exposed as precise incident coordinates.

## Identity model

The retained Taipei evidence includes a real C4 collision. Two rows can share
the same synthetic tuple while representing distinct official rows. Taipei is
therefore configured as the generic `LIVE_UNRESOLVED` identity mode. The
Collector and direct crawler retain every validated row in one bounded latest
snapshot; neither calls `reconcileCases` for this mode. The snapshot-row key is
`snapshot_version + row_ordinal` and expires when the next snapshot replaces it.

This is intentionally not a new identity algorithm. It prevents false merges;
it does not claim a permanent cross-snapshot identity for unresolved rows.
The existing `validateTaipeiIdentity` remains a conservative guard if Taipei
is ever deliberately changed back to `TRACKED`; both crawler and Collector
paths validate identity for every source in that mode.

## Unified live snapshot contract

`migrations/0014_live_unresolved_case_snapshots.sql` adds a single-row-per-source
table to the existing D1. It stores only normalized public display fields,
official fuzzy location text, timestamps, row count, snapshot version, and a
content hash. Newest-only atomic upsert rejects an older `observed_at`; a
Taipei parser failure or unverified empty listing does not replace the last
valid snapshot. Snapshots are fresh for five minutes and are no longer served
after fifteen minutes. The unified `/api/v1/cases` response marks each row as
`TRACKED` or `LIVE_UNRESOLVED`. Cursor pages pin the snapshot version and return
`409 SNAPSHOT_CHANGED` if it changes or expires between pages. Detail, event,
statistics, and notification paths remain backed only by tracked case tables.

## Readiness

The registry describes `taipei-fire` as an enabled adapter capability, but
runtime ingestion and visibility are still controlled solely by the existing
`INGEST_SOURCE_IDS`, `COLLECTOR_SOURCE_IDS`, and `PUBLIC_SOURCE_IDS`. Production
is unchanged unless those runtime allowlists are explicitly changed. The
source is **unified live-ready but history-gated**: current rows can appear in
the existing list without pretending to have permanent case history. No
production allowlist, D1 data, identity rule, or reconciliation behavior is
changed here.
