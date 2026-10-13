/*
 * Read-only Raspberry Pi health diagnostic.
 *
 * The evaluator is intentionally independent of ssh/systemd.  A caller may
 * collect the snapshot over SSH, or pass deterministic fixtures to
 * evaluateSnapshot().  No function in this module enables, starts, stops,
 * restarts, reloads, or otherwise mutates a unit.
 */
import { execFile as nodeExecFile } from "node:child_process";
import { promisify } from "node:util";

const execFile = promisify(nodeExecFile);

export const TIMER_UNITS = Object.freeze([
  "tccfd-collector.timer",
  "tccfd-tpe-diagnostic.timer",
  "tccfd-pif-diagnostic.timer",
  "tccfd-identity-capture.timer",
]);

export const THRESHOLDS = Object.freeze({
  diskFreePercent: 10,
  memoryAvailablePercent: 10,
  maxTimerAgeSeconds: { default: 180, "tccfd-identity-capture.timer": 1_320 },
  maxRetentionAgeDays: 21,
  ntpSkewSeconds: 300,
});

const asBool = (value) => [true, "true", "yes", "active", "enabled", "synchronized", "online", "routable"].includes(value);
const asNumber = (value) => Number.isFinite(Number(value)) ? Number(value) : null;

/** Parse systemctl show output (one KEY=VALUE per line). */
export function parseSystemdShow(text) {
  return String(text ?? "").split(/\r?\n/u).reduce((out, line) => {
    const index = line.indexOf("=");
    if (index > 0) out[line.slice(0, index)] = line.slice(index + 1);
    return out;
  }, {});
}

/** Parse a `systemctl list-timers --all --no-legend` fixture. */
export function parseTimerList(text) {
  return String(text ?? "").split(/\r?\n/u).filter(Boolean).map((line) => {
    const fields = line.trim().split(/\s{2,}/u);
    const name = fields.find((field) => field.endsWith(".timer")) ?? line.trim().split(/\s+/u).at(-1);
    return { name, next: fields[0] ?? null, last: fields[1] ?? null, unit: name };
  }).filter((timer) => timer.name);
}

/** Convert the marked output emitted by collectSnapshot into an evaluator snapshot. */
export function parseCollectedOutput(text) {
  const sections = {};
  let current = "";
  for (const line of String(text ?? "").split(/\r?\n/u)) {
    const marker = /^__([A-Z_]+)__$/u.exec(line.trim());
    if (marker) { current = marker[1]; sections[current] = []; }
    else if (current) sections[current].push(line);
  }
  const timers = (sections.TIMERS ?? []).join("\n").split(/\r?\n/u).filter(Boolean).map((line) => {
    const fields = line.split("|");
    return { name: fields[0], active: fields[1] === "active", enabled: fields[2] === "enabled",
      lastTrigger: fields[3] && fields[3] !== "n/a" ? fields[3] : null, lastResult: fields[4] };
  }).filter((timer) => timer.name);
  const disk = /^\S+\s+\d+\s+\d+\s+\d+\s+(\d+)%/u.exec((sections.DISK ?? []).find(Boolean) ?? "");
  const memory = /Mem:\s+(\d+)\s+\d+\s+\d+\s+\d+\s+\d+\s+(\d+)/u.exec((sections.MEMORY ?? []).find(Boolean) ?? "");
  const totalMemory = memory ? Number(memory[1]) : null;
  const availableMemory = memory ? Number(memory[2]) : null;
  return { ssh: { reachable: true }, timers,
    // `systemctl --failed --no-legend` begins each row with the unit name;
    // the final token is part of the human-readable description.
    failedUnits: (sections.FAILED ?? []).map((line) => line.trim().split(/\s+/u)[0]).filter(Boolean),
    linger: { enabled: /^Linger=yes$/u.test((sections.LINGER ?? []).find(Boolean) ?? "") },
    disk: { freePercent: disk ? 100 - Number(disk[1]) : null },
    memory: { availablePercent: totalMemory && availableMemory !== null ? availableMemory / totalMemory * 100 : null },
    network: { ready: (sections.NETWORK ?? []).some((line) => /online|routable/iu.test(line)) },
    ntp: { synchronized: (sections.NTP ?? []).some((line) => /yes|true|synchronized/iu.test(line)) },
    retention: { ok: !(sections.RETENTION ?? []).some((line) => line.trim()), oldestAgeDays: null } };
}

function check(name, ok, details, severity = "critical") {
  return { name, ok: Boolean(ok), severity, details };
}

function timerCheck(timer, nowMs) {
  const age = timer.lastTrigger ? Math.max(0, (nowMs - Date.parse(timer.lastTrigger)) / 1000) : null;
  const limit = THRESHOLDS.maxTimerAgeSeconds[timer.name] ?? THRESHOLDS.maxTimerAgeSeconds.default;
  const ok = timer.active === true && timer.enabled === true && timer.lastResult === "success" && age !== null && age <= limit;
  return check(`timer:${timer.name}`, ok, { active: timer.active, enabled: timer.enabled,
    lastResult: timer.lastResult ?? null, lastTrigger: timer.lastTrigger ?? null,
    ageSeconds: age, maxAgeSeconds: limit });
}

