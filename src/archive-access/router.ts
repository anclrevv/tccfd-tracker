/** Server-side login boundary for database-heavy history and analytics reads. */
import { getConfig } from "../config";
import { archiveCaseNote } from "./case-notes";
import { routeApi } from "../api/router";
import { archiveAnalytics } from "./analytics-cache";
import { getCase, listCaseEvents, searchArchiveCases } from "../api/cases";
import { routeDashboard } from "../dashboard/page";
import { archiveLoginPage, archiveLogoutProblemPage, safeArchiveNext } from "./page";
import { archiveLoginConfigured, archiveSessionValid, boundedForm, checkArchivePassword,
  clearArchiveCookie, countLoginAttempt, createArchiveSession, loginAttemptAllowed,
  revokeArchiveSession, centralArchiveConfigured, authenticateCentralArchive,
  centralArchiveSessionValid, centralArchiveTokenHash, createCentralArchiveSession, revokeCentralArchiveSession,
  type ArchiveLoginEnv } from "./auth";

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
  return site === "same-origin";
}

const escapeHtml = (value:string) => value.replace(/[&<>"']/gu, char => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[char]!));
const adminClock="CAST(unixepoch('subsec')*1000 AS INTEGER)";
const adminActor=`SELECT s.central_user_id FROM fd_central_archive_sessions s JOIN fd_archive_users u ON u.central_user_id=s.central_user_id JOIN fd_archive_admins a ON a.central_user_id=u.central_user_id WHERE s.token_hash=? AND s.expires_at>${adminClock} AND s.created_at<=${adminClock} AND s.created_at>${adminClock}-1800000 AND u.active=1 AND a.active=1`;
async function finishManagementBatch(run:()=>Promise<D1Result[]>, unchanged:string):Promise<Response> {
  try {
    const results=await run();
    if (!Array.isArray(results) || results.length!==2 || results.some(item=>
      item?.success!==true || !Number.isSafeInteger(item.meta?.changes) || item.meta.changes<0) ||
      ![0,1].includes(results[1]!.meta.changes) ||
      (results[0]!.meta.changes===0)!==(results[1]!.meta.changes===0)) throw new Error('unknown result');
    // Trigger-driven session and role revocations can increase the first count.
    return results[0]!.meta.changes>0 ? redirect('/archive/admin') : json(409,unchanged);
  } catch {
    return Response.json({error:'management_result_unknown',message:'操作結果無法確認，請先核對對照、角色及稽核紀錄，勿直接重試。'}, {status:503,headers:{'Cache-Control':'no-store'}});
  }
}
async function manageMappings(request:Request, db:D1Database):Promise<Response> {
  const tokenHash=await centralArchiveTokenHash(request);
  if (!tokenHash) return json(401,"login_required");
  const actor=adminActor;
  const current=await db.prepare(actor).bind(tokenHash).first<{central_user_id:string}>();
  if (!current) return json(403,"forbidden");
  if (request.method==='GET') {
    const rows=(await db.prepare('SELECT u.central_user_id,u.active,COALESCE(a.active,0) AS is_admin FROM fd_archive_users u LEFT JOIN fd_archive_admins a ON a.central_user_id=u.central_user_id ORDER BY u.central_user_id LIMIT 501').all<{central_user_id:string;active:number;is_admin:number}>()).results;
    if(rows.length>500) return json(503,'too_many_mappings');
    const entries=rows.map(row=>`<li><code>${escapeHtml(row.central_user_id)}</code>：${row.active?'啟用':'停用'}，${row.is_admin?'管理員':'一般使用者'}<form method="post" action="/archive/admin"><input type="hidden" name="userId" value="${escapeHtml(row.central_user_id)}"><input type="hidden" name="action" value="${row.active?'disable':'enable'}"><button>${row.active?'停用':'啟用'}</button></form>${row.active?`<form method="post" action="/archive/admin"><input type="hidden" name="userId" value="${escapeHtml(row.central_user_id)}"><input type="hidden" name="action" value="${row.is_admin?'revoke_admin':'grant_admin'}"><button>${row.is_admin?'撤銷管理員':'授予管理員'}</button></form>`:''}</li>`).join('');
    return new Response(`<!doctype html><html lang="zh-Hant"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>歷史資料身分管理</title><h1>歷史資料身分管理</h1><p>請先核對中央使用者 ID；本站對照不會授予中央網站資格。停用會撤銷本站中央 session。</p><form method="post" action="/archive/admin"><label>中央使用者 ID <input name="userId" maxlength="36" required></label><input type="hidden" name="action" value="add"><button>新增本站對照</button></form><ul>${entries}</ul><a href="/history">返回歷史資料</a></html>`,{headers:{'content-type':'text/html; charset=utf-8','cache-control':'no-store','content-security-policy':"default-src 'none'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",'x-content-type-options':'nosniff'}});
  }
  if(request.method!=='POST') return json(405,'method_not_allowed');
  if(!sameOriginPost(request)) return json(403,'forbidden');
  const form=await boundedForm(request);
  const action=form?.get('action') ?? '', userId=form?.get('userId') ?? '';
  if(!['add','disable','enable','grant_admin','revoke_admin'].includes(action) || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u.test(userId)) return json(400,'invalid_form');
  const guard=`EXISTS (${actor}) AND (SELECT count(*) FROM sqlite_master WHERE type='trigger' AND name IN ('fd_archive_revoke_on_disable','fd_archive_admin_disable_on_user_disable'))=2`;
  if(action==='grant_admin' || action==='revoke_admin') {
    const change=action==='grant_admin'
      ? db.prepare(`INSERT INTO fd_archive_admins(central_user_id,active) SELECT central_user_id,1 FROM fd_archive_users WHERE central_user_id=? AND active=1 AND ${guard} ON CONFLICT(central_user_id) DO UPDATE SET active=1 WHERE fd_archive_admins.active=0`).bind(userId,tokenHash)
      : db.prepare(`UPDATE fd_archive_admins SET active=0 WHERE central_user_id=? AND active=1 AND central_user_id<>(${actor}) AND ${guard}`).bind(userId,tokenHash,tokenHash);
    return finishManagementBatch(()=>db.batch([change,db.prepare(`INSERT INTO fd_admin_audit(id,created_at,actor_id,central_user_id,action) SELECT ?,${adminClock},(${actor}),?,? WHERE changes()>0`).bind(crypto.randomUUID(),tokenHash,userId,action==='grant_admin'?'grant':'revoke')]),'role_unchanged');
  }
  const mutation=action==='add'
    ? db.prepare(`INSERT INTO fd_archive_users(central_user_id,active) SELECT ?,1 WHERE ${guard} AND (SELECT count(*) FROM fd_archive_users)<500 ON CONFLICT(central_user_id) DO NOTHING`).bind(userId,tokenHash)
    : db.prepare(`UPDATE fd_archive_users SET active=? WHERE central_user_id=? AND active=? AND central_user_id<>(${actor}) AND ${guard}`).bind(action==='enable'?1:0,userId,action==='enable'?0:1,tokenHash,tokenHash);
  return finishManagementBatch(()=>db.batch([mutation,db.prepare(`INSERT INTO fd_mapping_audit(id,created_at,actor_id,central_user_id,action) SELECT ?,${adminClock},(${actor}),?,? WHERE changes()>0`).bind(crypto.randomUUID(),tokenHash,userId,action)]),'mapping_unchanged');
}

/** Historical routes fail closed; current-case details remain public. */
export async function routeArchiveAccess(request: Request, db: D1Database, env: Env & ArchiveLoginEnv): Promise<Response | null> {
  const url = new URL(request.url);
  const path = url.pathname;
  const page = path === "/history" || path === "/analytics";
  const alias = archivedPath(path);
  const legacy = legacyArchivePath(url);
  const loginRoute = path === "/archive/login";
  const logoutRoute = path === "/archive/logout";
  const adminRoute = path === "/archive/admin";
  const noteMatch = /^\/api\/v1\/archive\/cases\/([^/]+)\/note$/.exec(path);
  const detail = /^\/api\/v1\/cases\/([^/]+)(\/events)?$/u.exec(path);
  if (detail && detail[1] !== "live-history") {
    if (request.method !== "GET") return json(405, "method_not_allowed");
    let authenticated = false;
    try {
      if (env.ARCHIVE_AUTH_MODE === "central" && centralArchiveConfigured(env)) authenticated = await centralArchiveSessionValid(request, db);
      else if (env.ARCHIVE_AUTH_MODE === "legacy" && archiveLoginConfigured(env)) authenticated = await archiveSessionValid(request, db);
      const id = decodeURIComponent(detail[1]!);
      const response = detail[2] ? await listCaseEvents(id, db, getConfig(env), !authenticated) : await getCase(id, db, getConfig(env), !authenticated);
      // Do not let a shared cache turn an active response into access to a later archived record.
      return noStore(response);
    } catch { return json(503, "login_unavailable"); }
  }
  if (!page && !alias && !legacy && !loginRoute && !logoutRoute && !adminRoute && !noteMatch) return null;

  // This candidate always fails closed for archive routes. An absent mode or
  // a disabled guard cannot silently restore the original public behavior.
  if (!env.ARCHIVE_AUTH_MODE || !["legacy", "central"].includes(env.ARCHIVE_AUTH_MODE)) return json(503, "login_unavailable");
  const central = env.ARCHIVE_AUTH_MODE === "central";
  if (env.ARCHIVE_LOGIN_ENABLED !== "true") return json(503, "login_unavailable");
  // Logout requires only the active mode and D1, not a healthy login provider.
  if (logoutRoute) {
    if (request.method !== "POST") return json(405, "method_not_allowed");
    if (!sameOriginPost(request)) return json(403, "forbidden");
    try { if (central) await revokeCentralArchiveSession(request, db); else await revokeArchiveSession(request, db); }
    catch (error) {
      console.error("archive_logout_unavailable", {error_name: error instanceof Error ? error.name : "unknown"});
      return archiveLogoutProblemPage();
    }
    return redirect("/archive/login", 303, clearArchiveCookie());
  }
  if (central && !centralArchiveConfigured(env)) return json(503, "login_unavailable");
  if (!central && !archiveLoginConfigured(env)) return json(503, "login_unavailable");

  if (adminRoute) {
    if (!central) return json(404,'not_found');
    try { return await manageMappings(request,db); }
    catch { return json(503,'management_unavailable'); }
  }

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
    try {
      if (central) {
        if (!username || !password || new TextEncoder().encode(password).length > 256) return archiveLoginPage(next, true);
        const result = await authenticateCentralArchive(env, username, password, (request.headers.get("cf-connecting-ip") ?? "unknown").slice(0,64));
        if (!result.ok) return result.unavailable ? json(503, "login_unavailable") : archiveLoginPage(next, true);
        const cookie = await createCentralArchiveSession(db, result.userId);
        return cookie ? redirect(next, 303, cookie) : archiveLoginPage(next, true);
      }
      const attempts = await countLoginAttempt(request, db, env.ARCHIVE_LOGIN_RATE_KEY!, env.ARCHIVE_LOGIN_USERNAME!);
      if (!loginAttemptAllowed(attempts)) return archiveLoginPage(next, false, true);
      const valid = await checkArchivePassword(password, env.ARCHIVE_LOGIN_PASSWORD_HASH!, env.ARCHIVE_LOGIN_PEPPER_KEY!);
      if (username !== env.ARCHIVE_LOGIN_USERNAME || !valid) return archiveLoginPage(next, true);
      return redirect(next, 303, await createArchiveSession(db));
    } catch { return json(503, "login_unavailable"); }
  }

  if (legacy) {
    const target = new URL(url);
    target.pathname = legacy;
    return redirect(target.toString(), 307);
  }
  const search = path === ARCHIVE_PREFIX + "/cases" && request.method === "POST";
  if (noteMatch ? !["GET", "PUT"].includes(request.method) : !search && request.method !== "GET" && !(page && request.method === "HEAD")) return json(405, "method_not_allowed");
  let authenticated: boolean;
  try { authenticated = central ? await centralArchiveSessionValid(request, db) : await archiveSessionValid(request, db); }
  catch { return json(503, "login_unavailable"); }
  if (!authenticated) {
    if (!page) return json(401, "login_required");
    const next = safeArchiveNext(path + (path === "/history" ? url.search : ""));
    return redirect(`/archive/login?next=${encodeURIComponent(next)}`);
  }
  if (page) {
    const response=noStore(routeDashboard(request, true) ?? json(404, "not_found"));
    if (!central || request.method !== 'GET') return response;
    try {
      const hash=await centralArchiveTokenHash(request);
      if (hash && await db.prepare(adminActor).bind(hash).first()) {
        return new HTMLRewriter().on('.archive-session',{element(element) {element.append('<a class="button button-quiet" href="/archive/admin">管理歷史資料帳號</a>',{html:true});}}).transform(response);
      }
    } catch { /* History remains usable when the optional management link cannot be resolved. */ }
    return response;
  }
  if (noteMatch) {
    if (request.method === "PUT" && !sameOriginPost(request)) return json(403, "forbidden");
    let caseId: string; try { caseId = decodeURIComponent(noteMatch[1]!); } catch { return json(400, "invalid_case_id"); }
    return archiveCaseNote(request, db, getConfig(env), caseId);
  }
  if (search) {
    if (!sameOriginPost(request)) return json(403, "forbidden");
    return noStore(await searchArchiveCases(request, db, getConfig(env)));
  }
  if (alias === "/api/v1/stats/analytics") {
    return noStore(await archiveAnalytics(request, db, getConfig(env), env.ARCHIVE_AUTH_MODE));
  }
  const original = new URL(url);
  original.pathname = alias!;
  return noStore(await routeApi(new Request(original.toString(), request), db, getConfig(env)));
}
