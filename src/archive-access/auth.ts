/** Small, single-account login for the database-heavy public archive. */
export interface ArchiveLoginEnv {
  ARCHIVE_LOGIN_ENABLED?: string;
  ARCHIVE_LOGIN_USERNAME?: string;
  ARCHIVE_LOGIN_PASSWORD_HASH?: string;
  ARCHIVE_LOGIN_PEPPER_KEY?: string;
  ARCHIVE_LOGIN_RATE_KEY?: string;
  ARCHIVE_AUTH_MODE?: string;
  ARCHIVE_SITE_ID?: string;
  ARCHIVE_SITE_SECRET?: string;
  AUTH?: { authenticate(input: { siteId: string; siteSecret: string; username: string; password: string; ip: string }): Promise<
    {ok:true; userId:string; status:"active"; allowed:true} | {ok:false;code:"invalid"|"unavailable"}
  > };
}

const COOKIE = "__Host-twfet_archive";
const SESSION_MS = 30 * 60_000;
const SESSION_DB_NOW = "CAST(unixepoch('subsec')*1000 AS INTEGER)";
const WINDOW_MS = 15 * 60_000;
const MAX_ATTEMPTS = 6;
const decoder = new TextDecoder();
const encoder = new TextEncoder();

function hex(bytes: Uint8Array): string {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function fromHex(value: string): Uint8Array | null {
  if (!/^(?:[0-9a-f]{2})+$/iu.test(value)) return null;
  return Uint8Array.from(value.match(/.{2}/gu)!, (part) => Number.parseInt(part, 16));
}

async function digest(value: string): Promise<string> {
  return hex(new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode(value))));
}

export function archiveLoginConfigured(env: ArchiveLoginEnv): boolean {
  const hash = env.ARCHIVE_LOGIN_PASSWORD_HASH ?? "";
  const parts = hash.split("$");
  return env.ARCHIVE_LOGIN_ENABLED === "true"
    && typeof env.ARCHIVE_LOGIN_USERNAME === "string" && /^[a-zA-Z0-9_.-]{3,64}$/u.test(env.ARCHIVE_LOGIN_USERNAME)
    && parts.length === 4 && parts[0] === "pbkdf2-sha256-peppered"
    && parts[1] === "100000"
    && !!parts[2] && /^[0-9a-f]{32,128}$/iu.test(parts[2])
    && !!parts[3] && /^[0-9a-f]{64}$/iu.test(parts[3])
    && /^[0-9a-f]{64}$/iu.test(env.ARCHIVE_LOGIN_PEPPER_KEY ?? "")
    && /^[0-9a-f]{64}$/iu.test(env.ARCHIVE_LOGIN_RATE_KEY ?? "");
}

export async function checkArchivePassword(password: string, encoded: string, pepperHex: string): Promise<boolean> {
  const [algorithm, iterationText, saltHex, expectedHex] = encoded.split("$");
  const salt = fromHex(saltHex ?? "");
  const expected = fromHex(expectedHex ?? "");
  const pepper = fromHex(pepperHex);
  const iterations = Number(iterationText);
  if (algorithm !== "pbkdf2-sha256-peppered" || iterations !== 100_000 || !salt || salt.length < 16
    || !expected || expected.length !== 32 || !pepper || pepper.length !== 32) return false;
  const pepperKey = await crypto.subtle.importKey("raw", pepper, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const protectedPassword = await crypto.subtle.sign("HMAC", pepperKey, encoder.encode(`twfet-archive-login\0${password}`));
  const key = await crypto.subtle.importKey("raw", protectedPassword, "PBKDF2", false, ["deriveBits"]);
  const actual = new Uint8Array(await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt, iterations }, key, 256));
  let difference = 0;
  for (let index = 0; index < expected.length; index += 1) difference |= actual[index]! ^ expected[index]!;
  return difference === 0;
}

function sessionToken(request: Request): string | null {
  const cookie = request.headers.get("cookie") ?? "";
  const match = new RegExp(`(?:^|;\\s*)${COOKIE}=([a-f0-9]{64})(?:;|$)`, "iu").exec(cookie);
  return match?.[1] ?? null;
}

export async function centralArchiveTokenHash(request: Request): Promise<string | null> {
  const token = sessionToken(request);
  return token ? digest(token) : null;
}

export async function archiveSessionValid(request: Request, db: D1Database): Promise<boolean> {
  const token = sessionToken(request);
  if (!token) return false;
  const row = await db.prepare(`SELECT 1 AS valid FROM archive_login_sessions WHERE token_hash = ? AND expires_at > ${SESSION_DB_NOW} AND created_at > ${SESSION_DB_NOW}-? AND created_at <= ${SESSION_DB_NOW} LIMIT 1`)
    .bind(await digest(token), SESSION_MS).first<{ valid: number }>();
  return row?.valid === 1;
}

