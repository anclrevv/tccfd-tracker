# Operational alert delivery

`src/ops-alerts/delivery.ts` is a delivery boundary for records produced by the existing monitoring policy. It shapes a small allow-listed payload, creates deterministic idempotency keys, applies active-alert cooldowns, and returns a mocked outbox plan. Existing active conditions are used as a bootstrap baseline and do not generate a first notification. Recovery transitions are eligible for one delivery; later active observations are subject to cooldown. Retry scheduling uses capped exponential backoff.

The module never performs network I/O and always reports `externalDeliveryEnabled: false`. A future adapter must preserve the idempotency key, keep tokens out of payloads, and make delivery opt-in.

## Independent Pi watchdog

`ops/twfet-watchdog.mjs` accepts a read-only `heartbeat.read()` adapter. It persists only local state (mode `0700` directory, `0600` file) and distinguishes `MONITORING_STALE`, `NETWORK_UNAVAILABLE`, `AUTH_FAILED`, and `WATCHDOG_ERROR`. It does not expose endpoint response bodies or execute systemctl/SSH commands. State transitions are cooldown-aware and include recovery and capped retry timing.

Safe deployment is intentionally manual: install the script and a small adapter under a dedicated unprivileged account, store the state under that account's state directory, and use a systemd *oneshot + timer* unit with `NoNewPrivileges=yes`, `PrivateTmp=yes`, `ProtectSystem=strict`, `ProtectHome=yes`, `ReadWritePaths=` limited to the state directory, and an explicit `UMask=0077`. Do not grant the unit shell, SSH, sudo, or service-management permissions. Review the adapter and endpoint authentication separately before enabling the timer; this repository does not deploy it.
