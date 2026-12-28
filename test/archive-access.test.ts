import { beforeAll, describe, expect, it, vi } from "vitest";
import { env } from "cloudflare:workers";
import { archiveAnalytics } from "../src/archive-access/analytics-cache";
import { getConfig } from "../src/config";
import worker from "../src/index";
import { reconcileCases } from "../src/cases/reconcile";
import { routeArchiveAccess } from "../src/archive-access/router";
import { checkArchivePassword, countLoginAttempt, createArchiveSession, type ArchiveLoginEnv } from "../src/archive-access/auth";

const BASE = "https://tracker.example";
const PASSWORD = "correct-fixture-password";
const PEPPER_HEX = "cd".repeat(32);
let secured: Env & ArchiveLoginEnv;

async function fixtureVerifier(password: string, salt: Uint8Array): Promise<string> {
  const pepper = Uint8Array.from({ length: 32 }, () => 0xcd);
  const pepperKey = await crypto.subtle.importKey("raw", pepper, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const protectedPassword = await crypto.subtle.sign("HMAC", pepperKey, new TextEncoder().encode(`twfet-archive-login\0${password}`));
  const key = await crypto.subtle.importKey("raw", protectedPassword, "PBKDF2", false, ["deriveBits"]);
  const hash = new Uint8Array(await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt, iterations: 100_000 }, key, 256));
  const toHex = (value: Uint8Array) => Array.from(value, (byte) => byte.toString(16).padStart(2, "0")).join("");
  return `pbkdf2-sha256-peppered$100000$${toHex(salt)}$${toHex(hash)}`;
}

beforeAll(async () => {
  const salt = Uint8Array.from({ length: 16 }, (_, index) => index + 1);
  secured = { ...env, ARCHIVE_LOGIN_ENABLED: "true", ARCHIVE_AUTH_MODE: "legacy", ARCHIVE_LOGIN_USERNAME: "admin",
    ARCHIVE_LOGIN_PASSWORD_HASH: await fixtureVerifier(PASSWORD, salt), ARCHIVE_LOGIN_PEPPER_KEY: PEPPER_HEX,
    ARCHIVE_LOGIN_RATE_KEY: "ab".repeat(32) } as Env & ArchiveLoginEnv;
});

async function seedCase(): Promise<void> {
  await reconcileCases(env.DB, [{
    acceptedAt: "2026-09-16T07:05:45.000Z", caseClass: "緊急救護", caseType: "急病",
    district: "豐原區", locationRaw: "豐原區中正路123號", locationNormalized: "豐原區中正路123號",
    dispatchUnits: ["第一分隊"], rawStatus: "已出動", normalizedStatus: "DISPATCHED", sourceCaseId: null,
  }], "2026-09-16T07:06:00.000Z", { missingThreshold: 3, telegramEnabled: false });
}

function request(path: string, cookie?: string): Request {
  return new Request(BASE + path, cookie ? { headers: { Cookie: cookie } } : undefined);
}

function login(password = PASSWORD, next = "/history", origin = BASE): Request {
  return new Request(BASE + "/archive/login", {
    method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded", Origin: origin,
      "CF-Connecting-IP": "203.0.113.42" },
    body: new URLSearchParams({ username: "admin", password, next }),
  });
}

async function cookie(): Promise<string> {
  const response = await worker.fetch(login(), secured);
  expect(response.status).toBe(303);
  return response.headers.get("set-cookie")!.split(";", 1)[0]!;
}