export async function createArchiveSession(db: D1Database, now = Date.now()): Promise<string> {
  const token = hex(crypto.getRandomValues(new Uint8Array(32)));
  const result = await db.prepare("INSERT INTO archive_login_sessions(token_hash, created_at, expires_at) VALUES (?, ?, ?)")
    .bind(await digest(token), now, now + SESSION_MS).run();
  // Do not hand out a cookie unless D1 confirms that exactly one session was
  // inserted. An ambiguous response can still mean the insert committed.
  if (result?.success !== true || result.meta?.changes !== 1)
    throw new Error("session creation outcome unknown");
  // Cleanup is bounded by expiry indexes and occurs only at login.
  try {
    await db.prepare("DELETE FROM archive_login_sessions WHERE token_hash IN (SELECT token_hash FROM archive_login_sessions WHERE expires_at <= ? LIMIT 100)").bind(now).run();
  } catch (error) {
    console.error("archive_session_cleanup_unavailable", { error_name: error instanceof Error ? error.name : "unknown" });
  }
  return `${COOKIE}=${token}; Path=/; Max-Age=${SESSION_MS / 1000}; HttpOnly; Secure; SameSite=Strict`;
}

export async function revokeArchiveSession(request: Request, db: D1Database): Promise<void> {
  const token = sessionToken(request);
  if (!token) return;
  await revokeSessionToken(db,"archive_login_sessions",token);
}

async function revokeSessionToken(db: D1Database, table: "archive_login_sessions" | "fd_central_archive_sessions", token: string): Promise<void> {
  const tokenHash = await digest(token);
  const revoke = async () => {
    const result = await db.prepare(`DELETE FROM ${table} WHERE token_hash = ?`).bind(tokenHash).run();
    if (result?.success !== true || !Number.isInteger(result.meta?.changes) || result.meta.changes < 0 || result.meta.changes > 1)
      throw new Error('session revocation outcome unknown');
  };
  try { await revoke(); }
  catch (error) {
    const message = error instanceof Error ? `${error.message} ${error.cause instanceof Error ? error.cause.message : ""}` : "";
    // DELETE by primary key is idempotent. D1 does not automatically retry writes.
    if (!/Network connection lost|storage caused object to be reset|reset because its code was updated|Cannot resolve D1 DB due to transient issue|D1 DB is overloaded/iu.test(message)) throw error;
    console.warn("archive_logout_retry", { error_name: error instanceof Error ? error.name : "unknown" });
    await new Promise<void>((resolve) => setTimeout(resolve, 40 + crypto.getRandomValues(new Uint8Array(1))[0]! % 40));
    await revoke();
  }
}

export function clearArchiveCookie(): string {
  return `${COOKIE}=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Strict`;
}

export async function countLoginAttempt(request: Request, db: D1Database, rateKey: string, username: string, now = Date.now()): Promise<number> {
  const ip = (request.headers.get("cf-connecting-ip") ?? "unknown").slice(0, 64);
  const keyBytes = fromHex(rateKey);
  if (!keyBytes || keyBytes.length !== 32) throw new Error("Archive login rate key is invalid");
  const key = await crypto.subtle.importKey("raw", keyBytes, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const attemptKey = hex(new Uint8Array(await crypto.subtle.sign("HMAC", key, encoder.encode(`${ip}\0${username}`))));
  const windowId = Math.floor(now / WINDOW_MS);
  // Keep the increment atomic. D1's run() is the documented write path;
  // a separate read can only observe the same or a higher concurrent count.
  const increment = await db.prepare(`INSERT INTO archive_login_attempts(attempt_key, window_id, attempt_count)
    VALUES (?, ?, 1) ON CONFLICT(attempt_key, window_id)
    DO UPDATE SET attempt_count = attempt_count + 1`)
    .bind(attemptKey, windowId).run();
  if (increment?.success !== true || increment.meta?.changes !== 1) throw new Error("login attempt outcome unknown");
  const result = await db.prepare("SELECT attempt_count FROM archive_login_attempts WHERE attempt_key = ? AND window_id = ? LIMIT 1")
    .bind(attemptKey, windowId).first<{ attempt_count: number }>();
  if (!Number.isSafeInteger(result?.attempt_count) || result!.attempt_count < 1) throw new Error("invalid login attempt count");
  // A single indexed cleanup keeps the table bounded even across long uptimes.
  try {
    await db.prepare("DELETE FROM archive_login_attempts WHERE rowid IN (SELECT rowid FROM archive_login_attempts WHERE window_id < ? LIMIT 100)").bind(windowId - 96).run();
  } catch (error) {
    console.error("archive_attempt_cleanup_unavailable", { error_name: error instanceof Error ? error.name : "unknown" });
  }
  return result?.attempt_count ?? MAX_ATTEMPTS + 1;
}

export function loginAttemptAllowed(count: number): boolean { return count <= MAX_ATTEMPTS; }

export async function boundedForm(request: Request): Promise<URLSearchParams | null> {
  if (!(request.headers.get("content-type") ?? "").toLowerCase().startsWith("application/x-www-form-urlencoded")) return null;
  const reader = request.body?.getReader();
  if (!reader) return null;
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > 4096) return null;
      chunks.push(value);
    }
  } finally { await reader.cancel().catch(() => undefined); reader.releaseLock(); }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
  return new URLSearchParams(decoder.decode(bytes));
}
/** Central mode uses its own session table, invalidating legacy anonymous tokens. */
export function centralArchiveConfigured(env: ArchiveLoginEnv): boolean {
  return env.ARCHIVE_LOGIN_ENABLED === "true" && env.ARCHIVE_AUTH_MODE === "central"
    && /^[a-z0-9_.-]{3,64}$/u.test(env.ARCHIVE_SITE_ID ?? "")
    && /^[a-f0-9]{64}$/u.test(env.ARCHIVE_SITE_SECRET ?? "")
    && typeof env.AUTH?.authenticate === "function";
}

