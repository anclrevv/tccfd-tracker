import { createHash } from "node:crypto";
import {
  chmod,
  mkdir,
  open,
  readdir,
  readFile,
  rename,
  stat,
  unlink,
} from "node:fs/promises";
import { basename, join } from "node:path";

export const IDENTITY_EVIDENCE_TRIGGERS = Object.freeze([
  "CASE_KEY_CHANGE_CANDIDATE",
  "CASE_TYPE_MUTATION",
  "LOCATION_MUTATION",
  "IDENTITY_AMBIGUITY",
  "SCHEMA_DRIFT",
  "PAGINATION_DRIFT",
  "UNEXPECTED_EMPTY",
]);

const DEFAULT_RETENTION_MS = 21 * 24 * 60 * 60 * 1_000;
const DEFAULT_MAX_FILES = 200;
const DEFAULT_MAX_BYTES = 20 * 1024 * 1024;
const PROVENANCE = new Set([
  "REAL_OFFICIAL_OBSERVATION",
  "SANITIZED_REAL_EVIDENCE",
  "SYNTHETIC_TEST_FIXTURE",
  "RECONSTRUCTED_CANONICAL_EVIDENCE",
]);
const FILE_PATTERN = /^evidence-[0-9TZ.-]+-[a-f0-9]{16}\.json$/;
const FORBIDDEN_KEYS = /^(authorization|cookie|credential|password|secret|token|rawHtml|rawBody|body)$/i;
const queues = new Map();

function queueFor(directory, operation) {
  const previous = queues.get(directory) ?? Promise.resolve();
  const next = previous.catch(() => undefined).then(operation);
  const tracked = next.finally(() => {
    if (queues.get(directory) === tracked) queues.delete(directory);
  });
  queues.set(directory, tracked);
  return next;
}

function assertSafeValue(value, path = "evidence") {
  if (Array.isArray(value)) {
    value.forEach((item, index) => assertSafeValue(item, `${path}[${index}]`));
    return;
  }
  if (!value || typeof value !== "object") return;
  for (const [key, nested] of Object.entries(value)) {
    if (FORBIDDEN_KEYS.test(key)) {
      throw new Error(`unsafe diagnostic field: ${path}.${key}`);
    }
    assertSafeValue(nested, `${path}.${key}`);
  }
}

function canonicalize(value) {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, nested]) => [key, canonicalize(nested)]),
  );
}

function validateRecord(record) {
  if (!record || typeof record !== "object" || Array.isArray(record)) {
    throw new Error("diagnostic evidence must be an object");
  }
  if (!IDENTITY_EVIDENCE_TRIGGERS.includes(record.trigger_type)) {
    throw new Error(`unsupported diagnostic trigger: ${record.trigger_type ?? "missing"}`);
  }
  for (const field of ["source_id", "captured_at", "snapshot_before_id", "snapshot_after_id"]) {
    if (typeof record[field] !== "string" || record[field].length === 0) {
      throw new Error(`missing diagnostic field: ${field}`);
    }
  }
  if (!Number.isFinite(Date.parse(record.captured_at))) {
    throw new Error("captured_at must be an ISO timestamp");
  }
  if (!PROVENANCE.has(record.provenance)) {
    throw new Error(`unsupported evidence provenance: ${record.provenance ?? "missing"}`);
  }
  assertSafeValue(record);
}

function normalizedRecord(record) {
  validateRecord(record);
  const withoutHash = canonicalize({
    version: 2,
    source_id: record.source_id,
    provenance: record.provenance,
    captured_at: record.captured_at,
    trigger_type: record.trigger_type,
    snapshot_before_id: record.snapshot_before_id,
    snapshot_after_id: record.snapshot_after_id,
    schema_fingerprint: record.schema_fingerprint ?? null,
    row_count_before: record.row_count_before ?? null,
    row_count_after: record.row_count_after ?? null,
    candidate_count: record.candidate_count ?? null,
    changed_fields: record.changed_fields ?? [],
    research_classification: record.research_classification ?? "UNCLASSIFIED",
    before_observation_id: record.before_observation_id ?? null,
    after_observation_id: record.after_observation_id ?? null,
    before_time: record.before_time ?? null,
    after_time: record.after_time ?? null,
    old_source_key: record.old_source_key ?? null,
    new_source_key: record.new_source_key ?? null,
    competing_candidates: record.competing_candidates ?? [],
    evidence: record.evidence ?? null,
  });
  const evidenceHash = createHash("sha256")
    .update(JSON.stringify(withoutHash))
    .digest("hex");
  return { ...withoutHash, evidence_hash: evidenceHash };
}

async function safeEntries(directory) {
  const entries = await readdir(directory, { withFileTypes: true });
  return entries.filter((entry) => entry.isFile() && FILE_PATTERN.test(entry.name));
}

