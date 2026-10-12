import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { candidate, collisionGroups, diagnoseSnapshot, parsePingtungDiagnosticHtml } from "./core.mjs";
import { observe, report } from "./pi-observer.mjs";

const fixture = (name) => readFile(new URL(`../test/fixtures/sources/pingtung/${name}.html`, import.meta.url), "utf8");
const response = (html, status = 200, contentType = "text/html; charset=utf-8") =>
  new Response(html, { status, headers: { "content-type": contentType } });
const when = (day, minute = 0) => () => new Date(`2026-10-${String(day).padStart(2, "0")}T12:${String(minute).padStart(2, "0")}:00Z`);
const withStore = async (run) => {
  const dataDir = await mkdtemp(join(tmpdir(), "pif-observer-test-"));
  try { return await run(dataDir); }
  finally { await rm(dataDir, { recursive: true, force: true }); }
};

test("diagnostic parser preserves the official five fields and rejects a C4 collision", async () => {
  const normal = parsePingtungDiagnosticHtml(await fixture("normal"));
  assert.equal(normal.rows.length, 1);
  assert.deepEqual(normal.schema.headers, ["案類", "發生地點", "派遣分隊", "執行狀況", "受理時間"]);
  assert.equal(normal.rows[0].acceptedMinute, "2026/10/01 19:08");
  assert.equal(normal.rows[0].caseType, ""); // No case-type field exists on the official page.
  const collision = parsePingtungDiagnosticHtml(await fixture("same-minute-collision"));
  assert.equal(candidate(collision.rows[0], 4), candidate(collision.rows[1], 4));
  assert.notEqual(candidate(collision.rows[0], 5), candidate(collision.rows[1], 5));
  assert.equal(collisionGroups(collision.rows, 4).size, 1);
  assert.equal(collisionGroups(collision.rows, 5).size, 0);
  assert.equal(collision.officialIdCandidates.length, 0);
  assert.equal(collision.secondPrecisionCandidates, false);
});

test("diagnostic diffs status, dispatch, reordering and disappearance without case events", async () => {
  const original = (await fixture("same-minute-collision"))
    .replace("<td>屏東縣屏東市中正路</td><td>長治分隊", "<td>屏東縣屏東市中華路</td><td>長治分隊");
  const first = parsePingtungDiagnosticHtml(original);
  const changed = parsePingtungDiagnosticHtml(original
    .replace("屏東分隊</td><td>已出動", "屏東分隊、長治分隊</td><td>已到達"));
  const diff = diagnoseSnapshot(first, changed);
  assert.ok(diff.some((signal) => signal.kind === "DIAG_STATUS_CHANGED"));
  assert.ok(diff.some((signal) => signal.kind === "DIAG_DISPATCH_CHANGED"));
  const onlySecond = parsePingtungDiagnosticHtml(original.replace(/<tbody><tr>[\s\S]*?<\/tr>/u, "<tbody>"));
  const disappeared = diagnoseSnapshot(first, onlySecond);
  assert.ok(disappeared.some((signal) => signal.kind === "DIAG_DISAPPEARED"));
  const reorderedHtml = original.replace(/<tbody>(<tr>[\s\S]*?<\/tr>)(<tr>[\s\S]*?<\/tr>)<\/tbody>/u,
    "<tbody>$2$1</tbody>");
  const reordered = diagnoseSnapshot(first, parsePingtungDiagnosticHtml(reorderedHtml));
  assert.equal(reordered.filter((signal) => signal.kind === "DIAG_ROW_REORDERED").length, 2);
  const moved = parsePingtungDiagnosticHtml((await fixture("normal"))
    .replace("屏東縣屏東市中正路", "屏東縣屏東市中華路"));
  assert.ok(diagnoseSnapshot(parsePingtungDiagnosticHtml(await fixture("normal")), moved)
    .some((signal) => signal.kind === "LOCATION_MUTATION_CANDIDATE"));
});

test("hidden identifier, seconds and schema changes are diagnostic triggers only", async () => {
  const html = await fixture("normal");
  const first = parsePingtungDiagnosticHtml(html);
  const changed = parsePingtungDiagnosticHtml(html.replace("<tbody><tr>",
    '<tbody><tr data-case-id="public-123" data-exact-time="2026/10/01 19:08:45">'));
  const signals = diagnoseSnapshot(first, changed);
  assert.ok(signals.some((signal) => signal.kind === "PIF_OFFICIAL_ID_CANDIDATE"));
  assert.ok(signals.some((signal) => signal.kind === "PIF_SECOND_PRECISION_CANDIDATE"));
  assert.ok(signals.some((signal) => signal.kind === "PIF_SCHEMA_CHANGED"));
  assert.throws(() => parsePingtungDiagnosticHtml(html.replace("&#x6848;&#x985E;", "未知欄位")), /SCHEMA_DRIFT/);
});

