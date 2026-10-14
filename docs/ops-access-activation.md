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
The CLI requires both `TWFET_HEARTBEAT_URL` and a short-lived
`TWFET_ACCESS_JWT`; an external token provider should render a fresh unit
environment before each run. A long-lived token in an environment file is
acceptable only for a disposable staging test and must not be used for
production.

Example staging-only files (review paths and ownership before use):

```sh
sudo install -d -o twfet-watchdog -g twfet-watchdog -m 700 /var/lib/twfet-watchdog
sudo install -d -o root -g twfet-watchdog -m 750 /etc/twfet
sudo install -o root -g twfet-watchdog -m 640 /dev/null /etc/twfet/watchdog.env
sudo sh -c 'printf "%s\n" \
  "TWFET_HEARTBEAT_URL=https://ops.example.test/ops/heartbeat" \
  "TWFET_ACCESS_JWT=REPLACE_WITH_SHORT_LIVED_STAGING_TOKEN" \
  > /etc/twfet/watchdog.env'
```

Install the repository checkout at a reviewed immutable path, then use this
oneshot and timer. Replace `/srv/twfet` with the reviewed checkout path; the
unit does not grant SSH, sudo, shell, or service-management permissions.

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
ExecStart=/usr/bin/node /srv/twfet/ops/twfet-watchdog.mjs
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

Before any staging run, validate the route with a known-good assertion and
confirm that an absent or invalid assertion does not invoke the handler. For
production, replace the static environment token with a reviewed short-lived
token provider and keep the provider outside this repository. Activation then
requires a separate change that wires the protected handler into the Worker,
supplies the actual Access issuer/audience, confirms Pi connectivity, and
reviews rate limiting and alert delivery.
