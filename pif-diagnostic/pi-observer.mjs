// Isolated Pingtung identity observer: no Collector, D1, case, or event imports.
import { createHash, randomUUID } from "node:crypto";
import { appendFile, chmod, mkdir, readFile, readdir, rename, stat, unlink, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { candidate, collisionGroups, diagnoseSnapshot, parsePingtungDiagnosticHtml } from "./core.mjs";

const API = "https://pteoc.pthg.gov.tw/News119";
const MAX_BYTES = 524_288;
const RETENTION_DAYS = 21;
const DATA_DIR = process.env.PIF_DIAGNOSTIC_DATA_DIR ??
  resolve(process.env.HOME ?? ".", ".local/state/tccfd-pif-diagnostic");
const hash = (value) => createHash("sha256").update(value).digest("hex");
const dayOf = (value) => value.slice(0, 10);
const logName = (day) => `observations-${day}.jsonl`;

export async function fetchOfficial(fetchImpl = fetch) {
  const response = await fetchImpl(API, { method: "GET", redirect: "manual",
    signal: AbortSignal.timeout(20_000), headers: { Accept: "text/html" } });
  if (response.status >= 300 && response.status < 400) throw new Error("REDIRECT_CHANGE");
  if (!response.ok) throw new Error(`HTTP_FAILURE_${response.status}`);
  const contentType = response.headers.get("content-type") ?? "";
  if (!/^text\/html(?:\s*;|\s*$)/iu.test(contentType)) throw new Error("CONTENT_TYPE_DRIFT");
  if (Number(response.headers.get("content-length")) > MAX_BYTES) throw new Error("BODY_LIMIT");
  if (!response.body) throw new Error("EMPTY_BODY");
  const chunks = [];
  let bytes = 0;
  for await (const chunk of response.body) {
    bytes += chunk.byteLength;
    if (bytes > MAX_BYTES) throw new Error("BODY_LIMIT");
    chunks.push(chunk);
  }
  const data = Buffer.concat(chunks);
  const html = new TextDecoder("utf-8", { fatal: true }).decode(data);
  return { snapshot: parsePingtungDiagnosticHtml(html), status: response.status,
    contentType, bytes, responseHash: hash(data) };
}

async function ensureStore(dataDir) {
  await mkdir(dataDir, { recursive: true, mode: 0o700 });
  if ((await stat(dataDir)).mode & 0o077) throw new Error("INSECURE_DATA_DIRECTORY");
}

async function loadState(dataDir) {
  try { return JSON.parse(await readFile(resolve(dataDir, "state.json"), "utf8")); }
  catch (error) { if (error?.code === "ENOENT") return { previous: null, absent: {}, pinned: {} }; throw error; }
}

async function atomicJson(path, value) {
  const temporary = `${path}.${process.pid}.${randomUUID()}.tmp`;
  await writeFile(temporary, JSON.stringify(value), { mode: 0o600, flag: "wx" });
  await rename(temporary, path);
  await chmod(path, 0o600);
}

function safePinned(signal, snapshot) {
  if (signal.kind === "DIAG_COLLISION" && signal.details.level === 4) {
    return { ...signal.details, rows: snapshot.rows
      .filter((row) => candidate(row, 4) === signal.candidate)
      .map(({ acceptedMinute, caseClass, caseType, location, dispatchUnits, status }) =>
        ({ acceptedMinute, caseClass, caseType, location, dispatchUnits, status })) };
  }
  return signal.details;
}

function updateState(state, record, snapshot, retentionDays) {
  const at = record.fetched_at;
  const pinned = state.pinned ?? {};
  const decisive = new Set(["LOCATION_MUTATION_CANDIDATE", "PIF_SCHEMA_CHANGED",
    "PIF_OFFICIAL_ID_CANDIDATE", "PIF_SECOND_PRECISION_CANDIDATE", "PIF_COMPLETENESS_CHANGED",
    "DIAG_DISPATCH_CHANGED"]);
  for (const signal of record.signals) {
    if ((signal.kind === "DIAG_COLLISION" && signal.details.level === 4) || decisive.has(signal.kind)) {
      const key = `${signal.kind}:${signal.candidate ?? signal.details.name ?? record.schema_fingerprint}`;
      const old = pinned[key];
      pinned[key] = { kind: signal.kind, first_seen_at: old?.first_seen_at ?? at,
        last_seen_at: at, occurrences: (old?.occurrences ?? 0) + 1,
        sanitized: safePinned(signal, snapshot) };
    }
  }
  state.pinned = Object.fromEntries(Object.entries(pinned)
    .sort((a, b) => b[1].last_seen_at.localeCompare(a[1].last_seen_at)).slice(0, 200));
  const absent = state.absent ?? {};
  if (record.outcome === "VALID_RESPONSE" && collisionGroups(snapshot.rows, 4).size === 0) {
    for (const signal of record.signals) {
      if (signal.kind === "DIAG_DISAPPEARED" && signal.candidate && !absent[signal.candidate]) {
        absent[signal.candidate] = at;
      }
    }
    for (const row of snapshot.rows) delete absent[candidate(row, 4)];
    state.previous = snapshot;
    state.previous_at = at;
  }
  const cutoff = new Date(Date.parse(at) - retentionDays * 86_400_000).toISOString();
  state.absent = Object.fromEntries(Object.entries(absent).filter(([, when]) => when >= cutoff));
  state.last_slot = record.slot;
}

async function retainDays(dataDir, at, retentionDays) {
  const cutoffDay = dayOf(new Date(Date.parse(at) - retentionDays * 86_400_000).toISOString());
  for (const name of await readdir(dataDir)) {
    const match = /^observations-(\d{4}-\d{2}-\d{2})\.jsonl$/u.exec(name);
    if (match && match[1] < cutoffDay) await unlink(resolve(dataDir, name));
  }
}

function classifyError(error) {
  const message = error instanceof Error ? error.message : "UNKNOWN";
  if (error?.name === "TimeoutError") return "TIMEOUT";
  if (/^(?:HTTP_FAILURE_\d{3}|REDIRECT_CHANGE|CONTENT_TYPE_DRIFT|BODY_LIMIT|ROW_LIMIT|EMPTY_BODY|SCHEMA_DRIFT(?:_ROW_\d+)?)$/u.test(message)) return message;
  return error instanceof TypeError ? "FETCH_FAILURE" : "UNKNOWN";
}

export async function observe({ dataDir = DATA_DIR, fetchImpl = fetch, now = () => new Date(),
  retentionDays = RETENTION_DAYS } = {}) {
  await ensureStore(dataDir);
  const at = now().toISOString();
  const slot = at.slice(0, 16);
  const state = await loadState(dataDir);
  if (state.last_slot === slot) return { skipped: "DUPLICATE_MINUTE" };
  if (state.previous_at && Date.parse(state.previous_at) < Date.parse(at) - retentionDays * 86_400_000) {
    state.previous = null;
    state.previous_at = null;
  }
  let snapshot;
  let record;
  try {
    const fetched = await fetchOfficial(fetchImpl);
    snapshot = fetched.snapshot;
    const schemaFingerprint = hash(JSON.stringify(snapshot.schema));
    const signals = diagnoseSnapshot(state.previous, snapshot, new Map(Object.entries(state.absent ?? {})));
    record = { slot, fetched_at: at, outcome: snapshot.paginationClue ? "CONTRACT_CHANGED" :
      snapshot.emptyUnverified ? "EMPTY_UNVERIFIED" : "VALID_RESPONSE",
    http_status: fetched.status, content_type: fetched.contentType, response_sha256: fetched.responseHash,
    body_bytes: fetched.bytes, row_count: snapshot.rows.length, schema_fingerprint: schemaFingerprint,
    schema: snapshot.schema, rows: snapshot.rows, signals };
  } catch (error) {
    const code = classifyError(error);
    record = { slot, fetched_at: at, outcome: "FAILED", error_code: code,
      http_status: Number(/^HTTP_FAILURE_(\d{3})$/u.exec(code)?.[1] ?? 0) || null,
      schema_anomaly: error?.safeDetails ?? null, signals: [] };
  }
  await appendFile(resolve(dataDir, logName(dayOf(at))), `${JSON.stringify(record)}\n`, { mode: 0o600 });
  if (snapshot) updateState(state, record, snapshot, retentionDays);
  else state.last_slot = slot;
  await atomicJson(resolve(dataDir, "state.json"), state);
  await retainDays(dataDir, at, retentionDays);
  return { outcome: record.outcome, error_code: record.error_code ?? null,
    rows: record.row_count ?? null, signals: record.signals.length };
}

export async function report(dataDir = DATA_DIR) {
  await ensureStore(dataDir);
  const files = (await readdir(dataDir)).filter((name) => /^observations-\d{4}-\d{2}-\d{2}\.jsonl$/u.test(name)).sort();
  const result = { period: { first: null, last: null }, observations: 0, successful: 0,
    failures: {}, row_instances: 0, distinct_c4: 0,
    collision_groups: { C1: 0, C2: 0, C3: 0, C4: 0, C5: 0 },
    status_transitions: 0, dispatch_mutations: 0, location_mutations: 0, row_reorders: 0,
    disappearances: 0, reappearances: 0, schema_changes: 0, completeness_changes: 0,
    empty_unverified: 0, second_precision_candidates: 0, hidden_id_candidates: [], daily: {} };
  const c4 = new Set();
  const hiddenIds = new Set();
  for (const file of files) {
    for (const line of (await readFile(resolve(dataDir, file), "utf8")).split("\n")) {
      if (!line) continue;
      const row = JSON.parse(line);
      result.observations++;
      result.period.first ??= row.fetched_at;
      result.period.last = row.fetched_at;
      const daily = result.daily[dayOf(row.fetched_at)] ??= { observations: 0, rows: 0, c4_collisions: 0 };
      daily.observations++;
      if (row.outcome === "VALID_RESPONSE") {
        result.successful++;
        result.row_instances += row.row_count;
        daily.rows += row.row_count;
        for (const item of row.rows) c4.add(candidate(item, 4));
      } else {
        const category = row.error_code ?? row.outcome;
        result.failures[category] = (result.failures[category] ?? 0) + 1;
      }
      for (const signal of row.signals) {
        if (signal.kind === "DIAG_COLLISION") {
          result.collision_groups[`C${signal.details.level}`]++;
          if (signal.details.level === 4) daily.c4_collisions++;
        } else if (signal.kind === "DIAG_STATUS_CHANGED") result.status_transitions++;
        else if (signal.kind === "DIAG_DISPATCH_CHANGED") result.dispatch_mutations++;
        else if (signal.kind === "LOCATION_MUTATION_CANDIDATE") result.location_mutations++;
        else if (signal.kind === "DIAG_ROW_REORDERED") result.row_reorders++;
        else if (signal.kind === "DIAG_DISAPPEARED") result.disappearances++;
        else if (signal.kind === "DIAG_REAPPEARED_CANDIDATE") result.reappearances++;
        else if (signal.kind === "PIF_SCHEMA_CHANGED") result.schema_changes++;
        else if (signal.kind === "PIF_COMPLETENESS_CHANGED") result.completeness_changes++;
        else if (signal.kind === "PIF_EMPTY_UNVERIFIED") result.empty_unverified++;
        else if (signal.kind === "PIF_SECOND_PRECISION_CANDIDATE") result.second_precision_candidates++;
        else if (signal.kind === "PIF_OFFICIAL_ID_CANDIDATE") hiddenIds.add(signal.details.name);
      }
    }
  }
  result.distinct_c4 = c4.size;
  result.hidden_id_candidates = [...hiddenIds].sort();
  result.verdict = result.collision_groups.C4 ? "PIF_COMPOSITE_REJECTED" :
    hiddenIds.size || result.second_precision_candidates ? "PIF_RESEARCH_REOPEN_CANDIDATE" :
      result.observations ? "PIF_IDENTITY_STILL_BLOCKED" : "INSUFFICIENT_OBSERVATIONS";
  return result;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  const mode = process.argv[2] ?? "once";
  try {
    if (mode === "once") console.log(JSON.stringify(await observe()));
    else if (mode === "report") console.log(JSON.stringify(await report(), null, 2));
    else throw new Error("Usage: node pif-diagnostic/pi-observer.mjs [once|report]");
  } catch (error) {
    console.error(error instanceof Error ? error.message : "UNKNOWN");
    process.exitCode = 1;
  }
}
