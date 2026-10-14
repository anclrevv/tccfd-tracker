import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { classifyHeartbeatError, createCloudflareAccessHeartbeatAdapter, runWatchdog, WATCHDOG_STATUS } from "./twfet-watchdog.mjs";

test("classifies protected endpoint failures without exposing error text", () => {
  assert.equal(classifyHeartbeatError({ status: 401 }), WATCHDOG_STATUS.AUTH_FAILED);
  assert.equal(classifyHeartbeatError({ code: "ETIMEDOUT" }), WATCHDOG_STATUS.NETWORK_UNAVAILABLE);
  assert.equal(classifyHeartbeatError(new Error("boom")), WATCHDOG_STATUS.WATCHDOG_ERROR);
});

test("does not notify on the first failure, then persists a qualified outage and recovers", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "twfet-watchdog-"));
  const statePath = path.join(dir, "state.json");
  const stale = await runWatchdog({ statePath, now: "2026-10-14T00:00:00Z", heartbeat: { read: async () => ({ healthy: false, stale: true }) } });
  assert.equal(stale.status, WATCHDOG_STATUS.MONITORING_STALE);
  assert.equal(stale.notify, false);
  assert.equal(stale.state.failureQualified, false);
  const outage = await runWatchdog({ statePath, now: "2026-10-14T00:01:00Z", heartbeat: { read: async () => ({ healthy: false, stale: true }) } });
  assert.equal(outage.notify, true);
  assert.equal(outage.state.failureQualified, true);
  const recovery = await runWatchdog({ statePath, now: "2026-10-14T00:20:00Z", heartbeat: { read: async () => ({ healthy: true }) } });
  assert.equal(recovery.recovered, true);
  assert.equal(recovery.notify, true);
  assert.equal(recovery.readOnly, true);
  await fs.rm(dir, { recursive: true, force: true });
});

test("persists a pending recovery until the notification cooldown expires", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "twfet-watchdog-recovery-"));
  const statePath = path.join(dir, "state.json");
  await runWatchdog({ statePath, now: "2026-10-14T00:00:00Z", heartbeat: { read: async () => ({ healthy: false }) } });
  await runWatchdog({ statePath, now: "2026-10-14T00:01:00Z", heartbeat: { read: async () => ({ healthy: false }) } });
  const pending = await runWatchdog({ statePath, now: "2026-10-14T00:02:00Z", cooldownMs: 15 * 60_000, heartbeat: { read: async () => ({ healthy: true }) } });
  assert.equal(pending.recovered, true);
  assert.equal(pending.notify, false);
  assert.equal(pending.state.recoveryPending, true);
  const delivered = await runWatchdog({ statePath, now: "2026-10-14T00:17:00Z", cooldownMs: 15 * 60_000, heartbeat: { read: async () => ({ healthy: true }) } });
  assert.equal(delivered.notify, true);
  assert.equal(delivered.state.recoveryPending, false);
  await fs.rm(dir, { recursive: true, force: true });
});

test("uses a fresh Cloudflare Access assertion and never a cookie", async () => {
  let seen;
  let tokenCalls = 0;
  const adapter = createCloudflareAccessHeartbeatAdapter({
    url: "https://ops.example.test/heartbeat",
    jwtProvider: async () => { tokenCalls += 1; return "short-lived-token"; },
    fetchImpl: async (_url, init) => {
      seen = init;
      return new Response(JSON.stringify({ healthy: true }), { status: 200 });
    },
  });
  await assert.doesNotReject(() => adapter.read());
  assert.equal(tokenCalls, 1);
  assert.equal(seen.headers["CF-Access-JWT-Assertion"], "short-lived-token");
  assert.equal(seen.headers.cookie, undefined);
});

test("classifies a missing Access assertion as authentication failure", async () => {
  const adapter = createCloudflareAccessHeartbeatAdapter({
    url: "https://ops.example.test/heartbeat",
    jwtProvider: async () => "",
    fetchImpl: async () => new Response(JSON.stringify({ healthy: true }), { status: 200 }),
  });
  await assert.rejects(() => adapter.read(), (error) => error.code === "AUTH_FAILED");
});