test("schema row failures preserve only a sanitized structural fingerprint", async () => {
  const html = await fixture("normal");
  let error;
  try { parsePingtungDiagnosticHtml(html.replace("2026/10/01 19:08", "unexpected timestamp")); }
  catch (caught) { error = caught; }
  assert.equal(error.code, "SCHEMA_DRIFT_ROW_1");
  assert.deepEqual(error.safeDetails, { row_index: 1, cell_count: 5, empty_cell_indexes: [],
    timestamp_shape: "unexpected timestamp", row_attribute_names: [], cell_attribute_names: [] });
  assert.equal(JSON.stringify(error.safeDetails).includes("中正路"), false);
});

test("Pi observer stores only diagnostic snapshots; failures and unverified empty never become disappearances", async () => {
  await withStore(async (dataDir) => {
    const html = await fixture("normal");
    const empty = await fixture("unverified-empty");
    assert.deepEqual(await observe({ dataDir, fetchImpl: async () => response(html), now: when(1) }),
      { outcome: "VALID_RESPONSE", error_code: null, rows: 1, signals: 0 });
    assert.deepEqual(await observe({ dataDir, fetchImpl: async () => response(html), now: when(1) }),
      { skipped: "DUPLICATE_MINUTE" });
    await observe({ dataDir, fetchImpl: async () => response("upstream failed", 503), now: when(1, 1) });
    await observe({ dataDir, fetchImpl: async () => response(empty), now: when(1, 2) });
    await observe({ dataDir, fetchImpl: async () => response(html), now: when(1, 3) });
    const result = await report(dataDir);
    assert.equal(result.observations, 4);
    assert.equal(result.successful, 2);
    assert.equal(result.failures.HTTP_FAILURE_503, 1);
    assert.equal(result.failures.EMPTY_UNVERIFIED, 1);
    assert.equal(result.disappearances, 0);
    assert.equal(result.reappearances, 0);
    assert.equal(result.verdict, "PIF_IDENTITY_STILL_BLOCKED");
    const saved = await readFile(join(dataDir, "observations-2026-10-01.jsonl"), "utf8");
    assert.ok(saved.includes("rowHtml"));
    assert.equal(saved.includes("case_events"), false);
    assert.equal((await stat(join(dataDir, "state.json"))).mode & 0o077, 0);
  });
});

test("C4 collision is pinned, C5 is diagnostic only, and daily retention is bounded", async () => {
  await withStore(async (dataDir) => {
    const collision = await fixture("same-minute-collision");
    await observe({ dataDir, fetchImpl: async () => response(collision), now: when(1) });
    const first = await report(dataDir);
    assert.equal(first.collision_groups.C4, 1);
    assert.equal(first.collision_groups.C5, 0);
    assert.equal(first.verdict, "PIF_COMPOSITE_REJECTED");
    const state = JSON.parse(await readFile(join(dataDir, "state.json"), "utf8"));
    assert.equal(state.previous, null);
    assert.ok(Object.values(state.pinned).some((entry) => entry.kind === "DIAG_COLLISION"));
    await observe({ dataDir, fetchImpl: async () => response(await fixture("normal")), now: when(25) });
    assert.deepEqual((await readdir(dataDir)).filter((name) => name.startsWith("observations-")),
      ["observations-2026-10-25.jsonl"]);
  });
});

test("disappearance and later reappearance remain diagnostic-only labels", async () => {
  await withStore(async (dataDir) => {
    const original = await fixture("normal");
    const different = original.replace("2026/10/01 19:08", "2026/10/01 19:09");
    await observe({ dataDir, fetchImpl: async () => response(original), now: when(1) });
    await observe({ dataDir, fetchImpl: async () => response(different), now: when(1, 1) });
    await observe({ dataDir, fetchImpl: async () => response(original), now: when(1, 2) });
    const result = await report(dataDir);
    assert.equal(result.disappearances, 2);
    assert.equal(result.reappearances, 1);
    assert.equal(result.verdict, "PIF_IDENTITY_STILL_BLOCKED");
  });
});
