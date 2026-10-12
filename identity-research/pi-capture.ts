// Isolated TAO/CYI identity evidence runner. It never imports reconciliation,
// D1, Collector submission, case events, outbox, or production configuration.
import { createHash, randomUUID } from "node:crypto";
import { chmod, mkdir, open, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { analyzeSnapshots, buildImpactReport, replayIdentityStrategy,
  type CandidateRelationship, type ResearchObservation, type ResearchSnapshot } from "../src/research/identity/index.ts";
import { generateCaseIdentity } from "../src/crawler/identity.ts";
import { normalizeObservation } from "../src/crawler/normalize.ts";
import { sourceDefinition } from "../src/sources/registry.ts";
import { parseChiayiCityHtml } from "../src/sources/adapters/chiayi.ts";
import { fetchTaoyuanSnapshot, parseTaoyuanSnapshotBody } from "../src/sources/adapters/taoyuan.ts";
// @ts-expect-error The bounded store is deliberately executable plain JS and has independent node:test coverage.
import { captureIdentityEvidence, cleanupIdentityEvidence, summarizeIdentityEvidence } from "./capture.mjs";

const TARGETS = ["taoyuan-fire", "chiayi-city-fire"] as const;
const MAX_BYTES = 1_048_576;
const RETENTION_MS = 21 * 86_400_000;
const MAX_FILES = 200;
const MAX_STORAGE_BYTES = 20 * 1024 * 1024;
const DEFAULT_DIR = resolve(process.env.IDENTITY_CAPTURE_DATA_DIR ??
  resolve(process.env.HOME ?? ".", ".local/state/tccfd-identity-capture"));

type Target = typeof TARGETS[number];
type FetchLike = typeof fetch;
type SourceStats = { attempts: number; validSnapshots: number; failedSnapshots: number;
  lastAttemptAt: string | null; lastValidAt: string | null; lastFailure: string | null;
  candidateRevisions: number; confirmedRevisions: number; ambiguousRelationships: number;
  potentialFalseSplits: number; potentialFalseMerges: number; identityCollisions: number };
type State = { version: 1; previous: Partial<Record<Target, ResearchSnapshot>>;
  stats: Record<Target, SourceStats>; lastRunAt: string | null };

const hash = (value: string | Uint8Array): string => createHash("sha256").update(value).digest("hex");
const emptyStats = (): SourceStats => ({ attempts: 0, validSnapshots: 0, failedSnapshots: 0,
  lastAttemptAt: null, lastValidAt: null, lastFailure: null, candidateRevisions: 0,
  confirmedRevisions: 0, ambiguousRelationships: 0, potentialFalseSplits: 0,
  potentialFalseMerges: 0, identityCollisions: 0 });
const initialState = (): State => ({ version: 1, previous: {}, stats: {
  "taoyuan-fire": emptyStats(), "chiayi-city-fire": emptyStats(),
}, lastRunAt: null });

async function ensurePrivate(path: string): Promise<void> {
  await mkdir(path, { recursive: true, mode: 0o700 });
  await chmod(path, 0o700);
  if ((await stat(path)).mode & 0o077) throw new Error("INSECURE_DATA_DIRECTORY");
}

async function atomicJson(path: string, value: unknown): Promise<void> {
  const temporary = `${path}.${process.pid}.${randomUUID()}.tmp`;
  await writeFile(temporary, `${JSON.stringify(value, null, 2)}\n`, { flag: "wx", mode: 0o600 });
  await rename(temporary, path);
  await chmod(path, 0o600);
}

async function loadState(path: string): Promise<State> {
  try { return JSON.parse(await readFile(path, "utf8")) as State; }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return initialState(); throw error; }
}

async function boundedBody(response: Response): Promise<{ text: string; bytes: number }> {
  if (!response.body) throw new Error("EMPTY_BODY");
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  for await (const chunk of response.body) {
    bytes += chunk.byteLength;
    if (bytes > MAX_BYTES) throw new Error("BODY_LIMIT");
    chunks.push(chunk);
  }
  const data = Buffer.concat(chunks);
  return { text: new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(data), bytes };
}

function contentTypeAllowed(sourceId: Target, contentType: string): boolean {
  if (sourceId === "chiayi-city-fire") return /^(?:text\/html|text\/plain|application\/xhtml\+xml)(?:\s*;|\s*$)/iu.test(contentType);
  return /^(?:text\/html|application\/xhtml\+xml)(?:\s*;|\s*$)/iu.test(contentType);
}

