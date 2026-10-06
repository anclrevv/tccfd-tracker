// Independent, diagnostic-only Pi runner. No Collector endpoint, D1, or case pipeline.
import { createHash, randomUUID } from "node:crypto";
import { appendFile, chmod, mkdir, readFile, readdir, rename, stat, unlink, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { candidate, collisionGroups, diagnoseSnapshot, parseTaipeiResponse } from "./core-runtime.mjs";

const API = "https://service119.tfd.gov.tw/service119/citizenCase/caseList";
const MAX_BYTES = 524_288;
const RETENTION_DAYS = 21;
const DATA_DIR = process.env.TPE_DIAGNOSTIC_DATA_DIR ??
  resolve(process.env.HOME ?? ".", ".local/state/tccfd-tpe-diagnostic");
const sha256 = (value) => createHash("sha256").update(value).digest("hex");
const dayOf = (value) => value.slice(0, 10);
const logName = (day) => `observations-${day}.jsonl`;

export async function fetchOfficial(fetchImpl = fetch) {
  const response = await fetchImpl(API, {
    method: "POST", redirect: "manual", signal: AbortSignal.timeout(20_000),
    headers: { Accept: "application/json", "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8" },
    body: new URLSearchParams({ t: String(Math.random()) }).toString(),
  });
  if (response.status >= 300 && response.status < 400) throw new Error("REDIRECT_CHANGE");
  if (!response.ok) throw new Error(`HTTP_FAILURE_${response.status}`);
  const contentType = response.headers.get("content-type") ?? "";
  if (!/^application\/json(?:\s*;|\s*$)/iu.test(contentType)) throw new Error("CONTENT_TYPE_DRIFT");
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
  const raw = new TextDecoder("utf-8", { fatal: true }).decode(data);
  return { snapshot: parseTaipeiResponse(raw), status: response.status,
    contentType, bytes, responseHash: sha256(data) };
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
      .map(({ inTime, dpKdid, csKindName, csCodeName, csPlaceFuzzy, caseStatus }) =>
        ({ inTime, dpKdid, csKindName, csCodeName, csPlaceFuzzy, caseStatus })) };
  }
  return signal.details;
}

function updateState(state, record, snapshot) {
  const at = record.fetched_at;
  const absent = state.absent ?? {};
  const pinned = state.pinned ?? {};
  for (const signal of record.signals) {
    const decisive = (signal.kind === "DIAG_COLLISION" && signal.details.level === 4) ||
      ["LOCATION_MUTATION_CANDIDATE", "TPE_SCHEMA_CHANGED", "TPE_OFFICIAL_ID_CANDIDATE",
        "TPE_CONTRACT_CHANGED"].includes(signal.kind);
    if (decisive) {
      const key = `${signal.kind}:${signal.candidate ?? signal.details.field ?? record.schema_fingerprint}`;
      const old = pinned[key];
      pinned[key] = { kind: signal.kind, first_seen_at: old?.first_seen_at ?? at,
        last_seen_at: at, occurrences: (old?.occurrences ?? 0) + 1,
        sanitized: safePinned(signal, snapshot) };
    }
  }
  state.pinned = Object.fromEntries(Object.entries(pinned)
    .sort((a, b) => b[1].last_seen_at.localeCompare(a[1].last_seen_at)).slice(0, 200));
  if (record.outcome === "VALID_RESPONSE" && snapshot.rows.length &&
    collisionGroups(snapshot.rows, 4).size === 0) {
    for (const signal of record.signals) {
      if (signal.kind === "DIAG_DISAPPEARED" && signal.candidate && !absent[signal.candidate]) {
        absent[signal.candidate] = at;
      }
    }
    for (const row of snapshot.rows) delete absent[candidate(row, 4)];
    state.previous = snapshot;
    state.previous_at = at;
  }
  const cutoff = new Date(Date.parse(at) - RETENTION_DAYS * 86_400_000).toISOString();
  state.absent = Object.fromEntries(Object.entries(absent).filter(([, when]) => when >= cutoff));
  state.last_slot = record.slot;
}

async function retainDays(dataDir, at) {
  const cutoffDay = dayOf(new Date(Date.parse(at) - RETENTION_DAYS * 86_400_000).toISOString());
  for (const name of await readdir(dataDir)) {
    const match = /^observations-(\d{4}-\d{2}-\d{2})\.jsonl$/u.exec(name);
    if (match && match[1] < cutoffDay) await unlink(resolve(dataDir, name));
  }
}

function classifyError(error) {
  const message = error instanceof Error ? error.message : "UNKNOWN";
  if (error?.name === "TimeoutError") return "TIMEOUT";
  if (/^(?:HTTP_FAILURE_\d{3}|REDIRECT_CHANGE|CONTENT_TYPE_DRIFT|BODY_LIMIT|EMPTY_BODY|INVALID_JSON|SCHEMA_DRIFT)$/u.test(message)) return message;
  return error instanceof TypeError ? "FETCH_FAILURE" : "UNKNOWN";
}

