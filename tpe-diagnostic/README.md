# TPE diagnostic observer

This is a **quarantined identity observer**, not a source adapter, Collector source, Shadow ingest, or production case lifecycle. The active observer is an independent non-root Pi user timer and local rolling store. It only requests the official anonymous `POST https://service119.tfd.gov.tw/service119/citizenCase/caseList`. It has no Collector endpoint, production D1 binding, credential, case write, or Telegram path.

An isolated Cloudflare Worker and D1 were initially provisioned, but three consecutive natural Worker fetches returned HTTP 530 while Pi fetched the same official API with HTTP 200. The Cloudflare Cron is **disabled**; the Worker has no public route and receives no Pi uploads. Its diagnostic D1 retains only those transport-failure records. Do not re-enable the Cron without revalidating Cloudflare source transport and avoiding duplicate observers.

The official page uses an EasyUI datagrid with `pagination:false` and a random `t` form field. The Pi observer polls once per minute. It enforces HTTPS, no redirects, a 20-second timeout, JSON content type, a 512 KiB body limit, required row fields and field types, and a 200-row diagnostic ceiling. Fetch, HTTP, JSON, schema and completeness failures are recorded as diagnostic outcomes; none is interpreted as an empty case snapshot.

Each valid observation retains the full anonymous public API rows, response SHA-256, byte count, content type, row and top-level key fingerprints, and `total`/row count. Raw observations are stored in daily JSONL files mode 600 under a mode 700 directory; files older than 21 days are removed. Decisive collision, location mutation, schema and completeness evidence is stored atomically in a bounded local state file (200 pinned keys); precise `csPlace` and coordinates are never copied into pinned evidence. The observer stores only the data the anonymous official API returned. Diagnostic labels have no relationship to `case_events`.

Candidate levels are C1 `inTime`, C2 `inTime+dpKdid`, C3 C2 plus `csKindName+csCodeName`, and C4 C3 plus `csPlaceFuzzy`. A C4 collision rejects that composite immediately. A collision-free period, even 14 days, never automatically accepts a production identity. The Pi CLI report exposes aggregate evidence only:

```bash
node tpe-diagnostic/pi-observer.mjs once
node tpe-diagnostic/pi-observer.mjs report
```

## Isolated deployment

The report counts collisions per observation (not unique underlying incidents). `TPE_OFFICIAL_ID_DISCOVERED` means a candidate field was detected, not validated. The Pi installation uses the self-contained `pi-observer.bundle.mjs` (built from `pi-observer.mjs` and `core-runtime.mjs` for Pi Node 20) and `tpe-diagnostic/systemd/tccfd-tpe-diagnostic.{service,timer}` in the **user** systemd manager. It is separate from `tccfd-collector.service` and `production.env`; it needs no secrets or Cloudflare API token. Run `systemctl --user list-timers tccfd-tpe-diagnostic.timer` and `journalctl --user -u tccfd-tpe-diagnostic.service` to inspect it. Do not enable both Pi timer and Cloudflare Cron at the same time.

The inactive `EVIDENCE` binding in `wrangler.jsonc` points to the dedicated `tccfd-tpe-diagnostic` D1 ID, never `tcfd-tracker-production`. The Cloudflare Worker is kept as an inactive fallback with `crons: []`. Never add either observer to `src/index.ts`, `INGEST_SOURCE_IDS`, `PUBLIC_SOURCE_IDS`, Collector source lists, or the main Worker Cron. The diagnostic database has no case, event, reconciliation, geocode, or notification tables.

If observation quality degrades, inspect `outcome`, `error_code`, schema fingerprints, `TPE_CONTRACT_CHANGED` and pinned evidence. `TPE_VALID_EMPTY_CANDIDATE` is a clue for review, not a source empty contract. Long-term acceptance requires human review of collisions, simultaneous cases, status/location changes, disappearance/reappearance, multi-day behavior, completeness, and real empty behavior.

If remote access is unavailable, run `scripts/pi-observer-evidence-report.sh` from a current repository checkout on the Pi. It emits only aggregate observer/service evidence and bounded store sizes; it deliberately does not read environment files, secrets, raw rows, production D1, or Collector credentials.
