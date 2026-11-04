/** Cloudflare Access boundary for database-heavy archive and analytics reads.
 * The live case feed stays public. A missing Access application/configuration
 * fails closed once ARCHIVE_ACCESS_ENABLED is set to true.
 */
import { getConfig } from "../config";
import { routeApi } from "../api/router";
import { routeDashboard } from "../dashboard/page";
import { createCloudflareAccessJwtVerifierFromIssuer } from "../ops-access/jwt";
import { createProtectedOperationsApi, type OperationsAccessVerifier } from "../ops-access/runtime";

export interface ArchiveAccessEnv {
  ARCHIVE_ACCESS_ENABLED?: string;
  ARCHIVE_ACCESS_ISSUER?: string;
  ARCHIVE_ACCESS_AUDIENCE?: string;
}

const ARCHIVE_PREFIX = "/api/v1/archive";
const LIVE_HISTORY_PREFIX = "/api/v1/cases/live-history";
const ACCESS_ISSUER = /^https:\/\/[a-z0-9-]+\.cloudflareaccess\.com\/?$/iu;

let cachedVerifier: { issuer: string; audience: string; verify: OperationsAccessVerifier } | null = null;

function verifierFor(issuer: string, audience: string): OperationsAccessVerifier {
  if (cachedVerifier?.issuer === issuer && cachedVerifier.audience === audience) return cachedVerifier.verify;
  const verify = createCloudflareAccessJwtVerifierFromIssuer({ issuer, audience });
  cachedVerifier = { issuer, audience, verify };
  return verify;
}

function archivedPath(path: string): string | null {
  if (path === `${ARCHIVE_PREFIX}/cases`) return "/api/v1/cases";
  if (path === `${ARCHIVE_PREFIX}/stats/daily`) return "/api/v1/stats/daily";
  if (path === `${ARCHIVE_PREFIX}/stats/analytics`) return "/api/v1/stats/analytics";
  if (path === `${ARCHIVE_PREFIX}/cases/live-history`) return LIVE_HISTORY_PREFIX;
  if (path.startsWith(`${ARCHIVE_PREFIX}/cases/live-history/`)) {
    return path.replace(`${ARCHIVE_PREFIX}/cases/live-history/`, `${LIVE_HISTORY_PREFIX}/`);
  }
  return null;
}

function legacyArchivePath(url: URL): string | null {
  const path = url.pathname;
  if (path === "/api/v1/cases") {
    // The original unscoped listing includes archived cases. The live feed
    // explicitly requests ACTIVE and no date, so it remains unaffected.
    if (url.searchParams.get("listing_state") === "ACTIVE" && !url.searchParams.has("date")) return null;
    return `${ARCHIVE_PREFIX}/cases`;
  }
  if (path === "/api/v1/stats/daily") return `${ARCHIVE_PREFIX}/stats/daily`;
  if (path === "/api/v1/stats/analytics") return `${ARCHIVE_PREFIX}/stats/analytics`;
  if (path === LIVE_HISTORY_PREFIX || path.startsWith(`${LIVE_HISTORY_PREFIX}/`)) {
    return path.replace(LIVE_HISTORY_PREFIX, `${ARCHIVE_PREFIX}/cases/live-history`);
  }
  return null;
}

function closed(): Response {
  return Response.json({ error: "not_found" }, { status: 404, headers: { "Cache-Control": "no-store" } });
}

function redirectToArchive(url: URL, pathname: string): Response {
  const target = new URL(url);
  target.pathname = pathname;
  return new Response(null, { status: 307, headers: { Location: target.toString(), "Cache-Control": "no-store" } });
}

/** Return null for unrelated routes. A test verifier is injectable solely for
 * isolated route tests; production always uses the configured Access JWKS.
 */
export async function routeArchiveAccess(
  request: Request,
  db: D1Database,
  env: Env & ArchiveAccessEnv,
  testVerifier?: OperationsAccessVerifier,
): Promise<Response | null> {
  const url = new URL(request.url);
  const path = url.pathname;
  const page = path === "/history" || path === "/analytics";
  const alias = archivedPath(path);
  const legacy = legacyArchivePath(url);
  if (!page && !alias && !legacy) return null;

  const enabled = env.ARCHIVE_ACCESS_ENABLED === "true";
  if (!enabled) {
    if (!alias) return null;
    const original = new URL(url);
    original.pathname = alias;
    return routeApi(new Request(original.toString(), request), db, getConfig(env));
  }
  const issuer = env.ARCHIVE_ACCESS_ISSUER?.replace(/\/$/u, "");
  const audience = env.ARCHIVE_ACCESS_AUDIENCE;
  if (!issuer || !ACCESS_ISSUER.test(issuer) || !audience || !/^[a-zA-Z0-9_-]+$/u.test(audience)) return closed();
  if (legacy) return redirectToArchive(url, legacy);

  let verifier: OperationsAccessVerifier;
  try { verifier = testVerifier ?? verifierFor(issuer, audience); }
  catch { return closed(); }
  return createProtectedOperationsApi({
    enabled: true,
    verifier,
    methods: page ? ["GET", "HEAD"] : ["GET"],
    handler: async () => {
      if (page) return routeDashboard(request) ?? closed();
      const original = new URL(url);
      original.pathname = alias!;
      return routeApi(new Request(original.toString(), request), db, getConfig(env));
    },
  })(request);
}
