# Archive account login

The live dashboard and explicit ACTIVE case feed remain public. `/history`,
`/analytics`, their archive data aliases, and legacy heavy queries use one
small, server-side account check when `ARCHIVE_LOGIN_ENABLED=true`.

## Safe default

The flag defaults to off. Existing public behavior stays unchanged until the
additive `0017_archive_login.sql` migration is applied, the two secrets are
installed, and the feature is explicitly enabled. The tracked production
example keeps the flag false. This change does not use Cloudflare Access.

## Credentials and session

- `ARCHIVE_LOGIN_USERNAME`: reviewed account name in the production Wrangler
  configuration. Do not hardcode a password or prefill the username in HTML.
- `ARCHIVE_LOGIN_PASSWORD_HASH`: Wrangler Secret containing
  `pbkdf2-sha256$<iterations>$<random-salt-hex>$<derived-key-hex>`.
  The salt must be at least 16 bytes, the key 32 bytes, and iterations at
  least 210000. Generate the verifier from a strong, unique password in a
  trusted local terminal; never paste the plaintext password into a chat,
  source file, shell argument, environment variable, or log.
- `ARCHIVE_LOGIN_RATE_KEY`: separate 32-byte random Wrangler Secret encoded
  as 64 hex characters. It HMACs the IP and account name used for rate
  limiting; the database does not store plaintext IP addresses.

`node scripts/provision-archive-login.mjs wrangler.production.jsonc` asks for
the password twice in a local terminal without echoing it. It derives the
verifier and rate key in memory, then sends both directly to Wrangler through
stdin using `versions secret bulk`. It never prints either value. Run it only
during the approved rollout. Inspect the destination Worker and staged version
before deploying that version.

`wrangler secret put` immediately deploys a new Worker version. Install these
secrets only during an approved production rollout after reviewing the Worker
version and preserving existing vars and secrets. Never put either secret in
`vars` or commit it to Git. A secret name being present is not proof that the
value has the required format.

A successful login creates a 256-bit random opaque session. Only its SHA-256
hash is stored in D1. The browser receives a two-hour `Secure`, `HttpOnly`,
`SameSite=Strict`, host-only cookie. Logout deletes the session in D1 and
clears the cookie. Expired sessions cannot read archive data. Six attempts per
IP/account pair within a 15-minute window are allowed; further attempts in
that window receive 429. The attempt key is HMACed; rows older than 24 hours
are removed on login.

## Route and API behavior

`GET /archive/login` shows the form. A browser opening `/history` or
`/analytics` without a valid session is redirected there. The form accepts
same-origin `POST /archive/login` only. It limits input to 4 KB and redirects
successful logins to `/history` or `/analytics` only. `POST /archive/logout`
revokes the session. Neither endpoint is active while the flag is off.

History and analytics call `/api/v1/archive/...`. These endpoints return 401
without a valid session and do not run the heavy query. Legacy heavy API
routes redirect to their protected aliases when login is enabled. Public API
clients using the old unscoped `/api/v1/cases` must request
`listing_state=ACTIVE` or log in. The live dashboard already uses that
explicit filter. Single-case detail and its bounded timeline remain public
because the live dashboard needs them.

The login page and protected responses use `Cache-Control: no-store`.
The login page has its own restrictive content security policy. Case and
source visibility rules remain inside the existing API functions.

## Production rollout and rollback

1. Review the login code, local migration upgrade, complete tests, and current
   production health. Verify a fresh production D1 backup before migration.
2. Apply only migration 0017 to the verified production D1. Compare existing
   case, event, collector, and notification tables before and after.
3. Deploy the reviewed Worker with `ARCHIVE_LOGIN_ENABLED=false` and preserve
   all existing vars and secrets.
4. Install the two Wrangler Secrets through a secure local terminal during an
   approved change window. Confirm any Worker version created by secret put.
5. Set a reviewed account name, enable the flag, and deploy with the existing
   safe procedure. Verify login, logout, wrong password, lockout, expiry,
   archive APIs, mobile layout, and the public live feed.
6. If the login flow fails, set the flag back to false using reviewed vars.
   Preserve the additive tables and existing case data. Keep the prior Worker
   version available.

This is a deliberately small single-account gate. If more users, individual
revocation, SSO, or stronger bot resistance become necessary, use a managed
identity provider instead of extending this into a second account system.
