import assert from "node:assert/strict";
import test from "node:test";
import { evaluateSnapshot, parseCollectedOutput, parseSystemdShow, parseTimerList, TIMER_UNITS } from "./pi-health-diagnostic.mjs";

const now = "2026-10-13T00:10:00.000Z";
const good = {
  ssh: { reachable: true },
  timers: TIMER_UNITS.map((name) => ({ name, active: true, enabled: true, lastResult: "success",
    lastTrigger: name.includes("identity") ? "2026-10-13T00:00:00.000Z" : "2026-10-13T00:09:00.000Z" })),
  failedUnits: [], linger: { enabled: true }, disk: { freePercent: 50 }, memory: { availablePercent: 40 },
  network: { ready: true }, ntp: { synchronized: true, offsetSeconds: 1 }, retention: { ok: true, oldestAgeDays: 21 },
};

test("parses systemd, timer, memory, and retention fixtures", () => {
  assert.deepEqual(parseSystemdShow("Result=success\nActiveState=active\n"), { Result: "success", ActiveState: "active" });
  assert.equal(parseTimerList("Mon 2026-10-13 00:09:00 UTC  1min ago  tccfd-collector.timer")[0].name, "tccfd-collector.timer");
  const parsed = parseCollectedOutput(`__TIMERS__
tccfd-collector.timer|active|enabled|2026-10-13T00:09:00.000Z|success
__FAILED__
broken-observer.service loaded failed failed Synthetic failure
__LINGER__
Linger=yes
__DISK__
/dev/root 100 80 20 80% /
__MEMORY__
Mem: 8000 1000 500 100 2000 7000
__NETWORK__
online
__NTP__
yes
__RETENTION__
`);
  assert.equal(parsed.memory.availablePercent, 87.5);
  assert.equal(parsed.retention.ok, true);
  assert.deepEqual(parsed.failedUnits, ["broken-observer.service"]);
});

test("reports a healthy complete snapshot", () => {
  const result = evaluateSnapshot(good, { now });
  assert.equal(result.status, "HEALTHY");
  assert.equal(result.checks.length, 11);
});

test("distinguishes unreachable SSH from an unhealthy reachable collector", () => {
  assert.equal(evaluateSnapshot({ ssh: { reachable: false, error: "SSH_TIMEOUT" } }).status, "SSH_UNREACHABLE");
  const unhealthy = evaluateSnapshot({ ...good, timers: good.timers.slice(1) }, { now });
  assert.equal(unhealthy.status, "COLLECTOR_UNHEALTHY");
  assert.equal(unhealthy.checks.find((item) => item.name === "timer:tccfd-collector.timer").details.missing, true);
});

test("fails closed for stale execution, failed units, resources, NTP, and retention", () => {
  const result = evaluateSnapshot({ ...good, timers: good.timers.map((timer) => ({ ...timer,
    lastTrigger: "2026-10-12T23:00:00.000Z" })), failedUnits: ["foo.service"], disk: { freePercent: 5 },
    memory: { availablePercent: 5 }, network: { ready: false }, ntp: { synchronized: false },
    retention: { ok: false, oldestAgeDays: 90 } }, { now });
  assert.equal(result.status, "COLLECTOR_UNHEALTHY");
  const failed = result.checks.filter((item) => !item.ok).map((item) => item.name);
  for (const name of ["timer:tccfd-collector.timer", "systemd:failed-units", "disk", "memory", "network", "ntp", "retention"]) {
    assert.ok(failed.includes(name));
  }
});