export async function observe({ dataDir = DATA_DIR, fetchImpl = fetch, now = () => new Date() } = {}) {
  await ensureStore(dataDir);
  const at = now().toISOString();
  const slot = at.slice(0, 16);
  const state = await loadState(dataDir);
  if (state.last_slot === slot) return { skipped: "DUPLICATE_MINUTE" };
  if (state.previous_at && Date.parse(state.previous_at) < Date.parse(at) - RETENTION_DAYS * 86_400_000) {
    state.previous = null;
    state.previous_at = null;
  }
  let snapshot;
  let record;
  try {
    const fetched = await fetchOfficial(fetchImpl);
    snapshot = fetched.snapshot;
    const schema = JSON.stringify([snapshot.topKeys, snapshot.rowKeys]);
    const signals = diagnoseSnapshot(state.previous, snapshot, new Map(Object.entries(state.absent ?? {})));
    record = { slot, fetched_at: at, outcome: snapshot.complete && !snapshot.paginationClue
      ? "VALID_RESPONSE" : "CONTRACT_CHANGED", http_status: fetched.status,
    content_type: fetched.contentType, response_sha256: fetched.responseHash, body_bytes: fetched.bytes,
    total: snapshot.total, row_count: snapshot.rows.length, schema_fingerprint: sha256(schema),
    top_keys: snapshot.topKeys, row_keys: snapshot.rowKeys, rows: snapshot.rows, signals };
  } catch (error) {
    const code = classifyError(error);
    record = { slot, fetched_at: at, outcome: "FAILED", error_code: code,
      http_status: Number(/^HTTP_FAILURE_(\d{3})$/u.exec(code)?.[1] ?? 0) || null, signals: [] };
  }
  await appendFile(resolve(dataDir, logName(dayOf(at))), `${JSON.stringify(record)}\n`, { mode: 0o600 });
  if (snapshot) updateState(state, record, snapshot);
  else state.last_slot = slot;
  await atomicJson(resolve(dataDir, "state.json"), state);
  await retainDays(dataDir, at);
  return { outcome: record.outcome, error_code: record.error_code ?? null,
    rows: record.row_count ?? null, signals: record.signals.length };
}

export async function report(dataDir = DATA_DIR) {
  await ensureStore(dataDir);
  const files = (await readdir(dataDir)).filter((name) => /^observations-\d{4}-\d{2}-\d{2}\.jsonl$/u.test(name)).sort();
  const result = { period: { first: null, last: null }, observations: 0, successful: 0,
    failures: {}, row_instances: 0, distinct_c4: 0, collision_groups: { C1: 0, C2: 0, C3: 0, C4: 0 },
    same_second_pairs: 0, status_transitions: 0, location_mutations: 0,
    disappearances: 0, reappearances: 0, schema_changes: 0, completeness_changes: 0,
    valid_empty_candidates: 0, official_id_candidates: [], daily: {} };
  const c4 = new Set();
  const officialIds = new Set();
  for (const file of files) {
    for (const line of (await readFile(resolve(dataDir, file), "utf8")).split("\n")) {
      if (!line) continue;
      const row = JSON.parse(line);
      result.observations++;
      result.period.first ??= row.fetched_at;
      result.period.last = row.fetched_at;
      const day = dayOf(row.fetched_at);
      const daily = result.daily[day] ??= { observations: 0, rows: 0, c4_collisions: 0,
        same_second_pairs: 0, status_transitions: 0, location_mutations: 0, schema_changes: 0 };
      daily.observations++;
      if (row.outcome !== "VALID_RESPONSE") {
        const category = row.error_code ?? row.outcome;
        result.failures[category] = (result.failures[category] ?? 0) + 1;
      } else {
        result.successful++;
        result.row_instances += row.row_count;
        daily.rows += row.row_count;
        for (const item of row.rows) c4.add(candidate(item, 4));
      }
      for (const signal of row.signals) {
        if (signal.kind === "DIAG_COLLISION") {
          result.collision_groups[`C${signal.details.level}`]++;
          if (signal.details.level === 4) daily.c4_collisions++;
        } else if (signal.kind === "SAME_SECOND_GROUP") {
          result.same_second_pairs += signal.details.pairs; daily.same_second_pairs += signal.details.pairs;
        } else if (signal.kind === "DIAG_STATUS_CHANGED") {
          result.status_transitions++; daily.status_transitions++;
        } else if (signal.kind === "LOCATION_MUTATION_CANDIDATE") {
          result.location_mutations++; daily.location_mutations++;
        } else if (signal.kind === "DIAG_DISAPPEARED") result.disappearances++;
        else if (signal.kind === "DIAG_REAPPEARED_CANDIDATE") result.reappearances++;
        else if (signal.kind === "TPE_SCHEMA_CHANGED") {
          result.schema_changes++; daily.schema_changes++;
        } else if (signal.kind === "TPE_CONTRACT_CHANGED") result.completeness_changes++;
        else if (signal.kind === "TPE_VALID_EMPTY_CANDIDATE") result.valid_empty_candidates++;
        else if (signal.kind === "TPE_OFFICIAL_ID_CANDIDATE") officialIds.add(signal.details.field);
      }
    }
  }
  result.distinct_c4 = c4.size;
  result.official_id_candidates = [...officialIds].sort();
  result.verdict = result.collision_groups.C4 ? "TPE_COMPOSITE_REJECTED" :
    officialIds.size ? "TPE_OFFICIAL_ID_DISCOVERED" :
      result.observations ? "TPE_IDENTITY_STILL_BLOCKED" : "INSUFFICIENT_OBSERVATIONS";
  return result;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  const mode = process.argv[2] ?? "once";
  try {
    if (mode === "once") console.log(JSON.stringify(await observe()));
    else if (mode === "report") console.log(JSON.stringify(await report(), null, 2));
    else throw new Error("Usage: node tpe-diagnostic/pi-observer.mjs [once|report]");
  } catch (error) {
    console.error(error instanceof Error ? error.message : "UNKNOWN");
    process.exitCode = 1;
  }
}
