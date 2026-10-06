import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { observe, report } from "./pi-observer.mjs";

const row = (overrides = {}) => ({ inTime: "2026-10-06 12:00:01", dpKdid: "A",
  csKindName: "緊急救護", csCodeName: "急病", caseStatus: "已派遣", csPlaceFuzzy: "中山區",
  fuzzyAble: "Y", fuzzyX: 300000, fuzzyY: 2770000, ...overrides });
const answer = (rows, extra = {}) => new Response(JSON.stringify({ total: rows.length, rows, ...extra }),
  { status: 200, headers: { "content-type": "application/json" } });
const when = (minute) => () => new Date(`2026-10-06T12:${String(minute).padStart(2, "0")}:00Z`);

test("Pi observer stores only diagnostic snapshots and reports lifecycle evidence", async () => {
  const dataDir = await mkdtemp(join(tmpdir(), "tpe-observer-test-"));
  try {
    const first = [row(), row({ dpKdid: "B", caseStatus: "已派遣" })];
    assert.deepEqual(await observe({ dataDir, fetchImpl: async () => answer(first), now: when(0) }),
      { outcome: "VALID_RESPONSE", error_code: null, rows: 2, signals: 4 });
    assert.deepEqual(await observe({ dataDir, fetchImpl: async () => answer(first), now: when(0) }),
      { skipped: "DUPLICATE_MINUTE" });
    await observe({ dataDir, fetchImpl: async () => answer([row({ caseStatus: "已出勤" })]), now: when(1) });
    await observe({ dataDir, fetchImpl: async () => answer([row({ dpKdid: "B" })]), now: when(2) });
    await observe({ dataDir, fetchImpl: async () => answer(first), now: when(3) });
    const result = await report(dataDir);
    assert.equal(result.observations, 4);
    assert.equal(result.successful, 4);
    assert.equal(result.row_instances, 6);
    assert.equal(result.distinct_c4, 2);
    assert.ok(result.same_second_pairs > 0);
    assert.ok(result.status_transitions > 0);
    assert.ok(result.disappearances > 0);
    assert.ok(result.reappearances > 0);
    assert.equal(result.verdict, "TPE_IDENTITY_STILL_BLOCKED");
    const stored = await readFile(join(dataDir, "observations-2026-10-06.jsonl"), "utf8");
    assert.ok(stored.includes("csPlaceFuzzy"));
    assert.equal(stored.includes("case_events"), false);
  } finally { await rm(dataDir, { recursive: true, force: true }); }
});

test("transport and schema failures never become empty or diagnostic disappearances", async () => {
  const dataDir = await mkdtemp(join(tmpdir(), "tpe-observer-test-"));
  try {
    await observe({ dataDir, fetchImpl: async () => answer([row()]), now: when(0) });
    await observe({ dataDir, fetchImpl: async () => new Response("unavailable", { status: 503 }), now: when(1) });
    await observe({ dataDir, fetchImpl: async () => new Response("<html>error</html>",
      { status: 200, headers: { "content-type": "text/html" } }), now: when(2) });
    await observe({ dataDir, fetchImpl: async () => answer([row()], { total: 2 }), now: when(3) });
    await observe({ dataDir, fetchImpl: async () => answer([row()]), now: when(4) });
    const result = await report(dataDir);
    assert.equal(result.successful, 2);
    assert.equal(result.failures.HTTP_FAILURE_503, 1);
    assert.equal(result.failures.CONTENT_TYPE_DRIFT, 1);
    assert.equal(result.failures.CONTRACT_CHANGED, 1);
    assert.equal(result.disappearances, 0);
    assert.equal(result.reappearances, 0);
    assert.equal(result.completeness_changes, 1);
  } finally { await rm(dataDir, { recursive: true, force: true }); }
});

test("same C4 in one snapshot rejects composite candidate immediately", async () => {
  const dataDir = await mkdtemp(join(tmpdir(), "tpe-observer-test-"));
  try {
    await observe({ dataDir, fetchImpl: async () => answer([row(), row({ caseStatus: "已出勤" })]),
      now: when(0) });
    const result = await report(dataDir);
    assert.equal(result.collision_groups.C4, 1);
    assert.equal(result.verdict, "TPE_COMPOSITE_REJECTED");
    const state = JSON.parse(await readFile(join(dataDir, "state.json"), "utf8"));
    assert.equal(state.previous, null);
    assert.equal(Object.values(state.pinned)[0].kind, "DIAG_COLLISION");
  } finally { await rm(dataDir, { recursive: true, force: true }); }
});
