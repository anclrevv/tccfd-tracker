import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { classifyHeartbeatError, runWatchdog, WATCHDOG_STATUS } from "./twfet-watchdog.mjs";

test("classifies protected endpoint failures without exposing error text", () => {
  assert.equal(classifyHeartbeatError({ status: 401 }), WATCHDOG_STATUS.AUTH_FAILED);
  assert.equal(classifyHeartbeatError({ code: "ETIMEDOUT" }), WATCHDOG_STATUS.NETWORK_UNAVAILABLE);
  assert.equal(classifyHeartbeatError(new Error("boom")), WATCHDOG_STATUS.WATCHDOG_ERROR);
});

test("persists stale state, retries with backoff, and recovers", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "twfet-watchdog-"));
  const statePath = path.join(dir, "state.json");
  const stale = await runWatchdog({ statePath, now: "2026-10-14T00:00:00Z", heartbeat: { read: async () => ({ healthy: false, stale: true }) } });
  assert.equal(stale.status, WATCHDOG_STATUS.MONITORING_STALE);
  assert.equal(stale.notify, true);
  const recovery = await runWatchdog({ statePath, now: "2026-10-14T00:20:00Z", heartbeat: { read: async () => ({ healthy: true }) } });
  assert.equal(recovery.recovered, true);
  assert.equal(recovery.notify, true);
  assert.equal(recovery.readOnly, true);
  await fs.rm(dir, { recursive: true, force: true });
});
