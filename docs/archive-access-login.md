# Historical data login via Cloudflare Access

The live dashboard, active case list, current summary and New Taipei resource
map remain public. Detailed historical lists, observed-list versions, daily
history statistics and long-range analytics use one Cloudflare Access
application. The Worker verifies the signed Access assertion independently.

## Current safe default

`ARCHIVE_ACCESS_ENABLED=false` preserves the existing public behavior while
this code is reviewed. No login is claimed until the Access application and
the real issuer/audience are configured and tested. The production Wrangler
file is intentionally ignored by Git; the tracked example has the new flag.

## Access application

Create **one** self-hosted Access application with an administrator-approved
Allow policy and these three paths on `fd.hacandrew.net`:

- `/history`
- `/analytics`
- `/api/v1/archive/*`

Use one application so all paths share the same audience tag. The application
must deny everyone outside the reviewed policy. Obtain the team issuer
(`https://<team>.cloudflareaccess.com`) and this application's audience tag
from Cloudflare Zero Trust. These are configuration identifiers, not login
passwords. Do not invent either value.

After confirming the Access app intercepts all three paths, set the following
non-secret production vars and run the production configuration guard before
deploying with the existing `--keep-vars` procedure:

```text
ARCHIVE_ACCESS_ENABLED=true
ARCHIVE_ACCESS_ISSUER=https://<team>.cloudflareaccess.com
ARCHIVE_ACCESS_AUDIENCE=<reviewed-app-audience>
```

The Worker accepts only a verified `Cf-Access-Jwt-Assertion` with the exact
issuer and audience. Its JWKS is fetched over HTTPS with a bounded response
and cached. An absent or invalid assertion never reaches D1. Protected
responses use `Cache-Control: no-store`. On session expiry, the browser asks
the reader to reload so Access can run the login flow again. Access logout is
available at `/cdn-cgi/access/logout`; this signs the reader out of all Access
applications, not just the history page.

## API compatibility and boundaries

The history and analytics pages call `/api/v1/archive/...` endpoints. When
Access is disabled, these aliases keep the old public behavior. When enabled,
legacy history queries return a non-cacheable 307 to the matching protected
endpoint. This includes `/api/v1/cases` unless the request explicitly asks
for `listing_state=ACTIVE` without a date. Public API clients that rely on the
old unscoped default must change to that explicit active filter or complete
the Access login. The existing live dashboard already uses the explicit
active filter.

Single-case details and their bounded event timelines stay public because
the live dashboard uses them; they are not the database-heavy archive list.
`/api/v1/stats/summary`, `/health`, `/api/v1/health/compact` and
`/api/v1/system/status` also keep their existing public contracts. Additional
read-load controls for `/health` are a separate review item.

## Acceptance before activation

1. Confirm the Access application challenges an unsigned request to every
   protected path, and its Allow policy admits only intended readers.
2. Verify a signed-in desktop and mobile browser can load both pages, daily
   results, observed-list versions and analytics. Check the browser console.
3. Verify an unsigned direct request to each protected API is rejected before
   any D1 query; invalid, expired and wrong-audience JWTs are rejected.
4. Verify the live dashboard, active cases, New Taipei resources and current
   summary remain public and unchanged.
5. Record D1 Insights rows read and query duration before and after rollout.
   Authentication reduces anonymous abuse but does not make a slow query fast.
6. Keep the previous Worker deployment available. If legitimate readers
   cannot sign in, diagnose the Access application policy first. A Worker
   rollback to `ARCHIVE_ACCESS_ENABLED=false` restores the old API behavior,
   but Access will still challenge `/history`, `/analytics` and the archive
   aliases until its application paths are also reverted. No D1 migration or
   data deletion is involved.
