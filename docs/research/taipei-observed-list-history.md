# Taipei observed-list history and identity boundary

Taipei's public `caseList` response has no verified immutable case ID. A real
same-snapshot C4 collision proves that its time, unit, class, type, and fuzzy
location tuple is not unique. `LIVE_UNRESOLVED` therefore remains the correct
identity mode. This feature archives complete validated *list versions*, not
per-incident case histories.

## Storage and collision handling

Migration 0015 adds only `live_case_snapshot_history`,
`live_case_snapshot_contents`, and the source/time index. The existing signed
ingest and direct crawler write an immutable version for **every accepted
complete observation** in the same D1 batch as the latest snapshot. Identical
JSON lists share one content-addressed blob, preserving each polling time
without repeatedly storing the full payload. Every official row remains in
its original ordinal position, including rows with identical C4 or identical
display fields. Reordered rows have a different content hash; no ordinal is
reused as a cross-version identity. Failed, incomplete, out-of-order, or
unverified-empty fetches cannot create an archive version. Versions are archived
only while the source is Public; a future Shadow-to-Public promotion cannot
accidentally reveal earlier Shadow observations.

The historical API requires a Public `LIVE_UNRESOLVED` source, uses bounded
100-version keyset pages, validates stored row count and SHA-256, and applies
the *current* public location-precision policy to every row at read time.
The UI labels these as observed official lists and does not add them to
`cases`, `case_events`, formal statistics, or Telegram. Versions existing before
the migration cannot be reconstructed from the former latest-only table.

## Permanent per-case histories remain gated

When two rows are indistinguishable under all publicly available stable fields,
no deterministic algorithm can prove which row in a later snapshot belongs to
which earlier row. Automatically choosing a pairing can fabricate status
changes, false merges, or false splits. The safe rule is to keep the complete
list snapshots and mark row identity unresolved; a future one-to-one matcher
may emit only **candidate** links unless an independent official stable ID or
other decisive evidence becomes available. Candidate links must not create
`case_events` or permanent case IDs.

## Deployment and capacity gate

Apply 0015 only after a fresh, verified Production D1 backup and local upgrade
test; deploy the Worker with existing variables preserved. The first subsequent
successful complete snapshot begins the archive. Watch D1 storage and write
volume: content-addressed JSON limits redundant payload writes, but every
successful poll adds a small version row and D1 has a finite size limit.
Before a storage limit is approached, move immutable archive versions to a
separately reviewed long-term store rather than silently deleting history.
Rollback the Worker if needed without dropping 0015 or deleting accumulated
evidence. No backfill from unverified or raw historical payloads is permitted.
