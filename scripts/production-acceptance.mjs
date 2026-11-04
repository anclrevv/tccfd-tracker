#!/usr/bin/env node

/**
 * Read-only post-deploy acceptance checks for a production D1 and Worker.
 *
 * This script intentionally has no write-capable path: every D1 statement is
 * a fixed SELECT/PRAGMA query and the optional Worker probes are GET requests.
 * It requires --remote to make the operator's intent explicit. It does not
 * apply migrations, invoke a scheduled run, send Telegram traffic, or create
 * observations.
 */
import { readFile } from "node:fs/promises";
import process from "node:process";
import { spawn } from "node:child_process";

const MONITORING_TABLES = [
  "monitoring_alert_state",
  "monitoring_alert_events",
  "monitoring_taoyuan_canary_state",
  "monitoring_taoyuan_canary_evidence",
  "monitoring_runs",
];

function usage() {
  console.log(`Usage: node scripts/production-acceptance.mjs --remote [options]

Options:
  --remote                         required; query the configured remote D1
  --config <path>                  Wrangler config (default: wrangler.production.jsonc)
  --base-url <https-url>           optional Worker GET probes for public/shadow scope
  --monitor-max-age-minutes <n>    maximum age for latest COMPLETED monitor run (default: 10)
  --source-max-age-minutes <n>     optional hard freshness bound for source evidence
  --help                           show this help
`);
}

function parseArgs(argv) {
  const args = {
    remote: false,
    config: "wrangler.production.jsonc",
    baseUrl: null,
    monitorMaxAgeMinutes: 10,
    sourceMaxAgeMinutes: null,
  };
  for (let index = 0; index < argv.length; index += 1) {
    const value = argv[index];
    if (value === "--remote") args.remote = true;
    else if (value === "--config" && argv[index + 1]) args.config = argv[++index];
    else if (value === "--base-url" && argv[index + 1]) args.baseUrl = argv[++index];
    else if (value === "--monitor-max-age-minutes" && argv[index + 1]) args.monitorMaxAgeMinutes = Number(argv[++index]);
    else if (value === "--source-max-age-minutes" && argv[index + 1]) args.sourceMaxAgeMinutes = Number(argv[++index]);
    else if (value === "--help") { usage(); process.exit(0); }
    else throw new Error(`Unknown or incomplete argument: ${value}`);
  }
  if (!args.remote) throw new Error("Refusing to run without explicit --remote");
  for (const [name, value] of [["monitor-max-age-minutes", args.monitorMaxAgeMinutes], ["source-max-age-minutes", args.sourceMaxAgeMinutes]]) {
    if (value !== null && (!Number.isFinite(value) || value <= 0)) throw new Error(`--${name} must be a positive number`);
  }
  if (args.baseUrl) {
    const url = new URL(args.baseUrl);
    if (url.protocol !== "https:" || url.pathname !== "/" || url.search || url.hash) {
      throw new Error("--base-url must be an https origin without path, query, or fragment");
    }
    args.baseUrl = url;
  }
  return args;
}

function parseJsonc(text) {
  return JSON.parse(text
    .replace(/\/\*[\s\S]*?\*\//gu, "")
    .replace(/(^|\s)\/\/.*$/gmu, "$1"));
}

function sqlString(value) {
  return `'${String(value).replaceAll("'", "''")}'`;
}

function number(value) {
  const result = Number(value);
  return Number.isFinite(result) ? result : null;
}

function isoAgeMinutes(value) {
  if (typeof value !== "string") return null;
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp) ? Math.max(0, (Date.now() - timestamp) / 60_000) : null;
}

function oneRow(value) {
  if (Array.isArray(value)) return value[0] ?? null;
  if (value && typeof value === "object" && Array.isArray(value.results)) return value.results[0] ?? null;
  return value && typeof value === "object" ? value : null;
}

function rows(value) {
  if (Array.isArray(value)) return value;
  if (value && typeof value === "object" && Array.isArray(value.results)) return value.results;
  return [];
}

function run(command, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: ["ignore", "pipe", "pipe"], env: process.env });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => { stdout += chunk; });
    child.stderr.on("data", (chunk) => { stderr += chunk; });
    child.on("error", reject);
    child.on("close", (code) => {
      if (code !== 0) reject(new Error(`${command} failed (${code}): ${stderr.trim().slice(-800)}`));
      else resolve(stdout.trim());
    });
  });
}

