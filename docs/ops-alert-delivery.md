# Operational alert delivery

`src/ops-alerts/delivery.ts` is a delivery boundary for records produced by the existing monitoring policy. It shapes a small allow-listed payload, creates deterministic idempotency keys, applies active-alert cooldowns, and returns a mocked outbox plan. Existing active conditions are used as a bootstrap baseline and do not generate a first notification. Recovery transitions are eligible for one delivery; later active observations are subject to cooldown. Retry scheduling uses capped exponential backoff.

## Telegram outbox adapter

`src/ops-alerts/store.ts` and `src/ops-alerts/outbox.ts` are the real delivery
adapter. They accept an injected `D1Database` and a token-free
`TelegramAlertSender`; they do not read configuration, log payloads, or open a
network connection themselves. The runtime owns the additive D1 tables named by
`OPERATIONAL_ALERT_STATE_TABLE` (`ops_alert_delivery_state`) and
`OPERATIONAL_ALERT_OUTBOX_TABLE` (`ops_alert_delivery_outbox`). The table
columns are represented by the exported row interfaces so a migration can be
reviewed independently from this adapter.

`enqueueOperationalAlerts` writes the observation and eligible `PENDING` work
in one D1 batch per input set. Existing active conditions establish a bootstrap
baseline by default; suppressed/deduplicated records, repeated recoveries,
active cooldowns, and already-pending work do not create another row. The
outbox idempotency key is deterministic and the payload is allow-listed.

`processOperationalAlertOutbox` claims rows with a lease, increments attempts,
and applies capped exponential retry/backoff. A sender that resolves is the
only confirmation of delivery: the outbox is marked `SENT` and the state
row's `last_delivered_at` is updated in the completion batch. Sender failures
leave that timestamp unchanged and become `PENDING` or `FAILED` according to
the attempt limit. Error text is bounded and bot-token-shaped substrings are
redacted; no secret is accepted by this module.

`src/ops-alerts/runtime.ts` is the caller-facing orchestration helper. Delivery
is opt-in (`enabled: true`); feature-off runs still persist observations and
bootstrap state but do not enqueue or invoke a sender. An active condition
recorded during bootstrap remains quiet across later active observations until
the condition recovers, and a subsequent recurrence is eligible again. The
token-free factories in `src/ops-alerts/sender.ts` adapt an already-authenticated
client function without taking a bot token.

The pure delivery planner never performs network I/O and always reports
`externalDeliveryEnabled: false`. The runtime is the explicit opt-in boundary;
any adapter must preserve the idempotency key and keep tokens out of payloads.

## Independent Pi watchdog

`ops/twfet-watchdog.mjs` accepts a read-only `heartbeat.read()` adapter. It persists only local state (mode `0700` directory, `0600` file) and distinguishes `MONITORING_STALE`, `NETWORK_UNAVAILABLE`, `AUTH_FAILED`, and `WATCHDOG_ERROR`. It does not expose endpoint response bodies or execute systemctl/SSH commands. State transitions are cooldown-aware and include recovery and capped retry timing.

Safe deployment is intentionally manual: install the script and a small adapter under a dedicated unprivileged account, store the state under that account's state directory, and use a systemd *oneshot + timer* unit with `NoNewPrivileges=yes`, `PrivateTmp=yes`, `ProtectSystem=strict`, `ProtectHome=yes`, `ReadWritePaths=` limited to the state directory, and an explicit `UMask=0077`. Do not grant the unit shell, SSH, sudo, or service-management permissions. Review the adapter and endpoint authentication separately before enabling the timer; this repository does not deploy it.