async function fetchSnapshot(sourceId: Target, at: string, fetchImpl: FetchLike): Promise<ResearchSnapshot> {
  const source = sourceDefinition(sourceId);
  if (sourceId === "taoyuan-fire") {
    const fetched = await fetchTaoyuanSnapshot(source, fetchImpl);
    const parsed = parseTaoyuanSnapshotBody(fetched.body, source);
    if (parsed.observations.length === 0) throw new Error("UNEXPECTED_EMPTY");
    return researchSnapshot(sourceId, at, fetched.body, fetched.contentType, parsed, source);
  }
  const url = sourceId === "chiayi-city-fire" ? source.fetchUrl : source.sourceUrl;
  const response = await fetchImpl(url, { method: "GET", redirect: "manual",
    signal: AbortSignal.timeout(20_000), headers: { Accept: sourceId === "chiayi-city-fire"
      ? "text/plain,text/html;q=0.9" : "text/html" } });
  if (response.status >= 300 && response.status < 400) throw new Error("REDIRECT_CHANGE");
  if (!response.ok) throw new Error(`HTTP_FAILURE_${response.status}`);
  const contentType = response.headers.get("content-type") ?? "";
  if (!contentTypeAllowed(sourceId, contentType)) throw new Error("CONTENT_TYPE_DRIFT");
  const declared = Number(response.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > MAX_BYTES) throw new Error("BODY_LIMIT");
  const body = await boundedBody(response);
  const parsed = parseChiayiCityHtml(body.text);
  return researchSnapshot(sourceId, at, body.text, contentType, { ...parsed, pageCount: 1 }, source);
}

async function researchSnapshot(sourceId: Target, at: string, raw: string, contentType: string,
  parsed: { observations: import("../src/crawler/types.ts").RawCaseObservation[]; headers: string[]; pageCount: number },
  source: ReturnType<typeof sourceDefinition>): Promise<ResearchSnapshot> {
  const schemaFingerprint = hash(JSON.stringify({ headers: parsed.headers, pageCount: parsed.pageCount,
    contentType: contentType.split(";", 1)[0]?.trim().toLowerCase() }));
  const snapshotId = `${sourceId}:${at}:${hash(raw).slice(0, 16)}`;
  const rows: ResearchObservation[] = [];
  for (let index = 0; index < parsed.observations.length; index += 1) {
    const normalized = normalizeObservation(parsed.observations[index]!, source);
    const identity = await generateCaseIdentity(normalized, sourceId);
    rows.push({ sourceId, observationId: `${snapshotId}:row:${index}`, observationTime: at,
      officialAcceptedTime: normalized.acceptedAt, caseClass: normalized.caseClass,
      caseType: normalized.caseType, location: normalized.locationNormalized,
      dispatchUnits: normalized.dispatchUnits, officialStatus: normalized.rawStatus,
      existingSourceKey: identity.sourceKey, caseRecordId: null,
      officialId: normalized.sourceCaseId, snapshotId, rowPosition: index,
      transportResult: "SUCCESS", parseResult: "SUCCESS", schemaFingerprint });
  }
  return { sourceId, snapshotId, observedAt: at, complete: true,
    transportResult: "SUCCESS", parseResult: "SUCCESS", schemaFingerprint, rows };
}

function triggerFor(relationship: CandidateRelationship): string[] {
  const triggers: string[] = [];
  if (relationship.changedFields.includes("existingSourceKey")) triggers.push("CASE_KEY_CHANGE_CANDIDATE");
  if (relationship.changedFields.includes("caseType")) triggers.push("CASE_TYPE_MUTATION");
  if (relationship.changedFields.includes("location")) triggers.push("LOCATION_MUTATION");
  if (relationship.classification === "AMBIGUOUS") triggers.push("IDENTITY_AMBIGUITY");
  return triggers;
}