async function query(database, config, sql) {
  // SQL is selected from constants below. No caller-provided SQL is accepted.
  const stdout = await run("pnpm", [
    "exec", "wrangler", "d1", "execute", database,
    "--remote", "--config", config, "--json", "--yes", "--command", sql,
  ]);
  try {
    const parsed = JSON.parse(stdout);
    if (Array.isArray(parsed)) {
      const envelope = parsed.find((item) => item && typeof item === "object" && Array.isArray(item.results));
      return envelope?.results ?? [];
    }
    return rows(parsed);
  } catch (error) {
    throw new Error(`Could not parse Wrangler JSON output: ${error instanceof Error ? error.message : String(error)}`);
  }
}

function check(name, ok, detail, report) {
  report.checks.push({ name, status: ok ? "PASS" : "FAIL", detail });
  if (!ok) report.failed += 1;
}

function review(name, detail, report) {
  report.checks.push({ name, status: "REVIEW", detail });
  report.review += 1;
}

async function workerGet(baseUrl, path) {
  const response = await fetch(new URL(path, baseUrl), { method: "GET", redirect: "error" });
  let body = null;
  try { body = await response.json(); } catch { /* non-JSON body is retained as null */ }
  return { status: response.status, body };
}

const args = parseArgs(process.argv.slice(2));
const config = parseJsonc(await readFile(args.config, "utf8"));
const vars = config.vars ?? {};
const databaseBinding = config.d1_databases?.find((item) => item?.binding === "DB");
const database = databaseBinding?.database_name;
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;
if (!database || !uuidPattern.test(String(databaseBinding?.database_id ?? "")) || databaseBinding.database_id === "00000000-0000-0000-0000-000000000000") {
  throw new Error("Production config must point at a real DB D1 UUID");
}
if (vars.ENVIRONMENT !== "production") throw new Error("Acceptance requires ENVIRONMENT=production");
const ingestSourceIds = String(vars.INGEST_SOURCE_IDS ?? "").split(",").map((id) => id.trim()).filter(Boolean);
const publicSourceIds = String(vars.PUBLIC_SOURCE_IDS ?? "").split(",").map((id) => id.trim()).filter(Boolean);
const collectorSourceIds = String(vars.COLLECTOR_SOURCE_IDS ?? "").split(",").map((id) => id.trim()).filter(Boolean);
if (!ingestSourceIds.length || !publicSourceIds.length) throw new Error("Production config must contain non-empty ingest/public source lists");
if (publicSourceIds.some((id) => !ingestSourceIds.includes(id))) throw new Error("PUBLIC_SOURCE_IDS must be a subset of INGEST_SOURCE_IDS");
if (collectorSourceIds.some((id) => !ingestSourceIds.includes(id))) throw new Error("COLLECTOR_SOURCE_IDS must be a subset of INGEST_SOURCE_IDS");
if (vars.TELEGRAM_ENABLED !== "false") throw new Error("Acceptance requires TELEGRAM_ENABLED=false; refusing to validate an active delivery path");

const ingestSql = ingestSourceIds.map(sqlString).join(",");
const publicSql = publicSourceIds.map(sqlString).join(",");
const shadowSourceIds = ingestSourceIds.filter((id) => !publicSourceIds.includes(id));
const shadowSql = shadowSourceIds.length ? shadowSourceIds.map(sqlString).join(",") : "NULL";

const report = {
  mode: "read-only",
  database,
  config: args.config,
  remote: true,
  generated_at: new Date().toISOString(),
  configured: { ingest_source_ids: ingestSourceIds, public_source_ids: publicSourceIds, collector_source_ids: collectorSourceIds },
  checks: [],
  failed: 0,
  review: 0,
};

const schemaRows = await query(database, args.config, `SELECT name, type FROM sqlite_master WHERE type IN ('table','index') AND name IN (${MONITORING_TABLES.map(sqlString).join(",")}) ORDER BY type,name`);
const schemaNames = new Set(schemaRows.map((row) => String(row.name)));
check("monitoring-schema", MONITORING_TABLES.every((name) => schemaNames.has(name)),
  `present=${[...schemaNames].join(",") || "none"}; expected=${MONITORING_TABLES.join(",")}`, report);

