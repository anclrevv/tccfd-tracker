import { createHash, createHmac, randomBytes, randomUUID } from "node:crypto";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const configPath = resolve("wrangler.collector-staging.jsonc");
const config = JSON.parse(readFileSync(configPath, "utf8"));
const db = config.d1_databases?.[0];
if (config.name !== "tcfd-tracker-collector-staging" ||
    db?.database_name !== "tcfd-tracker-collector-staging" ||
    config.vars?.ENVIRONMENT !== "collector-staging" ||
    config.vars?.PUBLIC_SOURCE_IDS !== "none" ||
    config.vars?.INGEST_SOURCE_IDS !== "tainan-fire" ||
    config.vars?.COLLECTOR_SOURCE_IDS !== "tainan-fire" ||
    config.vars?.TELEGRAM_ENABLED !== "false" ||
    config.triggers?.crons?.length || config.routes || config.route) {
  throw new Error("Refusing smoke test: not the isolated TNN-only collector staging target");
}

const url = new URL(process.env.STAGING_BASE_URL ?? "");
if (url.protocol !== "https:" || url.hostname !== "tcfd-tracker-collector-staging.andrewchen815.workers.dev" ||
    url.pathname !== "/" || url.search || url.hash) {
  throw new Error("STAGING_BASE_URL must be the verified staging workers.dev root");
}

const wrangler = resolve("node_modules/.bin/wrangler");
function command(args, input) {
  const result = spawnSync(wrangler, [...args, "--config", configPath], {
    input, encoding: "utf8", timeout: 45_000,
  });
  if (result.error || result.status !== 0) {
    throw new Error(`Staging Wrangler ${args[0]} failed (exit ${result.status ?? "unknown"})`);
  }
  return result.stdout.trim();
}

// Never overwrite a human-managed staging credential. This run owns the one it creates.
const existing = JSON.parse(command(["secret", "list"]));
if (existing.some((secret) => secret.name === "COLLECTOR_CREDENTIALS")) {
  throw new Error("Staging COLLECTOR_CREDENTIALS already exists; refusing to replace it");
}

const collectorId = "staging-smoke";
const secret = randomBytes(32);
const secretBinding = JSON.stringify({ [collectorId]: {
  secret: secret.toString("hex"), allowed_sources: ["tainan-fire"],
} });
const observationPath = "/internal/collector/v1/observations";
const statusPath = "/internal/collector/v1/status";
const html = readFileSync(resolve("test/fixtures/sources/dts-numbered-normal.html"), "utf8");
const fetchedAt = new Date().toISOString();
function observation(body, when) { return {
  protocol_version: 1, collector_id: collectorId, source_id: "tainan-fire",
  fetched_at: when, http_status: 200, content_type: "text/html; charset=utf-8",
  body_encoding: "utf-8", body,
  body_sha256: createHash("sha256").update(body).digest("hex"),
  final_url: "https://119dts.tncfd.gov.tw/DTS/caselist/html", fetch_duration_ms: 1,
}; }
const payload = observation(html, fetchedAt);
const emptyHtml = html.replace(/<tr><td>1<\/td>[\s\S]*?<\/tr>/u, "");
let ownsSecret = false;
try {
  command(["secret", "put", "COLLECTOR_CREDENTIALS"], secretBinding);
  ownsSecret = true;
  const root = await fetch(url, { redirect: "error" });
  const api = await fetch(new URL("/api/v1/cases", url), { redirect: "error" });
  const unsigned = await fetch(new URL(observationPath, url), { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}", redirect: "error" });
  if (root.status !== 404 || api.status !== 404 || unsigned.status !== 401) {
    throw new Error(`Staging route isolation failed: root=${root.status} api=${api.status} unsigned=${unsigned.status}`);
  }
  async function signed(payloadValue, path = observationPath) {
    const body = JSON.stringify(payloadValue);
    const timestamp = new Date().toISOString();
    const nonce = randomUUID();
    const hash = createHash("sha256").update(body).digest("hex");
    const signature = createHmac("sha256", secret).update(["POST", path, timestamp, nonce, hash].join("\n")).digest("hex");
    const response = await fetch(new URL(path, url), { method: "POST", body, redirect: "error", headers: {
      "Content-Type": "application/json", "X-Collector-ID": collectorId,
      "X-Collector-Timestamp": timestamp, "X-Collector-Nonce": nonce,
      "X-Collector-Content-SHA256": hash, "X-Collector-Signature": signature,
    } });
    return { status: response.status, result: await response.json() };
  }
  // Cloudflare propagates a newly written staging secret asynchronously.
  // A bounded 401-only retry waits for that version; no source fetch is repeated.
  let first;
  for (let attempt = 0; attempt < 10; attempt += 1) {
    first = await signed(payload);
    if (first.status !== 401) break;
    await new Promise((done) => setTimeout(done, 2_000));
  }
  const repeat = await signed(payload);
  if (first.status !== 200 || first.result.accepted !== true || first.result.already_processed !== false ||
      repeat.status !== 200 || repeat.result.accepted !== true || repeat.result.already_processed !== true) {
    throw new Error(`Staging idempotency contract failed: first=${first.status}/${first.result.error ?? first.result.already_processed} repeat=${repeat.status}/${repeat.result.error ?? repeat.result.already_processed}`);
  }
  const older = await signed(observation(html.replace("已到達", "已出動"), new Date(Date.parse(fetchedAt) - 1000).toISOString()));
  if (older.status !== 409 || older.result.error !== "OUT_OF_ORDER_OBSERVATION") {
    throw new Error(`Older snapshot was not fenced: ${older.status}/${older.result.error ?? older.result.already_processed}`);
  }
  const malformed = await signed(observation("<html>login page</html>", new Date(Date.parse(fetchedAt) + 1000).toISOString()));
  if (malformed.status !== 422 || malformed.result.error !== "PARSER_OR_RECONCILIATION_FAILED") throw new Error("Malformed HTML bypassed Parser Guard");
  const fetchFailure = await signed({ protocol_version: 1, collector_id: collectorId, source_id: "tainan-fire",
    kind: "FETCH_FAILURE", observed_at: new Date().toISOString(), error_kind: "TIMEOUT" }, statusPath);
  if (fetchFailure.status !== 200 || fetchFailure.result.reconciled !== false) throw new Error("Fetch failure reached reconciliation");
  const empty = [];
  for (let i = 2; i < 5; i += 1) {
    empty.push(await signed(observation(emptyHtml, new Date(Date.parse(fetchedAt) + i * 1000).toISOString())));
  }
  if (empty.some((item) => item.status !== 200 || item.result.row_count !== 0)) throw new Error("Valid empty staging snapshots failed");
  console.log(JSON.stringify({ staging: "passed", route_isolation: true,
    first: { new_cases: first.result.new_cases, row_count: first.result.row_count },
    replay: "already_processed", older: "rejected", malformed: "parser_guarded",
    fetch_failure: "not_reconciled", valid_empty: 3, fixture: "anonymized TNN DTS" }));
} finally {
  secret.fill(0);
  if (ownsSecret) command(["secret", "delete", "COLLECTOR_CREDENTIALS"]);
}
