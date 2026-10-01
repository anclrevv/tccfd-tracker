import { lookup } from "node:dns/promises";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { connect } from "node:tls";
import { COLLECTOR_SOURCE_IDS, collectorSource, readCollectorConfig } from "./config.ts";
import { clockSkewState } from "./doctor-checks.ts";

const execFileAsync = promisify(execFile);
async function linuxClockStatus(): Promise<string> {
  if (process.platform !== "linux") return "not_linux";
  try {
    const { stdout } = await execFileAsync("timedatectl", ["show", "-p", "NTPSynchronized", "--value"], { timeout: 3000 });
    return stdout.trim() === "yes" ? "ntp_synchronized" : "ntp_not_synchronized";
  } catch { return "timedatectl_unavailable"; }
}

async function tlsReachable(hostname: string): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = connect({ host: hostname, port: 443, servername: hostname, timeout: 5000 });
    let settled = false;
    const done = (value: boolean) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(value);
    };
    socket.once("secureConnect", () => done(socket.authorized));
    socket.once("timeout", () => done(false));
    socket.once("error", () => done(false));
  });
}

const args = process.argv.slice(2);
const sourceIndex = args.indexOf("--source");
const selected = sourceIndex >= 0 ? [args[sourceIndex + 1] ?? ""] : args.includes("--all") ? COLLECTOR_SOURCE_IDS : undefined;
const config = readCollectorConfig(process.env, true, selected);
const nodeMajor = Number.parseInt(process.versions.node.split(".")[0] ?? "0", 10);
const report: Record<string, unknown> = {
  event: "collector_doctor", node_version: process.version, node_supported: nodeMajor >= 24,
  system_clock: await linuxClockStatus(), collector_id: config.collectorId || null,
  configured_source_count: config.sourceIds.length, secret_present: Boolean(config.secret),
};
const sources: Array<{ source_id: string; dns: boolean; https_tls: boolean }> = [];
for (const id of config.sourceIds) {
  const hostname = new URL(collectorSource(id).sourceUrl).hostname;
  let dns = false;
  try { await lookup(hostname); dns = true; } catch { /* diagnostic only */ }
  sources.push({ source_id: id, dns, https_tls: dns && await tlsReachable(hostname) });
}
report.sources = sources;
if (config.ingestBaseUrl) {
  const endpoint = new URL("/internal/collector/v1/observations", config.ingestBaseUrl);
  if (endpoint.protocol !== "https:") throw new Error("Ingest endpoint must be HTTPS");
  try {
    const response = await fetch(endpoint, { method: "HEAD", redirect: "error", signal: AbortSignal.timeout(5000) });
    report.ingest_endpoint = { hostname: endpoint.hostname, reachable: true, http_status: response.status,
      clock_skew: clockSkewState(response.headers.get("date")) };
    await response.body?.cancel();
  } catch { report.ingest_endpoint = { hostname: endpoint.hostname, reachable: false, clock_skew: "UNKNOWN" }; }
} else {
  report.ingest_endpoint = { configured: false, reachable: false, clock_skew: "UNKNOWN" };
}
console.log(JSON.stringify(report));
if (nodeMajor < 24 || sources.some((source) => !source.dns || !source.https_tls) ||
    (report.ingest_endpoint as { clock_skew: string }).clock_skew === "OUT_OF_TOLERANCE") process.exitCode = 1;
