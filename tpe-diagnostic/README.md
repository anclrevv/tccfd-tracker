# TPE diagnostic observer

This is a separate Cron Worker and D1 database for **identity evidence only**. It is not a source adapter, Collector source, Shadow ingest, or production case lifecycle. Its only network request is the official anonymous `POST https://service119.tfd.gov.tw/service119/citizenCase/caseList`. It has no public route (`workers_dev=false`, no custom routes), no production D1 binding, no Collector credential, and no Telegram binding.

The official page uses an EasyUI datagrid with `pagination:false` and a random `t` form field. The observer polls once per minute. It enforces HTTPS, no redirects, a 20-second timeout, JSON content type, a 512 KiB body limit, required row fields and field types, and a 200-row diagnostic ceiling to keep a D1 observation batch bounded. Fetch, HTTP, JSON, schema and completeness failures are recorded as diagnostic outcomes; none is interpreted as an empty case snapshot.

Each valid observation retains the full anonymous public API rows, response SHA-256, byte count, content type, row and top-level key fingerprints, and `total`/row count. Raw observations and candidate state are removed after 21 days in batches. Decisive collision, location mutation, schema and completeness signals are copied to a separate sanitized evidence table, capped at 200 records; precise `csPlace` and coordinates are never copied there. The observer stores only the data the anonymous official API returned. Diagnostic labels have no relationship to `case_events`.

Candidate levels are C1 `inTime`, C2 `inTime+dpKdid`, C3 C2 plus `csKindName+csCodeName`, and C4 C3 plus `csPlaceFuzzy`. A C4 collision rejects that composite immediately. A collision-free period, even 14 days, never automatically accepts a production identity. The CLI report exposes aggregate evidence only:

```bash
pnpm tpe:diagnostic-report
pnpm tpe:diagnostic-report -- --local
```

## Isolated deployment

The `EVIDENCE` binding in `wrangler.jsonc` must point to the dedicated `tccfd-tpe-diagnostic` D1 ID, never `tcfd-tracker-production`. Apply only `tpe-diagnostic/migrations/` to that D1. Deploy only this config. Before enabling the Cron, verify the binding ID and that there are no routes or production bindings. Never add this module to `src/index.ts`, `INGEST_SOURCE_IDS`, `PUBLIC_SOURCE_IDS`, Collector source lists, or the main Worker Cron. The diagnostic database has no case, event, reconciliation, geocode, or notification tables.

If observation quality degrades, inspect `outcome`, `error_code`, schema fingerprints, `TPE_CONTRACT_CHANGED` and pinned evidence. `TPE_VALID_EMPTY_CANDIDATE` is a clue for review, not a source empty contract. Long-term acceptance requires human review of collisions, simultaneous cases, status/location changes, disappearance/reappearance, multi-day behavior, completeness, and real empty behavior.