const latestMonitoringRows = await query(database, args.config, `SELECT id,started_at,finished_at,status,source_count,active_alert_count,recovered_alert_count,error_type,error_message FROM monitoring_runs ORDER BY id DESC LIMIT 10`);
const latestMonitoring = latestMonitoringRows[0] ?? null;
const monitorAge = isoAgeMinutes(latestMonitoring?.finished_at ?? latestMonitoring?.started_at);
check("latest-monitoring-run", Boolean(latestMonitoring && latestMonitoring.status === "COMPLETED" &&
  monitorAge !== null && monitorAge <= args.monitorMaxAgeMinutes && Number(latestMonitoring.source_count) === ingestSourceIds.length),
  latestMonitoring ? `id=${latestMonitoring.id} status=${latestMonitoring.status} age_minutes=${monitorAge?.toFixed(1) ?? "invalid"} source_count=${latestMonitoring.source_count} error=${latestMonitoring.error_type ?? "none"}` : "no monitoring_runs row", report);
const stuckMonitoring = latestMonitoringRows.filter((row) => row.status === "RUNNING" && (isoAgeMinutes(row.started_at) ?? Infinity) > args.monitorMaxAgeMinutes);
check("no-stuck-monitoring-run", stuckMonitoring.length === 0, `stuck_ids=${stuckMonitoring.map((row) => row.id).join(",") || "none"}`, report);

const alertRows = await query(database, args.config, `SELECT state,severity,kind,source_id,dedupe_key,last_observed_at,occurrence_count,last_notification_eligible FROM monitoring_alert_state ORDER BY updated_at DESC LIMIT 200`);
const activeAlerts = alertRows.filter((row) => row.state === "ACTIVE");
const criticalAlerts = activeAlerts.filter((row) => row.severity === "CRITICAL");
report.alerts = { active: activeAlerts, critical_count: criticalAlerts.length };
review("active-alerts", criticalAlerts.length ? `${criticalAlerts.length} active CRITICAL alert(s); inspect alert rows before sign-off` : `${activeAlerts.length} active alert(s), no CRITICAL`, report);

const taoyuanConfigured = ingestSourceIds.includes("taoyuan-fire");
const taoStateRows = await query(database, args.config, `SELECT source_id,historical_status,first_confirmed_run_id,first_confirmed_page_count,first_confirmed_source_page_count,first_confirmed_listing_complete,current_status,current_run_id,current_page_count,current_source_page_count,current_total_rows,current_listing_complete,current_duplicate_count,current_reconciliation_error_count,current_case_not_listed_count,current_abnormal_case_not_listed,updated_at FROM monitoring_taoyuan_canary_state WHERE source_id='taoyuan-fire'`);
const taoEvidenceRows = await query(database, args.config, `SELECT source_id,observation_key,observed_at,report_status,historical_confirmation,current_status,crawler_run_id,page_count,source_page_count,total_rows,listing_complete,duplicate_count,reconciliation_error_count,case_not_listed_count,abnormal_case_not_listed FROM monitoring_taoyuan_canary_evidence WHERE source_id='taoyuan-fire' ORDER BY observed_at DESC LIMIT 20`);
if (taoyuanConfigured) {
  const state = taoStateRows[0] ?? null;
  const historicalProof = state?.historical_status !== "CONFIRMED" ||
    Number(state.first_confirmed_page_count) >= 2 && Number(state.first_confirmed_source_page_count) >= 2 &&
    Number(state.first_confirmed_listing_complete) === 1;
  check("taoyuan-canary-state", Boolean(state && historicalProof), state ? `historical=${state.historical_status} current=${state.current_status} run_id=${state.current_run_id ?? "none"}` : "TAO configured but no canary state row", report);
  report.taoyuan = { state, recent_evidence: taoEvidenceRows };
  review("taoyuan-current-health", state ? `current_status=${state.current_status}; historical_status=${state.historical_status}` : "missing", report);
} else {
  check("taoyuan-canary-not-configured", taoStateRows.length === 0 && taoEvidenceRows.length === 0, "TAO is not in INGEST_SOURCE_IDS", report);
}

