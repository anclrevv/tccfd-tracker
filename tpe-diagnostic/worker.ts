import { candidate, collisionGroups, diagnoseSnapshot, DiagnosticContractError,
  parseTaipeiResponse, type TaipeiSnapshot } from "./core";

interface DiagnosticEnv { EVIDENCE: D1Database }
const API = "https://service119.tfd.gov.tw/service119/citizenCase/caseList";
const RETENTION_DAYS = 21;
const MAX_BYTES = 524_288;
const schemaKeys = (snapshot: TaipeiSnapshot) => JSON.stringify([snapshot.topKeys, snapshot.rowKeys]);

async function sha256(value: Uint8Array): Promise<string> {
  return [...new Uint8Array(await crypto.subtle.digest("SHA-256", new Uint8Array(value)))]
    .map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function fetchSnapshot(): Promise<{
  snapshot: TaipeiSnapshot; hash: string; bytes: number; status: number; contentType: string;
}> {
  const response = await fetch(API, { method: "POST", redirect: "manual", signal: AbortSignal.timeout(20_000),
    headers: { Accept: "application/json", "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8" },
    body: new URLSearchParams({ t: String(Math.random()) }).toString() });
  if (response.status >= 300 && response.status < 400) throw new Error("REDIRECT_CHANGE");
  if (!response.ok) throw new Error("HTTP_FAILURE_" + response.status);
  const contentType = response.headers.get("content-type") ?? "";
  if (!/^application\/json(?:\s*;|\s*$)/iu.test(contentType)) throw new Error("CONTENT_TYPE_DRIFT");
  if (Number(response.headers.get("content-length")) > MAX_BYTES) throw new DiagnosticContractError("BODY_LIMIT");
  const reader = response.body?.getReader();
  if (!reader) throw new Error("EMPTY_BODY");
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > MAX_BYTES) { await reader.cancel(); throw new DiagnosticContractError("BODY_LIMIT"); }
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
  const data = new Uint8Array(bytes);
  let offset = 0;
  for (const chunk of chunks) { data.set(chunk, offset); offset += chunk.byteLength; }
  const raw = new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(data);
  return { snapshot: parseTaipeiResponse(raw), hash: await sha256(data), bytes,
    status: response.status, contentType };
}

function errorCode(error: unknown): string {
  if (error instanceof DiagnosticContractError) return error.code;
  if (error instanceof DOMException && error.name === "TimeoutError") return "TIMEOUT";
  if (error instanceof TypeError) return "FETCH_FAILURE";
  const message = error instanceof Error ? error.message : "UNKNOWN";
  if (/^(?:HTTP_FAILURE_\d{3}|REDIRECT_CHANGE|CONTENT_TYPE_DRIFT|EMPTY_BODY)$/u.test(message)) return message;
  return "UNKNOWN";
}