/** Evaluate a collected snapshot. This function never performs I/O. */
export function evaluateSnapshot(snapshot, { now = new Date() } = {}) {
  if (!snapshot?.ssh?.reachable) {
    return { status: "SSH_UNREACHABLE", healthy: false, checks: [check("ssh", false,
      { reachable: false, error: snapshot?.ssh?.error ?? "SSH_UNREACHABLE" })] };
  }
  const nowMs = new Date(now).getTime();
  const timers = new Map((snapshot.timers ?? []).map((timer) => [timer.name, timer]));
  const checks = TIMER_UNITS.map((unit) => timers.has(unit)
    ? timerCheck(timers.get(unit), nowMs)
    : check(`timer:${unit}`, false, { missing: true }));
  checks.push(check("systemd:failed-units", (snapshot.failedUnits ?? []).length === 0,
    { units: snapshot.failedUnits ?? [] }));
  checks.push(check("systemd:linger", snapshot.linger?.enabled === true,
    { enabled: snapshot.linger?.enabled ?? null }));
  checks.push(check("disk", asNumber(snapshot.disk?.freePercent) >= THRESHOLDS.diskFreePercent,
    { freePercent: asNumber(snapshot.disk?.freePercent), minimumFreePercent: THRESHOLDS.diskFreePercent }));
  checks.push(check("memory", asNumber(snapshot.memory?.availablePercent) >= THRESHOLDS.memoryAvailablePercent,
    { availablePercent: asNumber(snapshot.memory?.availablePercent), minimumAvailablePercent: THRESHOLDS.memoryAvailablePercent }));
  checks.push(check("network", snapshot.network?.ready === true,
    { ready: snapshot.network?.ready ?? null }));
  checks.push(check("ntp", snapshot.ntp?.synchronized === true,
    { synchronized: snapshot.ntp?.synchronized ?? null, offsetSeconds: snapshot.ntp?.offsetSeconds ?? null,
      maxSkewSeconds: THRESHOLDS.ntpSkewSeconds }));
  const retentionAge = asNumber(snapshot.retention?.oldestAgeDays);
  checks.push(check("retention", snapshot.retention?.ok === true &&
    (retentionAge === null || retentionAge <= THRESHOLDS.maxRetentionAgeDays),
    { ok: snapshot.retention?.ok ?? null, oldestAgeDays: retentionAge,
      maxAgeDays: THRESHOLDS.maxRetentionAgeDays }));
  const healthy = checks.every((item) => item.ok);
  return { status: healthy ? "HEALTHY" : "COLLECTOR_UNHEALTHY", healthy, checks };
}

/* Execute only read-only commands. `ssh` is injectable for tests. */
export async function collectSnapshot({ target, ssh = execFile, timeoutMs = 15_000 } = {}) {
  if (!target) throw new TypeError("target is required");
  const command = "printf '__TIMERS__\\n'; for u in tccfd-collector.timer tccfd-tpe-diagnostic.timer tccfd-pif-diagnostic.timer tccfd-identity-capture.timer; do s=${u%.timer}.service; printf '%s|' $u; systemctl --user show $u --property=ActiveState --value | tr -d '\\n'; printf '|'; systemctl --user is-enabled $u 2>/dev/null | tr -d '\\n'; printf '|'; systemctl --user show $u --property=LastTriggerUSec --value | tr -d '\\n'; printf '|'; systemctl --user show $s --property=Result --value; done; printf '__FAILED__\\n'; systemctl --user --failed --no-legend --no-pager; printf '__LINGER__\\n'; loginctl show-user $(id -u) --property=Linger; printf '__DISK__\\n'; df -P /; printf '__MEMORY__\\n'; free -m; printf '__NETWORK__\\n'; networkctl is-online; printf '__NTP__\\n'; timedatectl show --property=NTPSynchronized --value; printf '__RETENTION__\\n'; find ~/.local/state/tccfd-tpe-diagnostic ~/.local/state/tccfd-pif-diagnostic ~/.local/state/tccfd-identity-capture -type f -mtime +21 -print -quit 2>/dev/null";
  try {
    const result = await ssh("ssh", ["-o", "BatchMode=yes", "-o", "ConnectTimeout=10", target, command], { timeout: timeoutMs });
    return parseCollectedOutput(result.stdout);
  } catch (error) {
    return { ssh: { reachable: false, error: error?.code === "ETIMEDOUT" ? "SSH_TIMEOUT" : "SSH_UNREACHABLE" } };
  }
}

export function formatDiagnostic(result) {
  return JSON.stringify(result, null, 2);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const target = process.argv[2];
  if (!target) { console.error("Usage: node ops/pi-health-diagnostic.mjs user@pi"); process.exitCode = 2; }
  else { const snapshot = await collectSnapshot({ target }); console.log(formatDiagnostic(evaluateSnapshot(snapshot))); }
}