export async function authenticateCentralArchive(env: ArchiveLoginEnv, username: string, password: string, ip: string): Promise<{ok:true; userId:string}|{ok:false; unavailable:boolean}> {
  if (!centralArchiveConfigured(env)) return {ok:false, unavailable:true};
  try {
    const result = await env.AUTH!.authenticate({ siteId:env.ARCHIVE_SITE_ID!, siteSecret:env.ARCHIVE_SITE_SECRET!, username, password, ip });
    if (result.ok === true && result.status === "active" && result.allowed === true && typeof result.userId === "string" && result.userId.length > 0 && result.userId.length <= 128) return {ok:true, userId:result.userId};
    return {ok:false, unavailable:result.ok !== false || result.code !== "invalid"};
  } catch { return {ok:false, unavailable:true}; }
}

export async function centralArchiveSessionValid(request: Request, db: D1Database): Promise<boolean> {
  const token = sessionToken(request);
  if (!token) return false;
  const row = await db.prepare(`SELECT 1 AS valid FROM fd_central_archive_sessions s
    JOIN fd_archive_users u ON u.central_user_id=s.central_user_id
    WHERE s.token_hash=? AND s.expires_at>${SESSION_DB_NOW} AND s.created_at>${SESSION_DB_NOW}-? AND s.created_at<=${SESSION_DB_NOW} AND u.active=1
      AND (SELECT count(*) FROM sqlite_master WHERE type='trigger' AND name IN ('fd_archive_revoke_on_disable','fd_archive_admin_disable_on_user_disable'))=2 LIMIT 1`)
    .bind(await digest(token), SESSION_MS).first<{valid:number}>();
  return row?.valid === 1;
}

export async function createCentralArchiveSession(db: D1Database, userId: string, now = Date.now()): Promise<string | null> {
  const token = hex(crypto.getRandomValues(new Uint8Array(32)));
  // The insert atomically checks the explicitly provisioned, active local mapping.
  const inserted = await db.prepare(`INSERT INTO fd_central_archive_sessions(token_hash,central_user_id,created_at,expires_at)
    SELECT ?,central_user_id,?,? FROM fd_archive_users WHERE central_user_id=? AND active=1
      AND (SELECT count(*) FROM sqlite_master WHERE type='trigger' AND name IN ('fd_archive_revoke_on_disable','fd_archive_admin_disable_on_user_disable'))=2 RETURNING token_hash`)
    .bind(await digest(token), now, now+SESSION_MS, userId).first<{token_hash:string}>();
  if (!inserted) return null;
  try { await db.prepare("DELETE FROM fd_central_archive_sessions WHERE token_hash IN (SELECT token_hash FROM fd_central_archive_sessions WHERE expires_at <= ? LIMIT 100)").bind(now).run(); }
  catch (error) { console.error("archive_session_cleanup_unavailable", { error_name: error instanceof Error ? error.name : "unknown" }); }
  return `${COOKIE}=${token}; Path=/; Max-Age=${SESSION_MS / 1000}; HttpOnly; Secure; SameSite=Strict`;
}

export async function revokeCentralArchiveSession(request: Request, db: D1Database): Promise<void> {
  const token = sessionToken(request);
  if (token) await revokeSessionToken(db,"fd_central_archive_sessions",token);
}
