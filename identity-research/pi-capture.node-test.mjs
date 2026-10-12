import assert from "node:assert/strict";
import { mkdtemp, readFile, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { captureReport, runCapture } from "./pi-capture.bundle.mjs";

const fixture = (path) => readFile(new URL(`../test/fixtures/sources/${path}`, import.meta.url), "utf8");
const answer = (body, contentType = "text/html; charset=utf-8") =>
  new Response(body, { status: 200, headers: { "content-type": contentType } });

test("official-shaped snapshots traverse analyzer, replay and bounded capture", async () => {
  const dataDir = await mkdtemp(join(tmpdir(), "identity-capture-runner-"));
  const tao = await fixture("taoyuan/normal.html");
  const cyi = await fixture("chiayi-city/normal.html");
  let round = 0;
  const now = () => new Date(round++ < 1 ? "2026-10-12T01:00:00Z" : "2026-10-12T01:05:00Z");
  const fetchImpl = async (input) => String(input).includes("Getfdcaselist")
    ? answer(cyi, "text/plain; charset=utf-8")
    : answer(round > 1 ? tao.replaceAll("車禍", "急病") : tao);
  const first = await runCapture({ dataDir, fetchImpl, now });
  assert.equal(first.results["taoyuan-fire"].outcome, "VALID_SNAPSHOT");
  assert.equal(first.results["chiayi-city-fire"].outcome, "VALID_SNAPSHOT");
  const second = await runCapture({ dataDir, fetchImpl, now });
  assert.equal(second.results["taoyuan-fire"].outcome, "VALID_SNAPSHOT");
  const report = await captureReport(dataDir);
  assert.equal(report.verdict, "IDENTITY_CAPTURE_ACTIVE");
  assert.ok(report.evidence.files > 0, JSON.stringify({ second, report }));
  assert.equal((await stat(dataDir)).mode & 0o077, 0);
});

test("TAO unverified empty never advances state or becomes valid empty", async () => {
  const dataDir = await mkdtemp(join(tmpdir(), "identity-capture-empty-"));
  const empty = await fixture("taoyuan/valid-empty.html");
  const result = await runCapture({ dataDir, targets: ["taoyuan-fire"],
    fetchImpl: async () => answer(empty), now: () => new Date("2026-10-12T01:00:00Z") });
  assert.deepEqual({ outcome: result.results["taoyuan-fire"].outcome,
    errorCode: result.results["taoyuan-fire"].errorCode,
    failureIsEmpty: result.results["taoyuan-fire"].failureIsEmpty },
  { outcome: "FAILED", errorCode: "UNEXPECTED_EMPTY", failureIsEmpty: false });
  const report = await captureReport(dataDir);
  assert.equal(report.stats["taoyuan-fire"].validSnapshots, 0);
  assert.equal(report.stats["taoyuan-fire"].failedSnapshots, 1);
});

test("transport failure is counted but never mislabeled as schema drift or empty", async () => {
  const dataDir = await mkdtemp(join(tmpdir(), "identity-capture-failure-"));
  const result = await runCapture({ dataDir, targets: ["taoyuan-fire"],
    fetchImpl: async () => new Response("down", { status: 503 }),
    now: () => new Date("2026-10-12T01:00:00Z") });
  assert.equal(result.results["taoyuan-fire"].errorCode, "HTTP_FAILURE_503");
  assert.equal(result.results["taoyuan-fire"].failureIsEmpty, false);
  assert.equal(result.results["taoyuan-fire"].capture, null);
  assert.equal((await captureReport(dataDir)).evidence.files, 0);
});

test("a continuous identical drift captures once and is suppressed until recovery", async () => {
  const dataDir = await mkdtemp(join(tmpdir(), "identity-capture-repeat-"));
  let minute = 0;
  const options = { dataDir, targets: ["taoyuan-fire"],
    fetchImpl: async () => answer("<html>contract changed</html>"),
    now: () => new Date(`2026-10-12T01:0${minute++}:00Z`) };
  const first = await runCapture(options);
  const second = await runCapture(options);
  assert.equal(first.results["taoyuan-fire"].capture.status, "CAPTURED");
  assert.equal(second.results["taoyuan-fire"].capture.status, "SUPPRESSED_REPEATED_FAILURE");
  assert.equal((await captureReport(dataDir)).evidence.files, 1);
});