const runRows = await query(database, args.config, `SELECT source_id,MAX(CASE WHEN outcome!='SKIPPED' THEN started_at END) AS latest_attempt_at,MAX(CASE WHEN outcome='COMPLETED' THEN COALESCE(finished_at,started_at) END) AS latest_success_at,MAX(CASE WHEN outcome='COMPLETED' THEN id END) AS latest_success_run_id,MAX(CASE WHEN outcome='FAILED' THEN COALESCE(finished_at,started_at) END) AS latest_failure_at,SUM(CASE WHEN outcome='FAILED' THEN 1 ELSE 0 END) AS failed_runs,SUM(CASE WHEN outcome='COMPLETED' THEN 1 ELSE 0 END) AS completed_runs FROM crawler_runs WHERE source_id IN (${ingestSql}) GROUP BY source_id ORDER BY source_id`);
const runBySource = new Map(runRows.map((row) => [String(row.source_id), row]));
const missingSourceEvidence = ingestSourceIds.filter((id) => !runBySource.has(id));
check("source-crawler-evidence", missingSourceEvidence.length === 0, `missing=${missingSourceEvidence.join(",") || "none"}`, report);
report.sources = ingestSourceIds.map((id) => {
  const row = runBySource.get(id) ?? null;
  const age = isoAgeMinutes(row?.latest_success_at);
  return { source_id: id, latest_attempt_at: row?.latest_attempt_at ?? null, latest_success_at: row?.latest_success_at ?? null, latest_success_age_minutes: age, completed_runs: number(row?.completed_runs) ?? 0, failed_runs: number(row?.failed_runs) ?? 0 };
});
if (args.sourceMaxAgeMinutes !== null) {
  const stale = report.sources.filter((row) => row.latest_success_age_minutes === null || row.latest_success_age_minutes > args.sourceMaxAgeMinutes);
  check("source-freshness-bound", stale.length === 0, `bound_minutes=${args.sourceMaxAgeMinutes} stale=${stale.map((row) => row.source_id).join(",") || "none"}`, report);
} else {
  review("source-freshness", "No universal freshness bound applied; compare each age with source-specific cadence/transport policy", report);
}

const collectorRows = collectorSourceIds.length ? await query(database, args.config, `SELECT s.source_id,s.collector_id,s.last_seen_at,s.last_kind,s.last_fetch_error,o.fetched_at AS latest_fetched_at,o.received_at AS latest_received_at,o.completed_at AS latest_completed_at,o.status AS latest_status,o.row_count AS latest_row_count FROM collector_status s LEFT JOIN collector_observations o ON o.source_id=s.source_id AND o.fetched_at=(SELECT MAX(o2.fetched_at) FROM collector_observations o2 WHERE o2.source_id=s.source_id) WHERE s.source_id IN (${collectorSourceIds.map(sqlString).join(",")}) ORDER BY s.source_id`) : [];
const collectorBySource = new Map(collectorRows.map((row) => [String(row.source_id), row]));
const missingCollectors = collectorSourceIds.filter((id) => !collectorBySource.has(id));
check("collector-health-evidence", missingCollectors.length === 0, `missing=${missingCollectors.join(",") || "none"}`, report);
const collectorFailures = collectorRows.filter((row) => row.last_kind === "FETCH_FAILURE" || row.latest_status === "FAILED");
check("collector-latest-not-failed", collectorFailures.length === 0, `failed=${collectorFailures.map((row) => `${row.source_id}:${row.last_kind ?? row.latest_status}`).join(",") || "none"}`, report);
report.collectors = collectorRows.map((row) => ({ ...row, last_seen_age_minutes: isoAgeMinutes(row.last_seen_at), latest_fetched_age_minutes: isoAgeMinutes(row.latest_fetched_at) }));
if (args.sourceMaxAgeMinutes !== null) {
  const staleCollectors = report.collectors.filter((row) => row.last_seen_age_minutes === null || row.last_seen_age_minutes > args.sourceMaxAgeMinutes);
  check("collector-freshness-bound", staleCollectors.length === 0, `bound_minutes=${args.sourceMaxAgeMinutes} stale=${staleCollectors.map((row) => row.source_id).join(",") || "none"}`, report);
} else if (collectorRows.length) {
  review("collector-freshness", "No universal freshness bound applied; compare heartbeat age with each collector cadence", report);
}

const outboxRows = await query(database, args.config, "SELECT status,COUNT(*) AS count FROM notification_outbox GROUP BY status ORDER BY status");
const outboxIntegrityRows = await query(database, args.config, "SELECT (SELECT COUNT(*) FROM notification_outbox o LEFT JOIN cases c ON c.id=o.case_id WHERE c.id IS NULL) AS orphan_outbox_cases,(SELECT COUNT(*) FROM notification_outbox_events oe LEFT JOIN notification_outbox o ON o.id=oe.outbox_id WHERE o.id IS NULL) AS orphan_outbox_links,(SELECT COUNT(*) FROM notification_outbox_events oe LEFT JOIN case_events e ON e.id=oe.case_event_id WHERE e.id IS NULL) AS orphan_event_links");
const outboxCount = Object.fromEntries(outboxRows.map((row) => [String(row.status), number(row.count) ?? 0]));
const integrity = oneRow(outboxIntegrityRows) ?? {};
check("telegram-outbox-empty", Object.values(outboxCount).every((value) => value === 0), `TELEGRAM_ENABLED=false counts=${JSON.stringify(outboxCount)}`, report);
check("outbox-referential-integrity", Number(integrity.orphan_outbox_cases) === 0 && Number(integrity.orphan_outbox_links) === 0 && Number(integrity.orphan_event_links) === 0, JSON.stringify(integrity), report);
report.outbox = { counts: outboxCount, integrity };

