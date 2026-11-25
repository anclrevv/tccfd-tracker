import { afterEach, describe, expect, it, vi } from "vitest";
import { env } from "cloudflare:workers";
import worker from "./authorized-worker";
import { getConfig } from "../src/config";
import { runCrawler } from "../src/crawler/run";
import { sourceDefinition } from "../src/sources/registry";
import { parseTaipeiJson, taipeiAdapter } from "../src/sources/adapters/taipei";
import { canonicalSignature, COLLECTOR_OBSERVATION_PATH, sha256Hex, signCollectorRequest } from "../src/collector/protocol";
import collisionEvidence from "./fixtures/research/taipei-c4-collision.json";

const BASE = "https://local.example";
const SECRET = "9a".repeat(32);

afterEach(() => vi.restoreAllMocks());

function taipeiRow(overrides: Record<string, unknown> = {}) {
  return { inTime: "2026-10-19 10:08:00", dpKdid: "A", csKindName: "緊急救護", csCodeName: "",
    caseStatus: "執行中", csPlaceFuzzy: "中山區", fuzzyAble: "Y", fuzzyX: 300000, fuzzyY: 2770000, ...overrides };
}

async function signedRequest(bodyText: string, fetchedAt: string): Promise<Request> {
  const bodyHash = await sha256Hex(new TextEncoder().encode(bodyText));
  const timestamp = new Date().toISOString(); const nonce = crypto.randomUUID();
  const payload = JSON.stringify({ protocol_version: 1, collector_id: "pi-taipei-test", source_id: "taipei-fire",
    fetched_at: fetchedAt, http_status: 200, content_type: "application/json; charset=utf-8", body_encoding: "utf-8",
    body: bodyText, body_sha256: bodyHash, final_url: "https://service119.tfd.gov.tw/service119/citizenCase/caseList", fetch_duration_ms: 80 });
  return new Request(BASE + COLLECTOR_OBSERVATION_PATH, { method: "POST", body: payload,
    headers: { "Content-Type": "application/json", "X-Collector-ID": "pi-taipei-test", "X-Collector-Timestamp": timestamp,
      "X-Collector-Nonce": nonce, "X-Collector-Content-SHA256": await sha256Hex(new TextEncoder().encode(payload)),
      "X-Collector-Signature": await signCollectorRequest(SECRET, canonicalSignature("POST", COLLECTOR_OBSERVATION_PATH,
        timestamp, nonce, await sha256Hex(new TextEncoder().encode(payload)))) } });
}

function stagingEnv(): Env {
  return { ...env, DB: env.DB, COLLECTOR_ENABLED: "true", COLLECTOR_SOURCE_IDS: "taipei-fire",
    INGEST_SOURCE_IDS: "taichung-fire,taipei-fire", PUBLIC_SOURCE_IDS: "taichung-fire,taipei-fire",
    COLLECTOR_CREDENTIALS: JSON.stringify({ "pi-taipei-test": { secret: SECRET, allowed_sources: ["taipei-fire"] } }),
    TELEGRAM_ENABLED: "false" } as unknown as Env;
}