export async function runObservation(db: D1Database, slot: string): Promise<void> {
  const at = new Date().toISOString();
  const claimed = await db.prepare("INSERT OR IGNORE INTO observer_slots (slot,claimed_at) VALUES (?,?)")
    .bind(slot, at).run();
  if (!claimed.meta.changes) return;
  try {
    const result = await fetchSnapshot();
    const { snapshot } = result;
    const previousRow = await db.prepare("SELECT rows_json,top_keys_json,row_keys_json,total,row_count FROM observations WHERE outcome='VALID_RESPONSE' AND rows_json IS NOT NULL ORDER BY fetched_at DESC LIMIT 1")
      .first<{ rows_json: string; top_keys_json: string; row_keys_json: string; total: number; row_count: number }>();
    const previous: TaipeiSnapshot | null = previousRow ? {
      total: previousRow.total, rows: JSON.parse(previousRow.rows_json),
      topKeys: JSON.parse(previousRow.top_keys_json), rowKeys: JSON.parse(previousRow.row_keys_json),
      complete: previousRow.total === previousRow.row_count, paginationClue: false,
    } : null;
    const currentKeys = [...new Set(snapshot.rows.map((row) => candidate(row, 4)))];
    const absent = new Map<string, string>();
    for (let start = 0; start < currentKeys.length; start += 80) {
      const part = currentKeys.slice(start, start + 80);
      const rows = await db.prepare(`SELECT candidate,last_absent_at FROM candidate_state WHERE last_absent_at IS NOT NULL AND candidate IN (${part.map(() => "?").join(",")})`)
        .bind(...part).all<{ candidate: string; last_absent_at: string }>();
      for (const row of rows.results ?? []) absent.set(row.candidate, row.last_absent_at);
    }
    const signals = diagnoseSnapshot(previous, snapshot, absent);
    const schema = schemaKeys(snapshot);
    const fingerprint = await sha256(new TextEncoder().encode(schema));
    const outcome = snapshot.complete && !snapshot.paginationClue ? "VALID_RESPONSE" : "CONTRACT_CHANGED";
    const statements: D1PreparedStatement[] = [db.prepare(`INSERT INTO observations
      (id,fetched_at,outcome,http_status,content_type,response_sha256,body_bytes,total,row_count,top_keys_json,row_keys_json,schema_fingerprint,rows_json,error_code)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,NULL)`).bind(slot, at, outcome, result.status, result.contentType,
        result.hash, result.bytes, snapshot.total, snapshot.rows.length, JSON.stringify(snapshot.topKeys),
        JSON.stringify(snapshot.rowKeys), fingerprint, JSON.stringify(snapshot.rows))];
    for (const signal of signals) {
      statements.push(db.prepare(`INSERT INTO diagnostic_signals
        (observation_id,kind,candidate,details_json,created_at) VALUES (?,?,?,?,?)`)
        .bind(slot, signal.kind, signal.candidate, JSON.stringify(signal.details), at));
      if ((signal.kind === "DIAG_COLLISION" && signal.details.level === 4) ||
        ["LOCATION_MUTATION_CANDIDATE", "TPE_SCHEMA_CHANGED", "TPE_OFFICIAL_ID_CANDIDATE", "TPE_CONTRACT_CHANGED"].includes(signal.kind)) {
        const safeCandidate = signal.candidate ?? (signal.kind === "TPE_OFFICIAL_ID_CANDIDATE"
          ? String(signal.details.field) : fingerprint);
        const sanitized = signal.kind === "DIAG_COLLISION" && signal.details.level === 4
          ? { ...signal.details, rows: snapshot.rows.filter((row) => candidate(row, 4) === signal.candidate)
            .map((row) => ({ inTime: row.inTime, dpKdid: row.dpKdid, csKindName: row.csKindName,
              csCodeName: row.csCodeName, csPlaceFuzzy: row.csPlaceFuzzy, caseStatus: row.caseStatus })) }
          : signal.details;
        statements.push(db.prepare(`INSERT INTO pinned_evidence
          (kind,candidate,first_seen_at,last_seen_at,occurrences,sanitized_json) VALUES (?,?,?,?,1,?)
          ON CONFLICT(kind,candidate) DO UPDATE SET last_seen_at=excluded.last_seen_at,
          occurrences=occurrences+1,sanitized_json=excluded.sanitized_json`)
          .bind(signal.kind, safeCandidate, at, at, JSON.stringify(sanitized)));
      }
    }
    if (outcome === "VALID_RESPONSE" && snapshot.rows.length && !collisionGroups(snapshot.rows, 4).size) {
      for (const row of snapshot.rows) statements.push(db.prepare(`INSERT INTO candidate_state
        (candidate,first_seen_at,last_seen_at,last_absent_at,last_status) VALUES (?,?,?,NULL,?)
        ON CONFLICT(candidate) DO UPDATE SET last_seen_at=excluded.last_seen_at,last_absent_at=NULL,last_status=excluded.last_status`)
        .bind(candidate(row, 4), at, at, row.caseStatus));
      for (const signal of signals.filter((item) => item.kind === "DIAG_DISAPPEARED" && item.candidate)) {
        statements.push(db.prepare("UPDATE candidate_state SET last_absent_at=? WHERE candidate=? AND last_absent_at IS NULL")
          .bind(at, signal.candidate));
      }
    }
    await db.batch(statements);
    await db.prepare(`DELETE FROM pinned_evidence WHERE rowid IN
      (SELECT rowid FROM pinned_evidence ORDER BY last_seen_at DESC LIMIT -1 OFFSET 200)`).run();
    console.log(JSON.stringify({ event: "tpe_diagnostic_observation", outcome, rows: snapshot.rows.length,
      total: snapshot.total, signals: signals.length, collisions_c4: collisionGroups(snapshot.rows, 4).size }));
  } catch (error) {
    const code = errorCode(error);
    await db.prepare(`INSERT OR IGNORE INTO observations (id,fetched_at,outcome,http_status,error_code)
      VALUES (?,?,?,?,?)`).bind(slot, at, "FAILED", Number(/^HTTP_FAILURE_(\d{3})$/u.exec(code)?.[1] ?? 0) || null, code).run();
    console.error(JSON.stringify({ event: "tpe_diagnostic_observation", outcome: "FAILED", error_code: code }));
  } finally {
    const expired = new Date(Date.now() - RETENTION_DAYS * 86_400_000).toISOString();
    await db.batch([
      db.prepare("DELETE FROM diagnostic_signals WHERE observation_id IN (SELECT id FROM observations WHERE fetched_at<? LIMIT 200)").bind(expired),
      db.prepare("DELETE FROM observations WHERE id IN (SELECT id FROM observations WHERE fetched_at<? LIMIT 200)").bind(expired),
      db.prepare("DELETE FROM candidate_state WHERE last_seen_at<? LIMIT 200").bind(expired),
      db.prepare("DELETE FROM observer_slots WHERE slot<? LIMIT 200").bind(expired),
    ]);
  }
}

export default {
  fetch(): Response { return new Response("Not found", { status: 404 }); },
  async scheduled(controller: ScheduledController, env: DiagnosticEnv): Promise<void> {
    await runObservation(env.EVIDENCE, new Date(controller.scheduledTime).toISOString());
  },
};
