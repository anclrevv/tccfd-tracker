# NWT map-resource collector

This is a separate, five-minute Raspberry Pi job for the New Taipei map-only
resource overlay. It is not the incident Collector and it never submits to
`/internal/collector/v1/observations`.

## Staging sequence

1. Create an **isolated** D1 database and copy its ID into a private staging
   config based on `wrangler.nwt-resource-staging.example.jsonc`.
2. Apply migrations to that staging database only.
3. Build `nwt-resource-collector/pi-runner.bundle.mjs` with
   `pnpm nwt:resource-collector:build`; the Pi systemd unit runs this Node 20
   compatible ESM artifact, never a TypeScript source file.
4. Configure `NWT_RESOURCE_COLLECTOR_CREDENTIALS` as a Worker secret with a
   fresh, dedicated 256-bit hex secret; do not reuse `COLLECTOR_SECRET`.
5. Put the matching three variables from `.env.example` in a Pi-only `0600`
   environment file, enable the separate user timer, and inspect only its
   bounded result metadata.

The runner performs one HTTPS request every five minutes, uses Node's default
certificate and hostname verification, rejects redirects, caps the response at
512 KiB, and sends a signed payload to the isolated endpoint. It stores no raw
response locally. The Worker persists only the validated map projection and a
short-lived replay nonce/snapshot record; it never writes `cases`,
`case_events`, or notification tables.

## Rollback

Disable `twfet-nwt-resource-collector.timer`, then remove only the dedicated
staging secret or Worker. Do not alter the incident Collector service, its
credentials, or production D1.

## Worker primary and Pi standby

Set `NWT_RESOURCE_CRON_ENABLED=true` only on the primary Worker. The existing
minute trigger polls at UTC minutes 00, 05, …, 55. HTTP redirects are rejected.
Only a validated HTTP 200 can advance the shared D1 snapshot. The public map
flag is independent. Failed polls leave the previous observation and TTL intact.

Keep the Pi production timer disabled on standby and retain its service,
credentials and bundle. For manual failover disable Worker polling first,
verify Pi connectivity and a signed one-shot with a newer stored observation,
then enable the Pi timer. For failback stop the Pi timer before resuming Worker
polling. Verify two consecutive newer snapshots and the public map after handoff.
