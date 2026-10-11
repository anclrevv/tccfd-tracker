# Identity evidence research

This directory contains diagnostic-only tools for source identity research. It is
deliberately outside the production ingestion, reconciliation and public API paths.

`capture.mjs` stores only bounded, sanitized anomaly evidence. It rejects common
secret/raw-body fields, uses `0700` directories and `0600` files, writes atomically,
deduplicates by a canonical SHA-256 evidence hash, removes abandoned partial files,
and retains at most 21 days, 200 files, or 20 MiB by default.

Supported triggers are intentionally narrow:

- `CASE_KEY_CHANGE_CANDIDATE`
- `CASE_TYPE_MUTATION`
- `LOCATION_MUTATION`
- `IDENTITY_AMBIGUITY`
- `SCHEMA_DRIFT`
- `PAGINATION_DRIFT`
- `UNEXPECTED_EMPTY`

Captures are research evidence, not case events. They must never be used to create,
merge, reconcile, publish or notify about a production case. A capture failure is
isolated from the caller and returns `FAILED`; it must not change source ingestion.

Run the standalone safety tests with `pnpm identity:capture-test`. The file uses
the `node-test` suffix so the Worker Vitest pool does not accidentally collect a
filesystem-only Node test.
