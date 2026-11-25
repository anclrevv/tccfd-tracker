// Test-only adapter: the four original business suites exercise an already
// authenticated reader. Security tests use the unwrapped real Worker.
import worker from "../src/index";

const token = "b".repeat(64);

export default {
  ...worker,
  async fetch(request: Request, originalEnv: Env): Promise<Response> {
    const db = originalEnv.DB;
    const now = Date.now();
    const hash = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token))),
      value => value.toString(16).padStart(2, "0")).join("");
    await db.prepare("INSERT OR IGNORE INTO fd_archive_users(central_user_id,active) VALUES('regression-fixture',1)").run();
    await db.prepare("INSERT OR IGNORE INTO fd_central_archive_sessions(token_hash,central_user_id,created_at,expires_at) VALUES(?,'regression-fixture',?,?)")
      .bind(hash, now, now + 3600000).run();
    const headers = new Headers(request.headers);
    if (!headers.has("cookie")) headers.set("cookie", `__Host-twfet_archive=${token}`);
    const configured = { ...originalEnv, ARCHIVE_LOGIN_ENABLED:"true", ARCHIVE_AUTH_MODE:"central", ARCHIVE_SITE_ID:"fd-site",
      ARCHIVE_SITE_SECRET:"a".repeat(64), AUTH:{authenticate:async () => ({ok:false,code:"invalid"})} } as unknown as Env;
    const first = new Request(request, {headers});
    const response = await worker.fetch(first, configured);
    if (response.status !== 307) return response;
    const location = response.headers.get("location");
    if (!location) return response;
    return worker.fetch(new Request(new URL(location, request.url), {method:request.method,headers}), configured);
  },
};
