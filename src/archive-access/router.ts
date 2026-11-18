/** Server-side login boundary for database-heavy history and analytics reads. */
import { getConfig } from "../config";
import { archiveCaseNote } from "./case-notes";
import { routeApi } from "../api/router";
import { routeDashboard } from "../dashboard/page";
import { archiveLoginPage, archiveLogoutProblemPage, safeArchiveNext } from "./page";
import { archiveLoginConfigured, archiveSessionValid, boundedForm, checkArchivePassword,
  clearArchiveCookie, countLoginAttempt, createArchiveSession, loginAttemptAllowed,
  revokeArchiveSession, type ArchiveLoginEnv } from "./auth";

const ARCHIVE_PREFIX = "/api/v1/archive";
const LIVE_HISTORY_PREFIX = "/api/v1/cases/live-history";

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

function noStore(response: Response): Response {
  const headers = new Headers(response.headers);
  headers.set("Cache-Control", "no-store");
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

function json(status: number, error: string): Response {
  return Response.json({ error }, { status, headers: { "Cache-Control": "no-store" } });
}

function redirect(path: string, status = 303, cookie?: string): Response {
  return new Response(null, { status, headers: { Location: path, "Cache-Control": "no-store", ...(cookie ? { "Set-Cookie": cookie } : {}) } });
}

function sameOriginPost(request: Request): boolean {
  const site = request.headers.get("sec-fetch-site");
  if (site && site !== "same-origin" && site !== "none") return false;
  const expected = new URL(request.url).origin;
  const origin = request.headers.get("origin");
  if (origin) return origin === expected;
  const referer = request.headers.get("referer");
  if (referer) {
    try { return new URL(referer).origin === expected; }
    catch { return false; }
  }
  // Some browsers omit Origin for same-origin form submissions.
  return site === "same-origin";
}

/** A disabled flag preserves the previous public archive behavior. */
export async function routeArchiveAccess(request: Request, db: D1Database, env: Env & ArchiveLoginEnv): Promise<Response | null> {
  const url = new URL(request.url);
  const path = url.pathname;
  const page = path === "/history" || path === "/analytics";
  const alias = archivedPath(path);
  const legacy = legacyArchivePath(url);
  const loginRoute = path === "/archive/login";
  const logoutRoute = path === "/archive/logout";
  const noteMatch = /^\/api\/v1\/archive\/cases\/([^/]+)\/note$/.exec(path);
  if (!page && !alias && !legacy && !loginRoute && !logoutRoute && !noteMatch) return null;

  if (env.ARCHIVE_LOGIN_ENABLED !== "true") {
    if (loginRoute || logoutRoute || noteMatch) return json(404, "not_found");
    if (!alias) return null;
    const original = new URL(url);
    original.pathname = alias;
    return routeApi(new Request(original.toString(), request), db, getConfig(env));
  }
  // Session revocation only needs D1. Keep logout available even if a login
  // credential is temporarily misconfigured or unavailable during rotation.
  if (logoutRoute) {
    if (request.method !== "POST") return json(405, "method_not_allowed");
    if (!sameOriginPost(request)) return json(403, "forbidden");
    try { await revokeArchiveSession(request, db); }
    catch (error) {
      console.error("archive_logout_unavailable", { error_name: error instanceof Error ? error.name : "unknown" });
      return archiveLogoutProblemPage();
    }
    return redirect("/archive/login", 303, clearArchiveCookie());
  }

  if (!archiveLoginConfigured(env)) return json(503, "login_unavailable");

  if (loginRoute) {
    if (request.method === "GET") return archiveLoginPage(safeArchiveNext(url.searchParams.get("next")));
    if (request.method !== "POST") return json(405, "method_not_allowed");
    if (!sameOriginPost(request)) return json(403, "forbidden");
    const form = await boundedForm(request);
    if (!form) return json(413, "invalid_form");
    const username = form.get("username") ?? "";
    const password = form.get("password") ?? "";
    const next = safeArchiveNext(form.get("next"));
    if (username.length > 64 || password.length > 256) return json(413, "invalid_form");
    let stage = "attempt";
    try {
      const attempts = await countLoginAttempt(request, db, env.ARCHIVE_LOGIN_RATE_KEY!, env.ARCHIVE_LOGIN_USERNAME!);
      if (!loginAttemptAllowed(attempts)) return archiveLoginPage(next, false, true);
      stage = "password";
      const valid = await checkArchivePassword(password, env.ARCHIVE_LOGIN_PASSWORD_HASH!, env.ARCHIVE_LOGIN_PEPPER_KEY!);
      if (username !== env.ARCHIVE_LOGIN_USERNAME || !valid) return archiveLoginPage(next, true);
      stage = "session";
      return redirect(next, 303, await createArchiveSession(db));
    } catch (error) {
      console.error("archive_login_unavailable", { stage, error_name: error instanceof Error ? error.name : "unknown" });
      return json(503, "login_unavailable");
    }
  }

  if (legacy) {
    const target = new URL(url);
    target.pathname = legacy;
    return redirect(target.toString(), 307);
  }
  if (noteMatch ? !["GET", "PUT"].includes(request.method) : request.method !== "GET" && !(page && request.method === "HEAD")) return json(405, "method_not_allowed");
  let authenticated: boolean;
  try { authenticated = await archiveSessionValid(request, db); }
  catch { return json(503, "login_unavailable"); }
  if (!authenticated) return page ? redirect(`/archive/login?next=${encodeURIComponent(path)}`) : json(401, "login_required");
  if (page) return noStore(routeDashboard(request, true) ?? json(404, "not_found"));
  if (noteMatch) {
    if (request.method === "PUT" && !sameOriginPost(request)) return json(403, "forbidden");
    let caseId: string; try { caseId = decodeURIComponent(noteMatch[1]!); } catch { return json(400, "invalid_case_id"); }
    return archiveCaseNote(request, db, getConfig(env), caseId);
  }
  const original = new URL(url);
  original.pathname = alias!;
  return noStore(await routeApi(new Request(original.toString(), request), db, getConfig(env)));
}
