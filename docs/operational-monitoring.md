# Operational monitoring

The monitoring code in this repository is read-only and fail-isolated. It
does not participate in polling, collector upload, case identity,
reconciliation, or public visibility.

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

## Rollout recommendation

Keep these modules disconnected from production ingestion until a separate
integration change defines a read-only scheduler or protected health surface.
That change should persist only alert state and sanitized canary metadata,
keep notification delivery off by default, and add rollback coverage before a
Worker deployment.