const scopeRows = await query(database, args.config, `SELECT source_id,COUNT(*) AS cases,COALESCE(SUM(listing_state='ACTIVE'),0) AS active_cases FROM cases WHERE source_id IN (${ingestSql}) GROUP BY source_id ORDER BY source_id`);
const shadowCase = shadowSourceIds.length ? (await query(database, args.config, `SELECT id,source_id,jurisdiction_code FROM cases WHERE source_id IN (${shadowSql}) ORDER BY updated_at DESC LIMIT 1`))[0] ?? null : null;
report.scope = { configured_shadow_source_ids: shadowSourceIds, d1_case_counts: scopeRows, sample_shadow_case: shadowCase };
if (args.baseUrl) {
  const apiCases = await workerGet(args.baseUrl, "/api/v1/cases?listing_state=ACTIVE&limit=100");
  const apiSystem = await workerGet(args.baseUrl, "/api/v1/system/status");
  const apiHealth = await workerGet(args.baseUrl, "/health");
  const publicRows = Array.isArray(apiCases.body?.data) ? apiCases.body.data : [];
  const systemSources = apiSystem.body?.data?.sources && typeof apiSystem.body.data.sources === "object" ? Object.keys(apiSystem.body.data.sources) : [];
  const healthSources = apiHealth.body?.sources && typeof apiHealth.body.sources === "object" ? Object.keys(apiHealth.body.sources) : [];
  const ingestionSources = apiHealth.body?.ingestion_sources && typeof apiHealth.body.ingestion_sources === "object" ? Object.keys(apiHealth.body.ingestion_sources) : [];
  check("public-cases-source-filter", apiCases.status === 200 && publicRows.every((row) => publicSourceIds.includes(row.source_id)), `status=${apiCases.status} rows=${publicRows.length} out_of_scope=${publicRows.filter((row) => !publicSourceIds.includes(row.source_id)).map((row) => row.source_id).join(",") || "none"}`, report);
  check("public-system-status-scope", apiSystem.status === 200 && systemSources.every((id) => publicSourceIds.includes(id)) && publicSourceIds.every((id) => systemSources.includes(id)), `status=${apiSystem.status} sources=${systemSources.join(",")}`, report);
  check("health-scope-semantics", apiHealth.status >= 200 && apiHealth.status < 600 && healthSources.every((id) => publicSourceIds.includes(id)) && ingestSourceIds.every((id) => ingestionSources.includes(id)), `status=${apiHealth.status} public_sources=${healthSources.join(",")} ingestion_sources=${ingestionSources.join(",")}`, report);
  if (shadowCase) {
    const shadowSourceResponse = await workerGet(args.baseUrl, `/api/v1/cases?listing_state=ACTIVE&source_id=${encodeURIComponent(shadowCase.source_id)}`);
    const shadowJurisdictionResponse = await workerGet(args.baseUrl, `/api/v1/cases?listing_state=ACTIVE&jurisdiction=${encodeURIComponent(shadowCase.jurisdiction_code)}`);
    const shadowCaseResponse = await workerGet(args.baseUrl, `/api/v1/cases/${encodeURIComponent(shadowCase.id)}`);
    const shadowEventsResponse = await workerGet(args.baseUrl, `/api/v1/cases/${encodeURIComponent(shadowCase.id)}/events`);
    const blocked = [shadowSourceResponse, shadowJurisdictionResponse, shadowCaseResponse, shadowEventsResponse];
    check("shadow-source-blocked", blocked.every((response) => response.status === 404), `statuses=${blocked.map((response) => response.status).join(",")}`, report);
  } else if (shadowSourceIds.length) {
    review("shadow-source-blocked", "No shadow case row exists for a case-ID probe; source/jurisdiction route probes still ran only when a sample was available", report);
  }
  report.http = { cases: apiCases.status, system_status: apiSystem.status, health: apiHealth.status };
} else {
  review("public-shadow-http-probes", "Pass --base-url to run GET-only public API scope and shadow denial probes", report);
}

console.log(JSON.stringify(report, null, 2));
if (report.failed) process.exitCode = 1;
