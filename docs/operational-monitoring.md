# Operational monitoring

The monitoring code in this repository is fail-isolated. It reads bounded
ingestion metadata and writes only additive `monitoring_*` tables; it does
not participate in polling, collector upload, case identity, reconciliation,
or public visibility.

## Runtime

`src/monitoring/runtime.ts` runs after the existing scheduled source work. It
does not create a second cron or an authoritative ingestion path. The runtime
uses source-limited metadata queries, persists an execution heartbeat, internal
ACTIVE/RECOVERED alert state, and sanitized Taoyuan canary evidence. Its safe
wrapper catches monitoring exceptions after source polling. Monitoring and
collector ingestion still share the same D1 database: an expensive monitoring
query can exhaust shared D1 capacity and cause unrelated requests to fail.
`MONITORING_EVALUATION_ENABLED=false` skips only the scheduled monitoring
evaluation; source polling and collector ingestion continue. The flag defaults
to `true` to preserve existing deployments.

`migrations/0016_monitoring_query_indexes.sql` adds only indexes for recent
per-source crawler and collector reads. The monitoring adapter applies the
per-source row limit inside indexed subqueries before combining sources.
Production D1 rejected a 15-source compound SELECT, so the adapter combines
at most four sources per statement. A fresh verified production backup is
required before applying the migration.
Reverting the Worker does not remove these additive indexes; do not drop them
during an incident. Verify query plans and D1 rows-read in an isolated database
before rollout, then compare D1 Insights and collector errors during natural
Cron operation.

`migrations/0011_monitoring_alert_state.sql` is additive: it creates only
`monitoring_alert_*`, `monitoring_taoyuan_canary_*`, and `monitoring_runs`.
Before a future production application, take and verify a D1 backup, apply the
migration once, and roll back by stopping the monitoring writer first. Do not
edit an applied migration; a removal would require a separate reviewed
migration.

`src/monitoring/operations.ts` provides a bounded internal projection for a
future authenticated operations surface. No `/ops/monitoring` route is
exposed in this change because a hidden URL is not an authorization mechanism.

## Source health

`src/monitoring/source-health.ts` projects a source observation into two
independent planes:

- `CURRENT_OPERATIONAL_FAILURE`: the source is presently stale, delayed, or
  has crossed its source-specific consecutive-failure threshold.
- `HISTORICAL_QUALITY_WARNING`: the source is operational but recent parser,
  schema, reconciliation, or row-count evidence still needs review.

Freshness windows are derived from each source's polling cadence. Callers must
provide that cadence or an explicit source health policy; there is no global
fixed-minute default.

## Taoyuan natural multipage canary

`src/monitoring/taoyuan-multipage-canary.ts` evaluates existing crawler and
collector metadata only. It never fetches the official source. It reports:

- `NATURAL_MULTIPAGE_CONFIRMED` only after a successful natural run records
  at least two fetched and reported pages with a complete listing.
- `NATURAL_MULTIPAGE_PENDING` while only valid one-page natural runs exist.
- `MULTIPAGE_FAIL_CLOSED` when the newest run is failed, incomplete, or
  structurally inconsistent.

A later one-page run does not erase a previously confirmed natural multipage
observation. A newer failed or incomplete run still takes precedence as an
active safety signal.

## Alert policy

`src/monitoring/alert-policy.ts` converts health, canary, disk, and timer
signals into internal alert records. It supports severity, deduplication,
cooldown, suppression, and one recovery record when an active condition
clears. A single transient ingestion failure is not an outage. Historical
quality warnings remain separate from operational outages.

External delivery is intentionally disabled. In particular, this policy does
not use or change `TELEGRAM_ENABLED`; operational notification would require a
separate destination and explicit configuration in a future change.

## Raspberry Pi diagnostics

`ops/pi-health-diagnostic.mjs` collects read-only information over SSH and
evaluates the production collector plus the Taipei, Pingtung, and identity
capture user timers. It checks failed user units, linger, disk, available
memory, network readiness, NTP synchronization, recent timer execution, and
21-day diagnostic retention.

Run it from a network that can reach the Pi:

```sh
node ops/pi-health-diagnostic.mjs andrew@PI_ADDRESS
```

`SSH_UNREACHABLE` means the diagnostic client could not reach SSH. It does not
claim that the collector is unhealthy. `COLLECTOR_UNHEALTHY` is reserved for a
reachable Pi whose timer, service, resource, clock, or retention evidence
fails validation.

## Query-load rollout gate

When D1 is already overloaded, first deploy this Worker with
`MONITORING_EVALUATION_ENABLED=false` and confirm case ingestion recovers. That
path skips the new indexed query entirely. After a fresh verified backup, apply
the additive index migration while monitoring remains disabled. Then deploy
with the flag set to `true`, keeping the existing source and Telegram settings.
Observe natural Cron and collector uploads for at least 30 minutes. Compare the
two monitoring queries' average rows read with the pre-change D1 Insights
baseline and require no new D1 overload errors for case, health, or collector
requests. If contention returns, switch only monitoring back off through a
reviewed Worker configuration. Preserve the indexes and monitoring evidence.
