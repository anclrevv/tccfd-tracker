# TWFET D1 disaster-recovery runbook

## Scope and safety

This runbook recovers **a copy** of the production D1 export for validation.
It does not authorise restoring into the production database. Never overwrite
production cases, events, monitoring evidence, or migrations from a local
copy. A Worker rollback does not roll back an additive D1 migration.

## Pre-flight

1. Obtain a fresh export using the approved production backup procedure.
2. Store it outside the repository with directory mode `0700` and file mode
   `0600`.
3. Record its timestamp, byte size and SHA-256; compare the digest through an
   independent trusted channel.
4. Create a temporary directory on encrypted local storage; do not use the
   repository or commit the restore database.

## Isolated recovery drill

```sh
RECOVERY_DIR=$(mktemp -d /private/tmp/twfet-d1-recovery.XXXXXX)
sqlite3 "$RECOVERY_DIR/recovery.sqlite" < /secure/path/production.sql
sqlite3 "$RECOVERY_DIR/recovery.sqlite" 'PRAGMA integrity_check; PRAGMA foreign_key_check;'
sqlite3 "$RECOVERY_DIR/recovery.sqlite" \
  'SELECT count(*) FROM cases; SELECT count(*) FROM case_events;'
```

For an additive migration compatibility test, apply only the reviewed migration
to the isolated copy, rerun integrity/foreign-key checks, then verify required
tables in `sqlite_master`. Do not use this as evidence that a cloud D1 restore
has been performed.

## Production incident recovery

1. Stop the faulty writer by disabling only the affected feature or rolling
   back the Worker version. Preserve existing D1 tables and evidence.
2. Confirm the backup freshness, SHA-256 and schema/migration version.
3. Obtain explicit incident approval before creating a replacement D1 database
   or changing bindings.
4. Restore through the approved Cloudflare D1 process, apply only reviewed
   additive migrations, and validate schema, foreign keys, source lifecycle,
   public isolation, Collector health and outboxes.
5. Canary the replacement Worker with `--keep-vars`; never copy secrets into
   exports or shell history. Keep the previous Worker version available.

## Rollback and limitations

Do not drop monitoring tables during a Worker rollback. A local SQLite restore
validates SQL portability and integrity only; it does not validate Cloudflare
D1 import semantics, DNS/routing, secret bindings, or end-user traffic. Keep
the drill artefacts only for the verification window, then securely remove the
temporary recovery copy.