describe("archive password login", () => {
  it("authorizes every warm analytics hit and keeps the response private", async () => {
    const path = "/api/v1/archive/stats/analytics?days=7";
    const session = await cookie();
    const batch = vi.spyOn(env.DB, "batch");
    try {
      const first = await worker.fetch(request(path, session), secured);
      expect(first.status).toBe(200);
      const content = await first.text();
      expect(batch).toHaveBeenCalled();
      batch.mockClear();
      const second = await worker.fetch(request(path, session), secured);
      expect(second.headers.get("cache-control")).toBe("no-store");
      expect(await second.text()).toEqual(content);
      expect(batch).not.toHaveBeenCalled();
      expect((await worker.fetch(request(path), secured)).status).toBe(401);
      await env.DB.prepare("UPDATE archive_login_sessions SET expires_at=0").run();
      expect((await worker.fetch(request(path, session), secured)).status).toBe(401);
    } finally { batch.mockRestore(); }
  });

  it("partitions cached aggregates by period, local date, scope and visibility and bounds freshness", async () => {
    const cfg = getConfig(secured);
    const start = Date.parse("2026-09-16T15:58:00Z");
    const batch = vi.spyOn(env.DB,"batch");
    const read = async (offset:number, query="days=30", config=cfg) => {
      const result = await archiveAnalytics(request("/api/v1/archive/stats/analytics?" + query),env.DB,config,"legacy",new Date(start + offset));
      await result.text();
      return result.status;
    };
    try {
      expect(await read(0)).toBe(200);
      batch.mockClear();
      await read(59000);
      expect(batch).not.toHaveBeenCalled();
      for (const run of [
        () => read(60001), () => read(60002,"days=7"),
        () => read(60002,"days=30&source_id=taichung-fire"),
        () => read(60002,"days=30",{...cfg,publicSourceIds:["taichung-fire","keelung-fire"]}),
        () => read(120000),
      ]) {
        expect(await run()).toBe(200);
        expect(batch).toHaveBeenCalled();
        batch.mockClear();
      }
      expect(await read(120000,"days=30&source_id=not-registered")).toBe(400);
      expect(await read(120000,"days=30x")).toBe(400);
      expect(batch).not.toHaveBeenCalled();
    } finally { batch.mockRestore(); }
  });

  it("requires an authorized same-origin history search before reading a page", async () => {
    const session = await cookie();
    const search = (origin:string, token:string) => worker.fetch(new Request(BASE + "/api/v1/archive/cases?date=2026-09-16", {
      method:"POST",headers:{Origin:origin,Cookie:token,"Content-Type":"application/json"},
      body: JSON.stringify({keyword:"",status:"",listing:"",cursor:null})
    }),secured);
    expect((await search(BASE,"")).status).toBe(401);
    expect((await search("https://other.example",session)).status).toBe(403);
    const result = await search(BASE,session);
    expect(result.status).toBe(200);
    expect(result.headers.get("cache-control")).toBe("no-store");
  });

  it("protects shared case notes and detects concurrent edits", async () => {
    await seedCase(); const id = (await env.DB.prepare("SELECT id FROM cases WHERE source_id='taichung-fire' LIMIT 1").first<{id:string}>())!.id;
    const path = "/api/v1/archive/cases/" + encodeURIComponent(id) + "/note";
    expect((await worker.fetch(request(path), secured)).status).toBe(401);
    expect((await worker.fetch(request(path), env)).status).toBe(503);
    const session = await cookie();
    const put = (note: string, revision: number, origin = BASE) => new Request(BASE + path, { method:"PUT", headers:{ Cookie:session, Origin:origin, "Content-Type":"application/json" }, body:JSON.stringify({note,revision}) });
    expect((await worker.fetch(put("bad",0,"https://evil.example"), secured)).status).toBe(403);
    const initial = await worker.fetch(put("測試備註",0), secured); expect(initial.status).toBe(200); expect(initial.headers.get("cache-control")).toBe("no-store");
    expect((await worker.fetch(put("stale",0), secured)).status).toBe(409);
    expect((await worker.fetch(put("更新",1), secured)).status).toBe(200);
    const read = await worker.fetch(request(path,session), secured); expect(await read.json()).toMatchObject({data:{note:"更新",revision:2}});
    expect((await worker.fetch(put("x".repeat(2001),2), secured)).status).toBe(400);
    expect((await worker.fetch(request("/api/v1/archive/cases/live%3Aabc/note",session), secured)).status).toBe(404);
    await env.DB.prepare("UPDATE cases SET source_id='taipei-fire' WHERE id=?").bind(id).run();
    expect((await worker.fetch(request(path,session), secured)).status).toBe(404);
  });

  it("accepts a rotated six-digit verifier without changing the login protocol", async () => {
    const password = "604829";
    const salt = Uint8Array.from({ length: 16 }, (_, index) => index + 20);
    const verifier = await fixtureVerifier(password, salt);
    expect(await checkArchivePassword(password, verifier, PEPPER_HEX)).toBe(true);
    expect(await checkArchivePassword("604828", verifier, PEPPER_HEX)).toBe(false);
    expect(await checkArchivePassword(password, verifier, "00".repeat(32))).toBe(false);
    expect(await checkArchivePassword(password, verifier.replace("100000", "210000"), PEPPER_HEX)).toBe(false);
    const rotated = { ...secured, ARCHIVE_LOGIN_PASSWORD_HASH: verifier };
    const response = await worker.fetch(login(password), rotated);
    expect(response.status).toBe(303);
    const session = response.headers.get("set-cookie")!.split(";", 1)[0]!;
    expect((await worker.fetch(request("/history", session), rotated)).status).toBe(200);
  });

  it("fails closed when the independent pepper secret is missing", async () => {
    const { ARCHIVE_LOGIN_PEPPER_KEY: _, ...withoutPepper } = secured;
    expect((await worker.fetch(request("/archive/login"), withoutPepper as Env & ArchiveLoginEnv)).status).toBe(503);
  });

  it("fails closed while the archive guard is disabled", async () => {
    await seedCase();
    const [page, listing, analytics, loginPage] = await Promise.all([
      worker.fetch(request("/history"), env),
      worker.fetch(request("/api/v1/archive/cases?date=2026-09-16&limit=1"), env),
      worker.fetch(request("/api/v1/archive/stats/analytics?days=7"), env),
      worker.fetch(request("/archive/login"), env),
    ]);
    expect(page.status).toBe(503);
    expect(listing.status).toBe(503);
    expect(analytics.status).toBe(503);
    expect(loginPage.status).toBe(503);
  });

  it("fails closed if credentials are not configured", async () => {
    const incomplete = { ...env, ARCHIVE_LOGIN_ENABLED: "true", ARCHIVE_LOGIN_USERNAME: "admin" } as Env & ArchiveLoginEnv;
    for (const path of ["/history", "/archive/login", "/api/v1/archive/cases?date=2026-09-16",
      "/api/v1/cases?date=2026-09-16"]) {
      const response = await worker.fetch(request(path), incomplete);
      expect(response.status).toBe(503);
      expect(response.headers.get("cache-control")).toBe("no-store");
    }
    expect((await worker.fetch(request("/api/v1/cases?listing_state=ACTIVE&limit=1"), incomplete)).status).toBe(200);
  });

  it("shows a responsive login form and checks authentication before archive queries", async () => {
    const page = await worker.fetch(request("/archive/login?next=/analytics"), secured);
    expect(page.status).toBe(200);
    expect(page.headers.get("cache-control")).toBe("no-store");
    expect(page.headers.get("content-security-policy")).toContain("form-action 'self'");
    expect(page.headers.get("referrer-policy")).toBe("same-origin");
    const html = await page.text();
    expect(html).toContain('class="site-header"');
    expect(html).toContain('class="brand-mark"');
    expect(html).toContain("Taiwan Fire &amp; EMS Tracker");
    expect(html).toContain('aria-labelledby="loginTitle"');
    expect(html).toContain("@media(max-width:600px)");
    expect(html).toContain('autocomplete="current-password"');
    expect(html).toContain('name="next" value="/analytics"');
    expect(html).toContain("width:min(100%,440px)");
    const noQueryDb = new Proxy(env.DB, { get(target, name) {
      if (name === "prepare") throw new Error("D1 queried before missing session was checked");
      return Reflect.get(target, name);
    } }) as D1Database;
    const response = await routeArchiveAccess(request("/api/v1/archive/cases?date=2026-09-16"), noQueryDb, secured);
    expect(response?.status).toBe(401);
    const history = await routeArchiveAccess(request("/history"), noQueryDb, secured);
    expect(history?.status).toBe(303);
    expect(history?.headers.get("location")).toBe("/archive/login?next=%2Fhistory");
  });

  it("serves authenticated pages and archived data without a shared cache", async () => {
    await seedCase();
    const session = await cookie();
    const page = await worker.fetch(request("/history", session), secured);
    expect(page.status).toBe(200);
    expect(page.headers.get("cache-control")).toBe("no-store");
    expect(await page.text()).toContain('action="/archive/logout"');
    const listing = await worker.fetch(request("/api/v1/archive/cases?date=2026-09-16&limit=1", session), secured);
    expect(listing.status).toBe(200);
    expect(listing.headers.get("cache-control")).toBe("no-store");
    expect((await listing.json() as { data: unknown[] }).data).toHaveLength(1);
    expect((await worker.fetch(request("/api/v1/archive/stats/daily?date=2026-09-16", session), secured)).status).toBe(200);
  });

  it("rejects wrong passwords, forged sessions and excessive attempts", async () => {
    const invalid = await worker.fetch(login("wrong"), secured);
    expect(invalid.status).toBe(401);
    expect(invalid.headers.get("set-cookie")).toBeNull();
    expect((await worker.fetch(request("/api/v1/archive/cases", "__Host-twfet_archive=" + "f".repeat(64)), secured)).status).toBe(401);
    for (let index = 0; index < 5; index++) expect((await worker.fetch(login("wrong"), secured)).status).toBe(401);
    expect((await worker.fetch(login(), secured)).status).toBe(429);
  });

  it("retains a canonical county selection through login without forwarding arbitrary query data", async () => {
    const next = "/history?source_id=penghu-fire";
    const redirect = await worker.fetch(request(next), secured);
    expect(redirect.headers.get("location")).toBe("/archive/login?next=" + encodeURIComponent(next));
    const page = await worker.fetch(request(redirect.headers.get("location")!), secured);
    expect(await page.text()).toContain('value="' + next + '"');
    expect((await worker.fetch(login(PASSWORD, next), secured)).headers.get("location")).toBe(next);
    for (const suffix of ["&next=//other.example", "%22", '" onclick="x']) {
      expect((await worker.fetch(login(PASSWORD, next + suffix), secured)).headers.get("location")).toBe("/history");
    }
  });

  it("keeps archived details and events private even when the guard is switched off", async () => {
    await seedCase();
    const id = (await env.DB.prepare("SELECT id FROM cases LIMIT 1").first<{id:string}>())!.id;
    await env.DB.prepare("UPDATE cases SET listing_state='NOT_LISTED' WHERE id=?").bind(id).run();
    const session = await cookie();
    const disabled = { ...secured, ARCHIVE_LOGIN_ENABLED: "false" };
    for (const path of ["/api/v1/cases/" + id, "/api/v1/cases/" + id + "/events"]) {
      expect((await worker.fetch(request(path, session), secured)).status).toBe(200);
      expect((await worker.fetch(request(path), secured)).status).toBe(404);
      expect((await worker.fetch(request(path, session), disabled)).status).toBe(404);
    }
  });

  it("rejects cross-site login and open redirects, and revokes logout sessions", async () => {
    expect((await worker.fetch(login(PASSWORD, "/history", "https://attacker.example"), secured)).status).toBe(403);
    const response = await worker.fetch(login(PASSWORD, "https://attacker.example/"), secured);
    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe("/history");
    const session = response.headers.get("set-cookie")!.split(";", 1)[0]!;
    const logout = await worker.fetch(new Request(BASE + "/archive/logout", { method: "POST", headers: { Origin: BASE, Cookie: session } }), secured);
    expect(logout.status).toBe(303);
    expect(logout.headers.get("set-cookie")).toContain("Max-Age=0");
    expect((await worker.fetch(request("/history", session), secured)).status).toBe(303);
  });

  it("retries one transient D1 logout failure and confirms session revocation", async () => {
    const session = await cookie();
    let deletes = 0;
    const db = new Proxy(env.DB, { get(target, name) {
      if (name === "prepare") return (sql: string) => {
        if (sql.startsWith("DELETE FROM archive_login_sessions WHERE token_hash = ?") && ++deletes === 1) {
          throw new Error("D1_ERROR: Network connection lost.");
        }
        return target.prepare(sql);
      };
      return Reflect.get(target, name);
    } }) as D1Database;
    const warning = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    try {
      const response = await worker.fetch(new Request(BASE + "/archive/logout", {
        method: "POST", headers: { Origin: BASE, Cookie: session },
      }), { ...secured, DB: db });
      expect(response.status).toBe(303);
      expect(response.headers.get("set-cookie")).toContain("Max-Age=0");
      expect(deletes).toBe(2);
      expect((await worker.fetch(request("/history", session), secured)).status).toBe(303);
      expect(warning).toHaveBeenCalledOnce();
    } finally { warning.mockRestore(); }
  });

  it("keeps the cookie and shows a retry page when revocation cannot be confirmed", async () => {
    const session = await cookie();
    const db = new Proxy(env.DB, { get(target, name) {
      if (name === "prepare") return (sql: string) => {
        if (sql.startsWith("DELETE FROM archive_login_sessions WHERE token_hash = ?")) throw new Error("D1_ERROR: persistent failure");
        return target.prepare(sql);
      };
      return Reflect.get(target, name);
    } }) as D1Database;
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      const response = await worker.fetch(new Request(BASE + "/archive/logout", {
        method: "POST", headers: { Origin: BASE, Cookie: session },
      }), { ...secured, DB: db });
      expect(response.status).toBe(503);
      expect(response.headers.get("set-cookie")).toBeNull();
      expect(response.headers.get("cache-control")).toBe("no-store");
      expect(await response.text()).toContain("重試登出");
      expect((await worker.fetch(request("/history", session), secured)).status).toBe(200);
      expect(log).toHaveBeenCalledOnce();
    } finally { log.mockRestore(); }
  });

  it("allows logout when login credentials are temporarily unavailable", async () => {
    const session = await cookie();
    const { ARCHIVE_LOGIN_PEPPER_KEY: _, ...withoutPepper } = secured;
    const response = await worker.fetch(new Request(BASE + "/archive/logout", {
      method: "POST", headers: { Origin: BASE, Cookie: session },
    }), withoutPepper as Env & ArchiveLoginEnv);
    expect(response.status).toBe(303);
    expect(response.headers.get("set-cookie")).toContain("Max-Age=0");
    expect((await worker.fetch(request("/history", session), secured)).status).toBe(303);
  });

  it("accepts same-origin Safari form posts without Origin while rejecting cross-site posts", async () => {
    const form = new URLSearchParams({ username: "admin", password: PASSWORD, next: "/history" });
    const post = (headers: Record<string, string>) => new Request(BASE + "/archive/login", {
      method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded", ...headers }, body: form,
    });
    const referrerOnly = await worker.fetch(post({ Referer: BASE + "/archive/login?next=%2Fhistory" }), secured);
    expect(referrerOnly.status).toBe(303);
    const fetchMetadataOnly = await worker.fetch(post({ "Sec-Fetch-Site": "same-origin" }), secured);
    expect(fetchMetadataOnly.status).toBe(303);
    expect((await worker.fetch(post({}), secured)).status).toBe(403);
    expect((await worker.fetch(post({ Referer: "https://attacker.example/" }), secured)).status).toBe(403);
    expect((await worker.fetch(post({ Origin: BASE, "Sec-Fetch-Site": "cross-site" }), secured)).status).toBe(403);
  });

  it("keeps login usable when bounded cleanup fails", async () => {
    const db = new Proxy(env.DB, { get(target, name) {
      if (name === "prepare") return (sql: string) => {
        if (sql.startsWith("DELETE FROM archive_login_")) throw new Error("cleanup unavailable");
        return target.prepare(sql);
      };
      return Reflect.get(target, name);
    } }) as D1Database;
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      expect(await countLoginAttempt(login(), db, secured.ARCHIVE_LOGIN_RATE_KEY!, "admin")).toBe(1);
      expect(await createArchiveSession(db)).toContain("__Host-twfet_archive=");
      expect(log).toHaveBeenCalledTimes(2);
    } finally { log.mockRestore(); }
  });

  it("expires sessions and redirects legacy heavy queries while keeping live cases public", async () => {
    const session = await cookie();
    await env.DB.prepare("UPDATE archive_login_sessions SET expires_at = 0").run();
    expect((await worker.fetch(request("/api/v1/archive/stats/analytics?days=30", session), secured)).status).toBe(401);
    const oldListing = await worker.fetch(request("/api/v1/cases?date=2026-09-16&limit=1"), secured);
    expect(oldListing.status).toBe(307);
    expect(oldListing.headers.get("location")).toBe(`${BASE}/api/v1/archive/cases?date=2026-09-16&limit=1`);
    expect((await worker.fetch(request("/api/v1/cases?listing_state=ACTIVE&limit=1"), secured)).status).toBe(200);
  });
});
