import assert from "node:assert/strict";
import { chmod, mkdir, readFile, readdir, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  captureIdentityEvidence,
  cleanupIdentityEvidence,
  summarizeIdentityEvidence,
} from "./capture.mjs";

function record(overrides = {}) {
  return {
    source_id: "taoyuan-fire",
    provenance: "SYNTHETIC_TEST_FIXTURE",
    captured_at: "2026-10-12T01:02:03.000Z",
    trigger_type: "CASE_TYPE_MUTATION",
    snapshot_before_id: "before-1",
    snapshot_after_id: "after-1",
    schema_fingerprint: "schema-v1",
    row_count_before: 4,
    row_count_after: 4,
    candidate_count: 1,
    changed_fields: ["case_type"],
    research_classification: "POSSIBLE_REVISION",
    evidence: { accepted_at: "2026-10-12T09:00:00+08:00", before: "其他", after: "車禍" },
    ...overrides,
  };
}

async function temporaryDirectory(name) {
  const directory = join(tmpdir(), `tccfd-${name}-${process.pid}-${Date.now()}-${Math.random()}`);
  await mkdir(directory, { recursive: true });
  return directory;
}

// Keep fixture retention independent of the machine's current date.
const TEST_NOW = Date.parse("2026-10-12T01:03:00.000Z");
function captureEvidence(directory, item, options = {}) {
  return captureIdentityEvidence(directory, item, { now: TEST_NOW, ...options });
}

test("captures bounded evidence with private permissions", async () => {
  const directory = await temporaryDirectory("capture");
  const result = await captureEvidence(directory, record());
  assert.equal(result.status, "CAPTURED");
  assert.equal((await stat(directory)).mode & 0o777, 0o700);
  assert.equal((await stat(join(directory, result.file))).mode & 0o777, 0o600);
  const saved = JSON.parse(await readFile(join(directory, result.file), "utf8"));
  assert.equal(saved.evidence_hash, result.evidenceHash);
  assert.equal(saved.evidence.before, "其他");
  assert.equal(saved.provenance, "SYNTHETIC_TEST_FIXTURE");
  assert.equal(saved.version, 2);
});

test("deduplicates identical evidence and serializes concurrent captures", async () => {
  const directory = await temporaryDirectory("duplicate");
  const results = await Promise.all(Array.from({ length: 8 }, () => captureEvidence(directory, record())));
  assert.equal(results.filter((item) => item.status === "CAPTURED").length, 1);
  assert.equal(results.filter((item) => item.status === "DUPLICATE").length, 7);
  assert.equal((await summarizeIdentityEvidence(directory)).files, 1);
});

test("rejects secrets and raw response bodies without leaving a partial file", async () => {
  const directory = await temporaryDirectory("unsafe");
  const result = await captureEvidence(directory, record({ evidence: { authorization: "secret" } }));
  assert.equal(result.status, "FAILED");
  assert.match(result.error, /unsafe diagnostic field/);
  assert.deepEqual(await readdir(directory).catch(() => []), []);
});

test("rejects missing or unknown provenance", async () => {
  const directory = await temporaryDirectory("provenance");
  const missing = { ...record() };
  delete missing.provenance;
  assert.equal((await captureEvidence(directory, missing)).status, "FAILED");
  assert.equal((await captureEvidence(directory, record({ provenance: "ASSUMED" }))).status, "FAILED");
});

test("removes expired, corrupt and partial evidence", async () => {
  const directory = await temporaryDirectory("cleanup");
  const old = await captureEvidence(directory, record({ captured_at: "2026-09-01T00:00:00.000Z" }), {
    now: Date.parse("2026-09-01T00:00:00.000Z"),
  });
  assert.equal(old.status, "CAPTURED");
  await writeFile(join(directory, "evidence-2026-10-12T00-00-00.000Z-aaaaaaaaaaaaaaaa.json"), "not-json", { mode: 0o600 });
  await writeFile(join(directory, ".partial-abandoned"), "partial", { mode: 0o600 });
  const result = await cleanupIdentityEvidence(directory, { now: Date.parse("2026-10-12T00:00:00.000Z") });
  assert.equal(result.retained, 0);
  assert.ok(result.removed.includes(old.file));
  assert.equal((await readdir(directory)).length, 0);
});

test("enforces file count and byte limits oldest-first", async () => {
  const directory = await temporaryDirectory("limits");
  for (let index = 0; index < 4; index += 1) {
    const result = await captureEvidence(directory, record({
      captured_at: `2026-10-12T01:02:0${index}.000Z`,
      snapshot_after_id: `after-${index}`,
    }), { maxFiles: 2, maxBytes: 1_000_000 });
    assert.equal(result.status, "CAPTURED");
  }
  const summary = await summarizeIdentityEvidence(directory);
  assert.equal(summary.files, 2);
});

test("restart-safe summaries do not rely on process memory", async () => {
  const directory = await temporaryDirectory("restart");
  await captureEvidence(directory, record());
  const first = await summarizeIdentityEvidence(directory);
  const second = await summarizeIdentityEvidence(directory);
  assert.deepEqual(second, first);
  assert.equal(second.triggers.CASE_TYPE_MUTATION, 1);
});

test("capture failures are isolated and do not overwrite prior evidence", async () => {
  const directory = await temporaryDirectory("failure");
  const first = await captureEvidence(directory, record());
  assert.equal(first.status, "CAPTURED");
  await chmod(directory, 0o500);
  const invalid = await captureEvidence(directory, record({ trigger_type: "NOT_ALLOWED" }));
  assert.equal(invalid.status, "FAILED");
  await chmod(directory, 0o700);
  assert.equal((await summarizeIdentityEvidence(directory)).files, 1);
});

test("an interrupted atomic write removes its partial file", async () => {
  const directory = await temporaryDirectory("partial-write");
  const result = await captureEvidence(directory, record(), {
    beforeRename: async () => { throw new Error("simulated interruption"); },
  });
  assert.equal(result.status, "FAILED");
  assert.match(result.error, /simulated interruption/);
  assert.deepEqual(await readdir(directory), []);
});

test("cleanup failures are reported and retained rather than hidden", async () => {
  const directory = await temporaryDirectory("cleanup-failure");
  const captured = await captureEvidence(directory, record(), {
    now: Date.parse("2026-10-12T01:02:03.000Z"),
  });
  assert.equal(captured.status, "CAPTURED");
  const result = await cleanupIdentityEvidence(directory, {
    now: Date.parse("2026-12-12T01:02:03.000Z"),
    remove: async () => { throw new Error("simulated unlink failure"); },
  });
  assert.equal(result.retained, 0);
  assert.equal(result.removed.length, 0);
  assert.equal(result.errors.length, 1);
  assert.match(result.errors[0].error, /simulated unlink failure/);
  assert.equal((await summarizeIdentityEvidence(directory)).files, 1);
});