async function removeFile(path, errors, remove = unlink) {
  try {
    await remove(path);
    return true;
  } catch (error) {
    errors.push({ file: basename(path), error: String(error) });
    return false;
  }
}

export async function cleanupIdentityEvidence(directory, options = {}) {
  const now = options.now ?? Date.now();
  const retentionMs = options.retentionMs ?? DEFAULT_RETENTION_MS;
  const maxFiles = options.maxFiles ?? DEFAULT_MAX_FILES;
  const maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES;
  const remove = options.remove ?? unlink;
  const errors = [];
  const removed = [];

  await mkdir(directory, { recursive: true, mode: 0o700 });
  await chmod(directory, 0o700);

  const directoryEntries = await readdir(directory, { withFileTypes: true });
  for (const entry of directoryEntries) {
    if (entry.isFile() && entry.name.startsWith(".partial-")) {
      if (await removeFile(join(directory, entry.name), errors, remove)) removed.push(entry.name);
    }
  }

  const retained = [];
  for (const entry of await safeEntries(directory)) {
    const path = join(directory, entry.name);
    try {
      const fileStat = await stat(path);
      const parsed = JSON.parse(await readFile(path, "utf8"));
      if (typeof parsed.evidence_hash !== "string") throw new Error("missing evidence_hash");
      if (now - Date.parse(parsed.captured_at) > retentionMs) {
        if (await removeFile(path, errors, remove)) removed.push(entry.name);
        continue;
      }
      retained.push({ name: entry.name, path, size: fileStat.size, capturedAt: Date.parse(parsed.captured_at) });
    } catch (error) {
      if (await removeFile(path, errors, remove)) removed.push(entry.name);
      errors.push({ file: entry.name, error: `corrupt evidence removed: ${String(error)}` });
    }
  }

  retained.sort((left, right) => left.capturedAt - right.capturedAt || left.name.localeCompare(right.name));
  let totalBytes = retained.reduce((sum, item) => sum + item.size, 0);
  while (retained.length > maxFiles || totalBytes > maxBytes) {
    const oldest = retained.shift();
    if (!oldest) break;
    if (await removeFile(oldest.path, errors, remove)) {
      removed.push(oldest.name);
      totalBytes -= oldest.size;
    } else {
      break;
    }
  }

  return { retained: retained.length, totalBytes, removed, errors };
}

export async function captureIdentityEvidence(directory, record, options = {}) {
  return queueFor(directory, async () => {
    let partialPath;
    try {
      const normalized = normalizedRecord(record);
      await mkdir(directory, { recursive: true, mode: 0o700 });
      await chmod(directory, 0o700);

      for (const entry of await safeEntries(directory)) {
        try {
          const existing = JSON.parse(await readFile(join(directory, entry.name), "utf8"));
          if (existing.evidence_hash === normalized.evidence_hash) {
            return { status: "DUPLICATE", evidenceHash: normalized.evidence_hash, file: entry.name };
          }
        } catch {
          // Cleanup below quarantines unreadable evidence; it is never used for a decision.
        }
      }

      const timestamp = normalized.captured_at.replace(/[:]/g, "-");
      const name = `evidence-${timestamp}-${normalized.evidence_hash.slice(0, 16)}.json`;
      const finalPath = join(directory, name);
      partialPath = join(directory, `.partial-${process.pid}-${normalized.evidence_hash.slice(0, 16)}`);
      const handle = await open(partialPath, "wx", 0o600);
      try {
        await handle.writeFile(`${JSON.stringify(normalized, null, 2)}\n`, "utf8");
        await handle.sync();
      } finally {
        await handle.close();
      }
      if (options.beforeRename) await options.beforeRename(partialPath, finalPath);
      await rename(partialPath, finalPath);
      partialPath = undefined;
      await chmod(finalPath, 0o600);
      const cleanup = await cleanupIdentityEvidence(directory, options);
      return { status: "CAPTURED", evidenceHash: normalized.evidence_hash, file: name, cleanup };
    } catch (error) {
      if (partialPath) await unlink(partialPath).catch(() => undefined);
      return { status: "FAILED", error: String(error) };
    }
  });
}

export async function summarizeIdentityEvidence(directory) {
  const summary = { files: 0, bytes: 0, triggers: {}, sources: {}, corrupt: 0 };
  try {
    for (const entry of await safeEntries(directory)) {
      try {
        const path = join(directory, entry.name);
        const [fileStat, parsed] = await Promise.all([
          stat(path),
          readFile(path, "utf8").then(JSON.parse),
        ]);
        summary.files += 1;
        summary.bytes += fileStat.size;
        summary.triggers[parsed.trigger_type] = (summary.triggers[parsed.trigger_type] ?? 0) + 1;
        summary.sources[parsed.source_id] = (summary.sources[parsed.source_id] ?? 0) + 1;
      } catch {
        summary.corrupt += 1;
      }
    }
  } catch (error) {
    if (error?.code !== "ENOENT") throw error;
  }
  return summary;
}