async function captureRelationship(evidenceDir: string, before: ResearchSnapshot, after: ResearchSnapshot,
  relationship: CandidateRelationship, trigger: string): Promise<unknown> {
  const oldRow = before.rows.find((row) => row.observationId === relationship.beforeObservationId)!;
  const newRow = after.rows.find((row) => row.observationId === relationship.afterObservationId)!;
  return captureIdentityEvidence(evidenceDir, { source_id: before.sourceId,
    provenance: "REAL_OFFICIAL_OBSERVATION", captured_at: after.observedAt, trigger_type: trigger,
    snapshot_before_id: before.snapshotId, snapshot_after_id: after.snapshotId,
    before_observation_id: oldRow.observationId, after_observation_id: newRow.observationId,
    before_time: before.observedAt, after_time: after.observedAt,
    old_source_key: oldRow.existingSourceKey, new_source_key: newRow.existingSourceKey,
    schema_fingerprint: after.schemaFingerprint, row_count_before: before.rows.length,
    row_count_after: after.rows.length, candidate_count: 1 + relationship.competingCandidates.length,
    changed_fields: relationship.changedFields, competing_candidates: relationship.competingCandidates,
    research_classification: relationship.classification,
    evidence: { candidate_pair_id: relationship.candidatePairId,
      before: { accepted_at: oldRow.officialAcceptedTime, case_class: oldRow.caseClass,
        case_type: oldRow.caseType, location: oldRow.location, dispatch_units: oldRow.dispatchUnits,
        official_status: oldRow.officialStatus, row_position: oldRow.rowPosition },
      after: { accepted_at: newRow.officialAcceptedTime, case_class: newRow.caseClass,
        case_type: newRow.caseType, location: newRow.location, dispatch_units: newRow.dispatchUnits,
        official_status: newRow.officialStatus, row_position: newRow.rowPosition },
      supporting: relationship.supportingEvidence, contradicting: relationship.contradictingEvidence,
      missing: relationship.missingEvidence },
  }, { retentionMs: RETENTION_MS, maxFiles: MAX_FILES, maxBytes: MAX_STORAGE_BYTES });
}

function errorCode(error: unknown): string {
  if (error instanceof Error && error.name === "TimeoutError") return "TIMEOUT";
  const message = error instanceof Error ? error.message : "UNKNOWN";
  if (/Taoyuan zero-row listing has no verified official empty contract/iu.test(message)) return "UNEXPECTED_EMPTY";
  const http = /(?:HTTP_FAILURE_|HTTP )(\d{3})/u.exec(message);
  if (http) return `HTTP_FAILURE_${http[1]}`;
  if (/pagination/iu.test(message)) return "PAGINATION_DRIFT";
  if (/^(?:UNEXPECTED_EMPTY|HTTP_FAILURE_\d{3}|REDIRECT_CHANGE|CONTENT_TYPE_DRIFT|BODY_LIMIT|EMPTY_BODY)$/u.test(message)) return message;
  if (/fetch/iu.test(message) || error instanceof TypeError) return "FETCH_FAILURE";
  return "SCHEMA_DRIFT";
}

async function captureFailure(evidenceDir: string, sourceId: Target, at: string,
  previous: ResearchSnapshot | undefined, code: string, error: unknown): Promise<unknown> {
  if (!["PAGINATION_DRIFT", "UNEXPECTED_EMPTY", "SCHEMA_DRIFT"].includes(code)) return null;
  const trigger = code === "PAGINATION_DRIFT" ? "PAGINATION_DRIFT" :
    code === "UNEXPECTED_EMPTY" ? "UNEXPECTED_EMPTY" : "SCHEMA_DRIFT";
  return captureIdentityEvidence(evidenceDir, { source_id: sourceId,
    provenance: "REAL_OFFICIAL_OBSERVATION", captured_at: at, trigger_type: trigger,
    snapshot_before_id: previous?.snapshotId ?? "NO_PREVIOUS_VALID_SNAPSHOT",
    snapshot_after_id: `${sourceId}:failed:${at}`, schema_fingerprint: previous?.schemaFingerprint ?? null,
    row_count_before: previous?.rows.length ?? null, row_count_after: null, candidate_count: 0,
    changed_fields: [], research_classification: "INSUFFICIENT_EVIDENCE",
    evidence: { error_code: code, error_class: error instanceof Error ? error.name : "UNKNOWN",
      failure_is_empty: false },
  }, { retentionMs: RETENTION_MS, maxFiles: MAX_FILES, maxBytes: MAX_STORAGE_BYTES });
}

