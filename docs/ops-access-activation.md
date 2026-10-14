# Operations Access activation (staged foundation)

This repository now contains a closed-by-default Cloudflare Access boundary,
an issuer-derived JWKS cache, and a read-only protected heartbeat handler. The
main Worker does not import or route these modules yet. No Access team issuer,
application audience, or Pi endpoint was available during this change, so
production activation is blocked and no environment, secret, deployment, or
Pi service was changed.

## Cloudflare Access contract

Use the `Cf-Access-Jwt-Assertion` request header. Do not trust a cookie or a
user-supplied identity header. The verifier checks `RS256`, the signature,
`iss`, `aud`, and `exp` against the RSA keys fetched from:

```text
https://<team-name>.cloudflareaccess.com/cdn-cgi/access/certs
```

`createCloudflareAccessJwksCache` bounds the response to 128 KiB, caches keys
for five minutes, deduplicates concurrent fetches, and refreshes once after a
key rotation. Network, malformed-key, and issuer/audience configuration
errors fail closed. Configure the real issuer and application audience only
through the eventual protected route's runtime binding; do not commit them to
source.

`createProtectedOperationsApi` and
`createProtectedOperationsHeartbeat` return `404` while disabled or
misconfigured, `401` when the assertion is absent, and `403` when it is
invalid. A successful handler response is marked `Cache-Control: no-store`.
The heartbeat has no mutating operation and returns only `healthy`, `stale`,
and an optional bounded detail string supplied by the caller.

## Pi watchdog installation (manual, not performed here)

The watchdog is deliberately installed under a dedicated unprivileged user.
Use a Raspberry Pi Connect terminal as that user for read-only inspection and
use `sudo` only for the reviewed install commands below. The CLI requires both
`TWFET_HEARTBEAT_URL` and a short-lived `TWFET_ACCESS_JWT`; do not put the JWT
in an environment file, a systemd unit, shell history, or a Pi Connect
transcript. Instead, install a reviewed provider outside this repository at
`/usr/local/libexec/twfet-access-token`. It must obtain a fresh, short-lived
Cloudflare Access assertion using the Pi's existing non-interactive identity,
write only the token to stdout, and exit nonzero without logging the token.

The one-shot wrapper below keeps that token in memory for one probe only:

```sh
sudo install -d -o root -g root -m 755 /usr/local/libexec
sudo install -d -o root -g twfet-watchdog -m 750 /etc/twfet
sudo install -d -o twfet-watchdog -g twfet-watchdog -m 700 /var/lib/twfet-watchdog
sudo install -o root -g twfet-watchdog -m 640 /dev/null /etc/twfet/watchdog.env
sudo sh -c 'printf "%s\n" \
  "TWFET_HEARTBEAT_URL=https://ops.example.test/ops/heartbeat" \
  > /etc/twfet/watchdog.env'

# Install the reviewed provider before enabling the timer. It must not write
# the returned assertion to a file or emit it to the terminal/journal.
sudo install -o root -g root -m 755 ./twfet-access-token /usr/local/libexec/twfet-access-token
sudo sh -c 'printf "%s\n" \
  "#!/bin/sh" \
  "set -eu" \
  "token=\$(/usr/local/libexec/twfet-access-token)" \
  "[ -n \"\$token\" ] || exit 1" \
  "export TWFET_ACCESS_JWT=\"\$token\"" \
  "cd /var/lib/twfet-watchdog" \
  "exec /usr/bin/node /srv/twfet/ops/twfet-watchdog.mjs" \
  > /usr/local/libexec/twfet-watchdog-runner'
sudo chown root:root /usr/local/libexec/twfet-watchdog-runner
sudo chmod 755 /usr/local/libexec/twfet-watchdog-runner
```

Review the provider and wrapper as the non-root Pi Connect operator before
installing them. Check that the provider uses a short-lived assertion and
does not require a long-lived secret on disk. Install the repository checkout
at a reviewed immutable path, then use this oneshot and timer. Replace
`/srv/twfet` with the reviewed checkout path; the unit does not grant SSH,
sudo, shell, or service-management permissions.

```ini
# /etc/systemd/system/twfet-watchdog.service
[Unit]
Description=TWFET protected read-only heartbeat watchdog
After=network-online.target
Wants=network-online.target

[Service]
Type=oneshot
User=twfet-watchdog
Group=twfet-watchdog
EnvironmentFile=/etc/twfet/watchdog.env
WorkingDirectory=/var/lib/twfet-watchdog
ExecStart=/usr/local/libexec/twfet-watchdog-runner
NoNewPrivileges=yes
PrivateTmp=yes
ProtectSystem=strict
ProtectHome=yes
ReadWritePaths=/var/lib/twfet-watchdog
UMask=0077
RestrictAddressFamilies=AF_INET AF_INET6

# /etc/systemd/system/twfet-watchdog.timer
[Unit]
Description=Run TWFET protected heartbeat watchdog

[Timer]
OnBootSec=2min
OnUnitActiveSec=2min
Persistent=false

[Install]
WantedBy=timers.target
```

Before enabling the timer, preserve the existing unit and wrapper files in a
root-owned backup directory, then run one foreground probe and inspect only
the status (never the token):

```sh
backup_dir="/var/backups/twfet-watchdog-$(date -u +%Y%m%dT%H%M%SZ)"
sudo install -d -o root -g root -m 700 "$backup_dir"
sudo cp -p /etc/systemd/system/twfet-watchdog.service "$backup_dir/" 2>/dev/null || true
sudo cp -p /usr/local/libexec/twfet-watchdog-runner "$backup_dir/" 2>/dev/null || true
sudo -u twfet-watchdog sh -c '. /etc/twfet/watchdog.env; export TWFET_HEARTBEAT_URL; exec /usr/local/libexec/twfet-watchdog-runner'
sudo systemctl daemon-reload
sudo systemctl start --wait twfet-watchdog.service
sudo systemctl enable --now twfet-watchdog.timer
```

If the probe or timer is not correct, roll back before investigating further:

```sh
sudo systemctl disable --now twfet-watchdog.timer
if [ -f "$backup_dir/twfet-watchdog.service" ]; then
  sudo install -o root -g root -m 644 "$backup_dir/twfet-watchdog.service" /etc/systemd/system/twfet-watchdog.service
fi
if [ -f "$backup_dir/twfet-watchdog-runner" ]; then
  sudo install -o root -g root -m 755 "$backup_dir/twfet-watchdog-runner" /usr/local/libexec/twfet-watchdog-runner
fi
sudo systemctl daemon-reload
```

If no prior unit existed, leave the timer disabled and retain the reviewed
files for an explicit follow-up; do not delete the local state while
diagnosing. Activation still requires a separate change that wires the
protected handler into the Worker, supplies the actual Access issuer/audience,
confirms Pi connectivity, and reviews rate limiting and alert delivery.