describe("generic LIVE_UNRESOLVED case pipeline", () => {
  it("archives complete changed listings, preserves collisions, and never invents per-case history", async () => {
    const configured = stagingEnv();
    const base = Date.now() - 20_000;
    const at = (offset: number) => new Date(base + offset).toISOString();
    const duplicateBody = JSON.stringify({ total: 2, rows: [taipeiRow(), taipeiRow()] });
    const first = await worker.fetch(await signedRequest(duplicateBody, at(0)), configured);
    expect(first.status).toBe(200);
    const unchanged = await worker.fetch(await signedRequest(duplicateBody, at(1_000)), configured);
    expect(unchanged.status).toBe(200);
    expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM live_case_snapshot_history WHERE source_id='taipei-fire'").first())
      .toMatchObject({ n: 2 });
    expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM live_case_snapshot_contents WHERE source_id='taipei-fire'").first())
      .toMatchObject({ n: 1 });
    const changedBody = JSON.stringify({ total: 1, rows: [taipeiRow({ caseStatus: "到達現場" })] });
    expect((await worker.fetch(await signedRequest(changedBody, at(2_000)), configured)).status).toBe(200);
    // Returning to the original listing is a new change point, not a duplicate of version 1.
    expect((await worker.fetch(await signedRequest(duplicateBody, at(3_000)), configured)).status).toBe(200);
    expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM live_case_snapshot_history WHERE source_id='taipei-fire'").first())
      .toMatchObject({ n: 4 });
    expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM live_case_snapshot_contents WHERE source_id='taipei-fire'").first())
      .toMatchObject({ n: 2 });
    expect((await worker.fetch(await signedRequest(changedBody, at(-1_000)), configured)).status).toBe(409);
    expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM live_case_snapshot_history WHERE source_id='taipei-fire'").first())
      .toMatchObject({ n: 4 });

    const day = new Date(base + 8 * 60 * 60 * 1_000).toISOString().slice(0, 10);
    const listing = await worker.fetch(new Request(BASE + "/api/v1/cases/live-history?source_id=taipei-fire&date=" + day), configured);
    expect(listing.status).toBe(200);
    const versions = await listing.json() as { data: Array<{ snapshot_version: string; row_count: number }> };
    expect(versions.data.map((item) => item.row_count)).toEqual([2, 1, 2, 2]);
    const oldestVersion = versions.data[3]!.snapshot_version;
    for (const [precision, expected] of [["DISTRICT", "中山區"], ["ROAD", "中山區"]] as const) {
      const response = await worker.fetch(new Request(BASE + "/api/v1/cases/live-history/" + oldestVersion + "?source_id=taipei-fire"),
        { ...configured, PUBLIC_LOCATION_PRECISION: precision } as unknown as Env);
      expect(response.status).toBe(200);
      const body = await response.json() as { data: Array<Record<string, unknown>>; meta: Record<string, unknown> };
      expect(body.data).toHaveLength(2);
      expect(body.data[0]?.location).toBe(expected);
      expect(body.data[0]?.id).not.toBe(body.data[1]?.id);
      expect(body.data[0]?.history_available).toBe(false);
      expect(body.meta.permanent_case_identity).toBe(false);
    }
    expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM cases WHERE source_id='taipei-fire'").first()).toMatchObject({ n: 0 });
    expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM case_events").first()).toMatchObject({ n: 0 });
    expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM notification_outbox").first()).toMatchObject({ n: 0 });
    expect((await worker.fetch(new Request(BASE + "/api/v1/cases/live-history?source_id=chiayi-city-fire&date=" + day), configured)).status).toBe(404);
  });

  it("filters historical public locations at read time and rejects corrupt archived rows", async () => {
    const configured = stagingEnv();
    const rawAddress = "臺北市中山區南京東路三段123號";
    const body = JSON.stringify({ total: 1, rows: [taipeiRow({ csPlaceFuzzy: rawAddress })] });
    expect((await worker.fetch(await signedRequest(body, new Date(Date.now() - 1_000).toISOString()), configured)).status).toBe(200);
    const version = await env.DB.prepare("SELECT snapshot_version FROM live_case_snapshot_history WHERE source_id='taipei-fire'")
      .first<{ snapshot_version: string }>();
    expect(version).toBeTruthy();
    const url = BASE + "/api/v1/cases/live-history/" + version!.snapshot_version + "?source_id=taipei-fire";
    const publicResponse = await worker.fetch(new Request(url), { ...configured, PUBLIC_LOCATION_PRECISION: "ROAD" } as unknown as Env);
    expect(publicResponse.status).toBe(200);
    const publicBody = JSON.stringify(await publicResponse.json());
    expect(publicBody).toContain("南京東路三段");
    expect(publicBody).not.toContain("123號");
    await env.DB.prepare("UPDATE live_case_snapshot_contents SET validated_rows_json='[]' WHERE source_id='taipei-fire'").run();
    expect((await worker.fetch(new Request(url), configured)).status).toBe(503);
  });

  it("does not archive Shadow observations for later accidental public exposure", async () => {
    const shadow = { ...stagingEnv(), PUBLIC_SOURCE_IDS: "taichung-fire" } as unknown as Env;
    const body = JSON.stringify({ total: 1, rows: [taipeiRow()] });
    expect((await worker.fetch(await signedRequest(body, new Date(Date.now() - 2_000).toISOString()), shadow)).status).toBe(200);
    expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM live_case_snapshot_history WHERE source_id='taipei-fire'").first())
      .toEqual({ n: 0 });
    expect((await worker.fetch(new Request(BASE + "/api/v1/cases/live-history?source_id=taipei-fire&date=2026-10-20"), shadow)).status).toBe(404);
  });
  it("applies public location precision to unresolved live rows before API delivery", async () => {
    const fuzzyPlace = "臺北市中山區南京東路三段123號";
    const officialBody = JSON.stringify({ total: 1, rows: [taipeiRow({ csPlaceFuzzy: fuzzyPlace })] });
    const accepted = await worker.fetch(await signedRequest(officialBody, new Date(Date.now() - 5_000).toISOString()), stagingEnv());
    expect(accepted.status).toBe(200);
    for (const [precision, expected] of [
      ["DISTRICT", "中山區"],
      ["ROAD", "臺北市中山區南京東路三段"],
      ["FULL", fuzzyPlace],
    ] as const) {
      const response = await worker.fetch(new Request(BASE + "/api/v1/cases?source_id=taipei-fire"),
        { ...stagingEnv(), PUBLIC_LOCATION_PRECISION: precision } as unknown as Env);
      expect(response.status).toBe(200);
      const payload = await response.json() as { data: Array<Record<string, unknown>> };
      expect(payload.data[0]).toMatchObject({ location: expected,
        coordinates: { latitude: 25.0644, longitude: 121.5335 }, coordinate_precision: "DISTRICT",
        coordinate_origin: "OFFICIAL_DISTRICT_CENTER", map_location_note: "行政區代表點，非案件發生位置" });
      if (precision !== "FULL") expect(JSON.stringify(payload)).not.toContain("123號");
    }
  });

  it("routes the direct crawler through the same latest-only snapshot path without reconciliation", async () => {
    const source = sourceDefinition("taipei-fire");
    const officialBody = JSON.stringify({ total: 2, rows: [taipeiRow(), taipeiRow()] });
    const parsed = parseTaipeiJson(officialBody, source);
    vi.spyOn(taipeiAdapter, "fetch").mockResolvedValue({ observations: parsed.observations, pageCount: 1,
      sourcePageCount: 1, listingComplete: true, httpStatus: 200, sourceLastModifiedRaw: null,
      responseLastModified: null, contentType: "application/json", etag: null,
      responseBytes: new TextEncoder().encode(officialBody).byteLength, headers: parsed.headers, paginationUrls: [] });
    const config = getConfig({ ...env, DB: env.DB, INGEST_SOURCE_IDS: "taipei-fire", PUBLIC_SOURCE_IDS: "taipei-fire",
      COLLECTOR_ENABLED: "false", COLLECTOR_SOURCE_IDS: "", TELEGRAM_ENABLED: "false" } as unknown as Env);
    const run = await runCrawler(env.DB, config, source, new Date());
    expect(run).toMatchObject({ outcome: "COMPLETED", rowCount: 2, newCases: 0, updatedCases: 0 });
    expect(await env.DB.prepare("SELECT row_count FROM live_case_snapshots WHERE source_id='taipei-fire'").first()).toMatchObject({ row_count: 2 });
    expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM cases WHERE source_id='taipei-fire'").first()).toMatchObject({ n: 0 });
  });

  it("preserves exact same-snapshot C4 collision rows through signed ingest and unified cases API", async () => {
    expect(collisionEvidence).toMatchObject({ sourceId: "taipei-fire", candidateCount: 2 });
    const configured = stagingEnv(); const now = Date.now();
    const body = JSON.stringify({ total: 2, rows: [taipeiRow(), taipeiRow()] });
    const firstObservedAt = new Date(now - 5_000).toISOString();
    const accepted = await worker.fetch(await signedRequest(body, firstObservedAt), configured);
    const acceptedBody = await accepted.json();
    const collectorError = await env.DB.prepare("SELECT error_type FROM collector_observations WHERE source_id='taipei-fire' ORDER BY received_at DESC LIMIT 1").first();
    expect(accepted.status, JSON.stringify({ acceptedBody, collectorError })).toBe(200);
    expect(acceptedBody).toMatchObject({ accepted: true, reconciled: false, record_kind: "LIVE_UNRESOLVED", row_count: 2 });
    expect(await env.DB.prepare("SELECT row_count FROM live_case_snapshots WHERE source_id='taipei-fire'").first())
      .toMatchObject({ row_count: 2 });
    expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM cases WHERE source_id='taipei-fire'").first()).toMatchObject({ n: 0 });
    expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM case_events WHERE case_id IN (SELECT id FROM cases WHERE source_id='taipei-fire')").first()).toMatchObject({ n: 0 });
    expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM notification_outbox").first()).toMatchObject({ n: 0 });

    await env.DB.prepare(`INSERT INTO cases (id,source_key,accepted_at,case_class,case_type,district,location_raw,
      location_normalized,dispatch_units_json,raw_status,normalized_status,first_seen_at,last_seen_at,created_at,updated_at)
      VALUES ('tracked-test','tracked-key','2026-10-19T02:09:00.000Z','緊急救護','急病','西區','西區','西區','[]',
      '已派遣','DISPATCHED','2026-10-19T02:09:00.000Z','2026-10-19T02:09:00.000Z','2026-10-19T02:09:00.000Z','2026-10-19T02:09:00.000Z')`).run();
    const nationwideFirst = await worker.fetch(new Request(BASE + "/api/v1/cases?listing_state=ACTIVE&limit=1"), configured);
    const nationwidePage = await nationwideFirst.json() as { data: Array<Record<string, unknown>>; next_cursor: string };
    expect(nationwidePage.data[0]).toMatchObject({ record_kind: "TRACKED", id: "tracked-test" });
    const nationwideSecond = await worker.fetch(new Request(BASE + "/api/v1/cases?listing_state=ACTIVE&limit=1&cursor=" + encodeURIComponent(nationwidePage.next_cursor)), configured);
    expect(await nationwideSecond.json()).toMatchObject({ data: [expect.objectContaining({ record_kind: "LIVE_UNRESOLVED", source_id: "taipei-fire" })] });

    const firstPage = await worker.fetch(new Request(BASE + "/api/v1/cases?source_id=taipei-fire&listing_state=ACTIVE&limit=1"), configured);
    expect(firstPage.status).toBe(200);
    expect(firstPage.headers.get("Cache-Control")).toBe("no-store");
    const first = await firstPage.json() as { data: Array<Record<string, unknown>>; next_cursor: string; meta: { live_unresolved_total: number } };
    expect(first.data).toHaveLength(1);
    expect(first.meta.live_unresolved_total).toBe(2);
    expect(first.data[0]).toMatchObject({ record_kind: "LIVE_UNRESOLVED", identity_state: "UNRESOLVED",
      coordinates: { latitude: 25.0644, longitude: 121.5335 }, coordinate_precision: "DISTRICT", history_available: false });
    expect(first.data[0]?.id).toContain(first.data[0]?.snapshot_version);
    expect(first.next_cursor).toBeTruthy();
    const secondPage = await worker.fetch(new Request(BASE + "/api/v1/cases?source_id=taipei-fire&listing_state=ACTIVE&limit=1&cursor=" + encodeURIComponent(first.next_cursor)), configured);
    const second = await secondPage.json() as { data: Array<Record<string, unknown>> };
    expect(secondPage.status).toBe(200);
    expect(second.data).toHaveLength(1);
    expect(second.data[0]?.id).not.toBe(first.data[0]?.id);
    expect(second.data[0]).toMatchObject({ record_kind: "LIVE_UNRESOLVED", case_class: "緊急救護", case_type: null, location: "中山區" });

    const secondSnapshotBody = JSON.stringify({ total: 1, rows: [taipeiRow({ caseStatus: "到達現場" })] });
    const later = new Date(now - 4_000).toISOString();
    expect((await worker.fetch(await signedRequest(secondSnapshotBody, later), configured)).status).toBe(200);
    expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM cases WHERE source_id='taipei-fire'").first()).toMatchObject({ n: 0 });
    expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM case_events").first()).toMatchObject({ n: 0 });
    const invalidated = await worker.fetch(new Request(BASE + "/api/v1/cases?source_id=taipei-fire&listing_state=ACTIVE&limit=1&cursor=" + encodeURIComponent(first.next_cursor)), configured);
    expect(invalidated.status).toBe(409);
    expect(await invalidated.json()).toMatchObject({ error: { code: "SNAPSHOT_CHANGED" } });

    const unavailable = await worker.fetch(new Request(BASE + "/api/v1/cases/" + encodeURIComponent(String(first.data[0]?.id))), configured);
    expect(unavailable.status).toBe(404);
    const events = await worker.fetch(new Request(BASE + "/api/v1/cases/" + encodeURIComponent(String(first.data[0]?.id)) + "/events"), configured);
    expect(events.status).toBe(404);
    const summary = await worker.fetch(new Request(BASE + "/api/v1/stats/summary?source_id=taipei-fire"), configured);
    expect(await summary.json()).toMatchObject({ data: { active: 0, today_total: 0 } });
    const analytics = await worker.fetch(new Request(BASE + "/api/v1/stats/analytics?source_id=taipei-fire&days=7"), configured);
    expect(await analytics.json()).toMatchObject({ data: { total: 0, reliability: { total_runs: 0 } } });
    await env.DB.prepare("UPDATE live_case_snapshots SET expires_at=? WHERE source_id='taipei-fire'")
      .bind(new Date(Date.now() - 1_000).toISOString()).run();
    const expired = await worker.fetch(new Request(BASE + "/api/v1/cases?source_id=taipei-fire&listing_state=ACTIVE"), configured);
    expect(await expired.json()).toMatchObject({ data: [], meta: { live_unresolved_total: 0 } });
  });

  it("fails closed for Taipei's unverified empty listing and rejects out-of-order snapshots", async () => {
    const configured = stagingEnv(); const timestamp = new Date(Date.now() - 5_000).toISOString();
    const empty = JSON.stringify({ total: 0, rows: [] });
    const emptyResponse = await worker.fetch(await signedRequest(empty, timestamp), configured);
    expect(emptyResponse.status).toBe(422);
    const valid = JSON.stringify({ total: 1, rows: [taipeiRow()] });
    const validResponse = await worker.fetch(await signedRequest(valid, new Date(Date.now() - 4_000).toISOString()), configured);
    expect(validResponse.status, JSON.stringify(await validResponse.clone().json())).toBe(200);
    const old = await worker.fetch(await signedRequest(valid, new Date(Date.now() - 6_000).toISOString()), configured);
    expect(old.status).toBe(409);
    expect(await env.DB.prepare("SELECT row_count FROM live_case_snapshots WHERE source_id='taipei-fire'").first())
      .toMatchObject({ row_count: 1 });
  });
});