export async function runCapture({ dataDir = DEFAULT_DIR, fetchImpl = fetch,
  now = () => new Date(), targets = TARGETS }:
  { dataDir?: string; fetchImpl?: FetchLike; now?: () => Date; targets?: readonly Target[] } = {}): Promise<unknown> {
  await ensurePrivate(dataDir);
  const lockPath = resolve(dataDir, ".run.lock");
  let lock;
  try { lock = await open(lockPath, "wx", 0o600); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "EEXIST") return { skipped: "RUN_IN_PROGRESS" }; throw error; }
  const statePath = resolve(dataDir, "state.json");
  const evidenceDir = resolve(dataDir, "evidence");
  try {
    const state = await loadState(statePath);
    const at = now().toISOString();
    const results: Record<string, unknown> = {};
    for (const sourceId of targets) {
      const stats = state.stats[sourceId] ??= emptyStats();
      stats.attempts += 1; stats.lastAttemptAt = at;
      try {
        const current = await fetchSnapshot(sourceId, at, fetchImpl);
        const previous = state.previous[sourceId];
        const captures: unknown[] = [];
        let impact = null;
        let replay = null;
        if (previous) {
          const analysis = analyzeSnapshots(previous, current);
          impact = buildImpactReport([analysis]);
          const observations = [...previous.rows, ...current.rows];
          replay = ["CURRENT", "CONFIRMED_REVISION_ONLY", "DROP_CASE_TYPE"].map((strategy) =>
            replayIdentityStrategy(observations, analysis.relationships,
              strategy as "CURRENT" | "CONFIRMED_REVISION_ONLY" | "DROP_CASE_TYPE"));
          for (const relationship of analysis.relationships) for (const trigger of triggerFor(relationship)) {
            captures.push(await captureRelationship(evidenceDir, previous, current, relationship, trigger));
          }
          stats.candidateRevisions += impact.suspectedRevisions;
          stats.confirmedRevisions += impact.confirmedRevisions;
          stats.ambiguousRelationships += impact.ambiguousRelationships;
          stats.potentialFalseSplits += impact.potentialExtraCaseCreated;
          stats.potentialFalseMerges += replay.find((item) => item.strategy === "DROP_CASE_TYPE")?.potentialFalseMerges ?? 0;
        }
        state.previous[sourceId] = current;
        stats.validSnapshots += 1; stats.lastValidAt = at; stats.lastFailure = null;
        results[sourceId] = { outcome: "VALID_SNAPSHOT", rows: current.rows.length,
          snapshotId: current.snapshotId, captures, impact, replay };
      } catch (error) {
        const code = errorCode(error);
        const repeatedFailure = stats.lastFailure === code;
        stats.failedSnapshots += 1; stats.lastFailure = code;
        const capture = repeatedFailure ? { status: "SUPPRESSED_REPEATED_FAILURE" } :
          await captureFailure(evidenceDir, sourceId, at, state.previous[sourceId], code, error);
        results[sourceId] = { outcome: "FAILED", errorCode: code, failureIsEmpty: false, capture };
      }
    }
    state.lastRunAt = at;
    await atomicJson(statePath, state);
    const cleanup = await cleanupIdentityEvidence(evidenceDir,
      { retentionMs: RETENTION_MS, maxFiles: MAX_FILES, maxBytes: MAX_STORAGE_BYTES });
    return { at, results, cleanup };
  } finally {
    await lock?.close();
    await rm(lockPath, { force: true });
  }
}

export async function captureReport(dataDir = DEFAULT_DIR): Promise<unknown> {
  await ensurePrivate(dataDir);
  const state = await loadState(resolve(dataDir, "state.json"));
  const evidence = await summarizeIdentityEvidence(resolve(dataDir, "evidence"));
  return { generatedAt: new Date().toISOString(), observer: "TAO_CYI_IDENTITY_CAPTURE",
    productionWrites: false, retention: { days: 21, maxFiles: MAX_FILES, maxBytes: MAX_STORAGE_BYTES },
    scheduleRecommendation: "5 minutes", stats: state.stats, evidence,
    verdict: state.lastRunAt ? "IDENTITY_CAPTURE_ACTIVE" : "NO_OBSERVATIONS" };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  const mode = process.argv[2] ?? "once";
  try {
    if (mode === "once") console.log(JSON.stringify(await runCapture()));
    else if (mode === "report") console.log(JSON.stringify(await captureReport(), null, 2));
    else throw new Error("Usage: pi-capture.bundle.mjs [once|report]");
  } catch (error) {
    console.error(error instanceof Error ? error.message : "UNKNOWN");
    process.exitCode = 1;
  }
}
