import { describe, expect, it } from "vitest";
import { env } from "cloudflare:workers";
import worker from "./authorized-worker";
import { getConfig } from "../src/config";
import { health } from "../src/api/health";
import { scheduledSources } from "../src/sources/scheduler";
import {
  canonicalSignature, COLLECTOR_OBSERVATION_PATH, COLLECTOR_STATUS_PATH,
  sha256Hex, signCollectorRequest,
} from "../src/collector/protocol";
import normal from "./fixtures/sources/dts-numbered-normal.html?raw";
import penghuFixture from "./fixtures/sources/dts-seven-column-normal.html?raw";
import chiayiCityEmpty from "./fixtures/sources/chiayi-city/valid-empty.html?raw";
import chiayiCityNormal from "./fixtures/sources/chiayi-city/normal.html?raw";
import taoPage1 from "./fixtures/sources/taoyuan/multipage-page1.html?raw";
import taoPage2Raw from "./fixtures/sources/taoyuan/multipage-page2.html?raw";
import { TAOYUAN_BUNDLE_FORMAT, TAOYUAN_BUNDLE_MEDIA_TYPE } from "../src/sources/adapters/taoyuan";

const SECRET = "e5".repeat(32);
const BASE = "https://local.example";

function collectorEnv() {
  return {
    ...env, DB: env.DB, COLLECTOR_ENABLED: "true",
    COLLECTOR_SOURCE_IDS: "tainan-fire",
    INGEST_SOURCE_IDS: "taichung-fire,tainan-fire", PUBLIC_SOURCE_IDS: "taichung-fire",
    COLLECTOR_CREDENTIALS: JSON.stringify({ "pi5-test": { secret: SECRET, allowed_sources: ["tainan-fire"] } }),
  } as unknown as Env;
}

async function signedRequest(payload: Record<string, unknown>, options: {
  path?: string; nonce?: string; secret?: string; timestamp?: string; tamperBody?: boolean; collectorId?: string;
} = {}): Promise<Request> {
  const path = options.path ?? COLLECTOR_OBSERVATION_PATH;
  const body = JSON.stringify(payload);
  const hash = await sha256Hex(new TextEncoder().encode(body));
  const timestamp = options.timestamp ?? new Date().toISOString();
  const nonce = options.nonce ?? crypto.randomUUID();
  const signature = await signCollectorRequest(options.secret ?? SECRET,
    canonicalSignature("POST", path, timestamp, nonce, hash));
  return new Request(BASE + path, { method: "POST", body: options.tamperBody ? body + " " : body,
    headers: { "Content-Type": "application/json", "X-Collector-ID": options.collectorId ?? "pi5-test",
      "X-Collector-Timestamp": timestamp, "X-Collector-Nonce": nonce,
      "X-Collector-Content-SHA256": hash, "X-Collector-Signature": signature } });
}

async function observation(html = normal, fetchedAt = new Date().toISOString()) {
  return {
    protocol_version: 1, collector_id: "pi5-test", source_id: "tainan-fire",
    fetched_at: fetchedAt, http_status: 200, content_type: "text/html; charset=utf-8",
    body_encoding: "utf-8", body: html,
    body_sha256: await sha256Hex(new TextEncoder().encode(html)),
    final_url: "https://119dts.tncfd.gov.tw/DTS/caselist/html", fetch_duration_ms: 100,
  };
}

describe("collector authenticated local D1 integration", () => {
  it("ingests Penghu observations without creating permanent cases or losing duplicate rows", async () => {
    const configured = { ...collectorEnv(), COLLECTOR_SOURCE_IDS: "penghu-fire",
      INGEST_SOURCE_IDS: "taichung-fire,penghu-fire", PUBLIC_SOURCE_IDS: "taichung-fire,penghu-fire",
      COLLECTOR_CREDENTIALS: "{}",
      COLLECTOR_PENGHU_CREDENTIALS: JSON.stringify({ "pi5-test": { secret: SECRET, allowed_sources: ["penghu-fire"] } }),
    } as unknown as Env;
    const body = penghuFixture.replace("</table>", penghuFixture.match(/<tr><td>[\s\S]*?<\/tr>/u)![0] + "</table>");
    const payload = { protocol_version: 1, collector_id: "pi5-test", source_id: "penghu-fire",
      fetched_at: new Date().toISOString(), http_status: 200, content_type: "text/html",
      body_encoding: "utf-8", body, body_sha256: await sha256Hex(new TextEncoder().encode(body)),
      final_url: "http://210.241.42.144:8080/DTS/caselist/html", fetch_duration_ms: 100 };
    const result = await worker.fetch(await signedRequest(payload), configured);
    expect(result.status).toBe(200);
    expect(await result.json()).toMatchObject({ accepted: true, row_count: 2, reconciled: false });
    const listing = await worker.fetch(new Request(BASE + "/api/v1/cases?source_id=penghu-fire"), configured);
    const json = await listing.json() as { data: Array<{ record_kind: string }> };
    expect(json.data).toHaveLength(2);
    expect(json.data.every((row) => row.record_kind === "LIVE_UNRESOLVED")).toBe(true);
    expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM cases WHERE source_id='penghu-fire'").first()).toMatchObject({ n: 0 });
    const invalid = { ...payload, final_url: "http://210.241.42.144:8080/DTS/caselist/html?other=1" };
    expect((await worker.fetch(await signedRequest(invalid), configured)).status).toBe(422);
    const overbroad = { ...configured, COLLECTOR_PENGHU_CREDENTIALS: JSON.stringify({
      "pi5-test": { secret: SECRET, allowed_sources: ["penghu-fire", "tainan-fire"] } }) } as unknown as Env;
    expect((await worker.fetch(await signedRequest(payload), overbroad)).status).toBe(401);
  });
  it("records aggregate pre-dedup telemetry for a tracked Collector source when enabled", async () => {
    const configured = { ...collectorEnv(), IDENTITY_TELEMETRY_ENABLED: "true" } as unknown as Env;
    const accepted = await worker.fetch(await signedRequest(await observation()), configured);
    expect(accepted.status).toBe(200);
    const telemetry = await env.DB.prepare(`SELECT source_id, snapshot_id, candidates_seen,
      duplicate_source_key_groups, finding_counts_json FROM identity_collision_telemetry
      WHERE source_id = 'tainan-fire' ORDER BY id DESC LIMIT 1`).first<{
        source_id: string; snapshot_id: string; candidates_seen: number;
        duplicate_source_key_groups: number; finding_counts_json: string;
      }>();
    expect(telemetry).toMatchObject({ source_id: "tainan-fire", candidates_seen: 1,
      duplicate_source_key_groups: 0 });
    expect(telemetry?.snapshot_id).toMatch(/^run-\d+$/u);
    expect(telemetry?.finding_counts_json).not.toContain("2026");
  });

  it("keeps existing credentials authoritative while allowing a separate source-scoped registry", async () => {
    const secondarySecret = "b7".repeat(32);
    const configured = {
      ...collectorEnv(),
      COLLECTOR_SOURCE_IDS: "tainan-fire,taipei-fire",
      INGEST_SOURCE_IDS: "taichung-fire,tainan-fire,taipei-fire",
      COLLECTOR_ADDITIONAL_CREDENTIALS: JSON.stringify({
        "pi5-test": { secret: secondarySecret, allowed_sources: ["taipei-fire"] },
        "pi5-taipei-test": { secret: secondarySecret, allowed_sources: ["taipei-fire"] },
      }),
    } as unknown as Env;
    const existing = await observation();
    expect((await worker.fetch(await signedRequest(existing), configured)).status).toBe(200);
    expect((await worker.fetch(await signedRequest({ ...existing, source_id: "taipei-fire" },
      { secret: secondarySecret }), configured)).status).toBe(401);
    expect((await worker.fetch(await signedRequest({ ...existing, collector_id: "pi5-taipei-test" },
      { secret: secondarySecret, collectorId: "pi5-taipei-test" }), configured)).status).toBe(403);
    const malformed = { ...configured, COLLECTOR_ADDITIONAL_CREDENTIALS: "{" } as Env;
    expect((await worker.fetch(await signedRequest(existing), malformed)).status).toBe(200);
  });
  it("ingests one complete Taoyuan multipage snapshot without reconciling unresolved rows", async () => {
    const configured = {
      ...collectorEnv(), COLLECTOR_SOURCE_IDS: "taoyuan-fire",
      INGEST_SOURCE_IDS: "taichung-fire,taoyuan-fire", PUBLIC_SOURCE_IDS: "taichung-fire",
      COLLECTOR_CREDENTIALS: JSON.stringify({
        "pi5-test": { secret: SECRET, allowed_sources: ["taoyuan-fire"] },
      }),
    } as unknown as Env;
    const taoPage2 = taoPage2Raw
      .replace(/<li class="page-item"><a title="第3頁"[\s\S]*?<\/li>/u, "")
      .replace('<li class="page-item"><a title="下一頁" href="http://www.tyfd.gov.tw/cht/index.php?act=caselist&amp;page=3">»</a></li>',
        '<li class="page-item"><a title="下一頁" href="#">»</a></li>');
    const body = JSON.stringify({ format: TAOYUAN_BUNDLE_FORMAT, source_id: "taoyuan-fire",
      listing_complete: true, source_last_modified_raw: "2026-10-12 19:20:00",
      pages: [
        { page: 1, url: "https://www.tyfd.gov.tw/cht/index.php?act=caselist", html: taoPage1 },
        { page: 2, url: "https://www.tyfd.gov.tw/cht/index.php?act=caselist&page=2", html: taoPage2 },
      ] });
    const payload = { protocol_version: 1, collector_id: "pi5-test", source_id: "taoyuan-fire",
      fetched_at: new Date(Date.now() - 2_000).toISOString(), http_status: 200, content_type: TAOYUAN_BUNDLE_MEDIA_TYPE,
      body_encoding: "utf-8", body, body_sha256: await sha256Hex(new TextEncoder().encode(body)),
      final_url: "https://www.tyfd.gov.tw/cht/index.php?act=caselist", fetch_duration_ms: 220 };
    const accepted = await worker.fetch(await signedRequest(payload), configured);
    expect(accepted.status).toBe(200);
    expect(await accepted.json()).toMatchObject({ row_count: 2, reconciled: false, record_kind: "LIVE_UNRESOLVED" });
    expect(await env.DB.prepare("SELECT page_count,source_page_count,listing_complete,row_count FROM crawler_runs WHERE source_id='taoyuan-fire' ORDER BY id DESC LIMIT 1").first())
      .toMatchObject({ page_count: 2, source_page_count: 2, listing_complete: 1, row_count: 2 });
    expect((await worker.fetch(new Request(BASE + "/api/v1/cases?source_id=taoyuan-fire"), configured)).status).toBe(404);
    expect(await env.DB.prepare("SELECT row_count FROM live_case_snapshots WHERE source_id='taoyuan-fire'").first())
      .toMatchObject({ row_count: 2 });
    expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM cases WHERE source_id='taoyuan-fire'").first())
      .toMatchObject({ n: 0 });

    const publicConfig = { ...configured, PUBLIC_SOURCE_IDS: "taichung-fire,taoyuan-fire",
      PUBLIC_LOCATION_PRECISION: "DISTRICT" } as unknown as Env;
    const published = { ...payload, fetched_at: new Date(Date.now() - 1_000).toISOString() };
    expect((await worker.fetch(await signedRequest(published), publicConfig)).status).toBe(200);
    const listing = await worker.fetch(new Request(BASE + "/api/v1/cases?source_id=taoyuan-fire"), publicConfig);
    expect(listing.status).toBe(200);
    const listingBody = await listing.json() as { data: Array<Record<string, unknown>> };
    expect(listingBody.data).toHaveLength(2);
    expect(listingBody.data[0]).toMatchObject({ record_kind: "LIVE_UNRESOLVED", history_available: false,
      coordinates: null, dispatch_units: expect.any(Array) });
    expect(JSON.stringify(listingBody)).not.toContain("桃園市桃園區甲路");
    expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM live_case_snapshot_history WHERE source_id='taoyuan-fire'").first())
      .toMatchObject({ n: 1 });
    expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM cases WHERE source_id='taoyuan-fire'").first())
      .toMatchObject({ n: 0 });
    expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM notification_outbox").first()).toMatchObject({ n: 0 });

    const partial = JSON.stringify({ ...JSON.parse(body), pages: [JSON.parse(body).pages[0]] });
    const rejected = { ...payload, fetched_at: new Date(Date.now() + 1000).toISOString(), body: partial,
      body_sha256: await sha256Hex(new TextEncoder().encode(partial)) };
    expect((await worker.fetch(await signedRequest(rejected), configured)).status).toBe(422);
    expect(await env.DB.prepare("SELECT row_count FROM live_case_snapshots WHERE source_id='taoyuan-fire'").first())
      .toMatchObject({ row_count: 2 });
  });

  it("defaults closed and prevents unsigned public access", async () => {
    const request = await signedRequest(await observation());
    expect((await worker.fetch(request, env)).status).toBe(404);
    expect((await worker.fetch(await signedRequest(await observation(), { secret: "ab".repeat(32) }), collectorEnv())).status).toBe(401);
    const configured = collectorEnv();
    expect((await worker.fetch(new Request(BASE + COLLECTOR_OBSERVATION_PATH), configured)).status).toBe(405);
    expect((await worker.fetch(new Request(BASE + COLLECTOR_OBSERVATION_PATH, { method: "POST", body: "{}" }), configured)).status).toBe(415);
    expect((await worker.fetch(new Request(BASE + COLLECTOR_OBSERVATION_PATH, { method: "POST", body: "{}",
      headers: { "Content-Type": "application/json" } }), configured)).status).toBe(401);
    const denied = await worker.fetch(await signedRequest(await observation(), { secret: "ab".repeat(32) }), configured);
    expect(denied.headers.has("Access-Control-Allow-Origin")).toBe(false);
  });

  it("collector-only staging exposes no dashboard, public API, or public metadata", async () => {
    const staging = collectorEnv();
    Object.defineProperties(staging, { ENVIRONMENT: { value: "collector-staging" }, PUBLIC_SOURCE_IDS: { value: "none" } });
    for (const path of ["/", "/health", "/api/v1/cases", "/api/v1/meta", "/api/v1/system/status"]) {
      expect((await worker.fetch(new Request(BASE + path), staging)).status).toBe(404);
    }
    expect((await worker.fetch(await signedRequest(await observation()), staging)).status).toBe(200);
  });

  it("processes a signed DTS observation once, preserves identity and status history", async () => {
    const configured = collectorEnv();
    const firstPayload = await observation();
    const first = await worker.fetch(await signedRequest(firstPayload), configured);
    expect(first.status).toBe(200);
    expect(await first.json()).toMatchObject({ accepted: true, new_cases: 1 });
    const firstCase = await env.DB.prepare("SELECT id, source_id, raw_status FROM cases").first<{ id: string; source_id: string; raw_status: string }>();
    expect(firstCase).toMatchObject({ source_id: "tainan-fire", raw_status: "已到達" });
    const publicList = await worker.fetch(new Request(BASE + "/api/v1/cases"), configured);
    expect(publicList.status).toBe(200);
    expect(await publicList.text()).not.toContain(firstCase!.id);
    const byId = await worker.fetch(new Request(BASE + `/api/v1/cases/${firstCase!.id}`), configured);
    expect(byId.status).toBe(404);

    const replayNonce = "fixed-nonce-123456789";
    const replayPayload = await observation(normal, firstPayload.fetched_at);
    expect((await worker.fetch(await signedRequest(replayPayload, { nonce: replayNonce }), configured)).status).toBe(200);
    expect((await worker.fetch(await signedRequest(replayPayload, { nonce: replayNonce }), configured)).status).toBe(409);
    const duplicate = await worker.fetch(await signedRequest(replayPayload), configured);
    expect(await duplicate.json()).toMatchObject({ already_processed: true });
    expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM case_events").first()).toMatchObject({ n: 1 });

    const changed = await observation(normal.replace("已到達", "送醫中"), new Date(Date.now() + 1000).toISOString());
    const update = await worker.fetch(await signedRequest(changed), configured);
    expect(update.status).toBe(200);
    expect(await env.DB.prepare("SELECT id, raw_status FROM cases").first()).toMatchObject({ id: firstCase!.id, raw_status: "送醫中" });
    expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM case_events").first()).toMatchObject({ n: 2 });
    expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM notification_outbox").first()).toMatchObject({ n: 0 });
  });

  it("rejects tampering, stale/future timestamps, unauthorized source and oversized payload", async () => {
    const configured = collectorEnv();
    const payload = await observation();
    expect((await worker.fetch(await signedRequest(payload, { tamperBody: true }), configured)).status).toBe(401);
    expect((await worker.fetch(await signedRequest(payload, { timestamp: new Date(Date.now() - 3600_000).toISOString() }), configured)).status).toBe(401);
    expect((await worker.fetch(await signedRequest(payload, { timestamp: new Date(Date.now() + 3600_000).toISOString() }), configured)).status).toBe(401);
    expect((await worker.fetch(await signedRequest({ ...payload, fetched_at: payload.fetched_at.replace("Z", "+00:00") }), configured)).status).toBe(422);
    expect((await worker.fetch(await signedRequest({ ...payload, source_id: "taichung-fire" }), configured)).status).toBe(403);
    const huge = await observation("x".repeat(1_200_001));
    expect((await worker.fetch(await signedRequest(huge), configured)).status).toBe(413);
    expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM cases").first()).toMatchObject({ n: 0 });
  });

  it("never reconciles fetch failures, bad HTML, or invalid empty; valid empty follows missing threshold", async () => {
    const configured = collectorEnv();
    expect((await worker.fetch(await signedRequest(await observation()), configured)).status).toBe(200);
    const status = { protocol_version: 1, collector_id: "pi5-test", source_id: "tainan-fire",
      kind: "FETCH_FAILURE", observed_at: new Date().toISOString(), error_kind: "TIMEOUT" };
    expect((await worker.fetch(await signedRequest(status, { path: COLLECTOR_STATUS_PATH }), configured)).status).toBe(200);
    expect(await env.DB.prepare("SELECT missing_streak FROM cases").first()).toMatchObject({ missing_streak: 0 });
    expect((await worker.fetch(await signedRequest(await observation("<html>broken</html>", new Date(Date.now()+1000).toISOString())), configured)).status).toBe(422);
    expect(await env.DB.prepare("SELECT missing_streak FROM cases").first()).toMatchObject({ missing_streak: 0 });
    const empty = normal.replace(/<tr><td>1<\/td>[\s\S]*?<\/tr>/u, "");
    for (let index = 0; index < 3; index += 1) {
      expect((await worker.fetch(await signedRequest(await observation(empty, new Date(Date.now()+2000+index).toISOString())), configured)).status).toBe(200);
    }
    expect(await env.DB.prepare("SELECT listing_state FROM cases").first()).toMatchObject({ listing_state: "NOT_LISTED" });
  });

  it("accepts the official Chiayi City text/plain empty contract without inventing cases", async () => {
    const configured = {
      ...collectorEnv(),
      COLLECTOR_SOURCE_IDS: "chiayi-city-fire",
      INGEST_SOURCE_IDS: "taichung-fire,chiayi-city-fire",
      COLLECTOR_CREDENTIALS: JSON.stringify({
        "pi5-test": { secret: SECRET, allowed_sources: ["chiayi-city-fire"] },
      }),
    } as unknown as Env;
    const payload = {
      protocol_version: 1, collector_id: "pi5-test", source_id: "chiayi-city-fire",
      fetched_at: new Date().toISOString(), http_status: 200, content_type: "text/plain; charset=utf-8",
      body_encoding: "utf-8", body: chiayiCityEmpty,
      body_sha256: await sha256Hex(new TextEncoder().encode(chiayiCityEmpty)),
      final_url: "https://cyfd.chiayi.gov.tw/Common/Getfdcaselist.ashx?mode=Page", fetch_duration_ms: 120,
    };
    const response = await worker.fetch(await signedRequest(payload), configured);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ accepted: true, row_count: 0, reconciled: false,
      record_kind: "LIVE_UNRESOLVED" });
    expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM cases").first()).toMatchObject({ n: 0 });
    expect(await env.DB.prepare("SELECT row_count FROM live_case_snapshots WHERE source_id='chiayi-city-fire'").first())
      .toMatchObject({ row_count: 0 });
  });

  it("publishes only Chiayi City's verified fire listing as unresolved rows without tracked history", async () => {
    const configured = { ...collectorEnv(), COLLECTOR_SOURCE_IDS: "chiayi-city-fire",
      INGEST_SOURCE_IDS: "taichung-fire,chiayi-city-fire",
      PUBLIC_SOURCE_IDS: "taichung-fire,chiayi-city-fire", PUBLIC_LOCATION_PRECISION: "DISTRICT",
      COLLECTOR_CREDENTIALS: JSON.stringify({ "pi5-test": { secret: SECRET, allowed_sources: ["chiayi-city-fire"] } }),
    } as unknown as Env;
    const payload = { protocol_version: 1, collector_id: "pi5-test", source_id: "chiayi-city-fire",
      fetched_at: new Date().toISOString(), http_status: 200, content_type: "text/html; charset=utf-8",
      body_encoding: "utf-8", body: chiayiCityNormal,
      body_sha256: await sha256Hex(new TextEncoder().encode(chiayiCityNormal)),
      final_url: "https://cyfd.chiayi.gov.tw/Common/Getfdcaselist.ashx?mode=Page", fetch_duration_ms: 120 };
    expect((await worker.fetch(await signedRequest(payload), configured)).status).toBe(200);
    const response = await worker.fetch(new Request(BASE + "/api/v1/cases?source_id=chiayi-city-fire"), configured);
    expect(response.status).toBe(200);
    const body = await response.json() as { data: Array<Record<string, unknown>> };
    expect(body.data).toHaveLength(1);
    expect(body.data[0]).toMatchObject({ record_kind: "LIVE_UNRESOLVED", case_class: "火災",
      coordinates: null, dispatch_units: ["第一分隊"], history_available: false });
    expect(JSON.stringify(body)).not.toContain("嘉義市東區測試路");
    expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM cases WHERE source_id='chiayi-city-fire'").first())
      .toMatchObject({ n: 0 });
    expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM case_events").first()).toMatchObject({ n: 0 });
    expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM notification_outbox").first()).toMatchObject({ n: 0 });
    const summary = await worker.fetch(new Request(BASE + "/api/v1/stats/summary?source_id=chiayi-city-fire"), configured);
    expect(summary.status).toBe(200);
    expect(await summary.json()).toMatchObject({ data: { active: 0, today_total: 0 } });
    const date = new Date(Date.now() + 8 * 60 * 60_000).toISOString().slice(0, 10);
    const versions = await worker.fetch(new Request(BASE + "/api/v1/cases/live-history?source_id=chiayi-city-fire&date=" + date), configured);
    expect(versions.status).toBe(200);
    const history = await versions.json() as { data: Array<{ snapshot_version: string }> };
    expect(history.data).toHaveLength(1);
    const archived = await worker.fetch(new Request(BASE + "/api/v1/cases/live-history/" + history.data[0]!.snapshot_version +
      "?source_id=chiayi-city-fire"), configured);
    expect(await archived.json()).toMatchObject({ data: [expect.objectContaining({ dispatch_units: ["第一分隊"],
      history_available: false })], meta: { permanent_case_identity: false } });
  });

  it("rejects an older signed snapshot instead of reverting a newer source state", async () => {
    const configured = collectorEnv();
    const current = new Date().toISOString();
    expect((await worker.fetch(await signedRequest(await observation(normal, current)), configured)).status).toBe(200);
    const old = new Date(Date.parse(current) - 1000).toISOString();
    const olderBody = normal.replace("已到達", "已出動");
    expect((await worker.fetch(await signedRequest(await observation(olderBody, old)), configured)).status).toBe(409);
    expect(await env.DB.prepare("SELECT raw_status FROM cases").first()).toMatchObject({ raw_status: "已到達" });
  });

  it("aggregates security rejections without storing payloads and accepts staged secret rotation", async () => {
    const next = "a7".repeat(32);
    const configured = { ...collectorEnv(), COLLECTOR_CREDENTIALS: JSON.stringify({
      "pi5-test": { secret: SECRET, next_secret: next, allowed_sources: ["tainan-fire"] },
    }) };
    const payload = await observation();
    expect((await worker.fetch(await signedRequest(payload, { secret: next }), configured)).status).toBe(200);
    expect((await worker.fetch(await signedRequest(payload, { secret: "ab".repeat(32) }), configured)).status).toBe(401);
    expect((await worker.fetch(await signedRequest(payload, { timestamp: new Date(Date.now() - 3600_000).toISOString() }), configured)).status).toBe(401);
    const nonce = "rotation-replay-nonce-01";
    expect((await worker.fetch(await signedRequest(payload, { nonce }), configured)).status).toBe(200);
    expect((await worker.fetch(await signedRequest(payload, { nonce }), configured)).status).toBe(409);
    expect((await worker.fetch(await signedRequest({ ...payload, source_id: "taichung-fire" }), configured)).status).toBe(403);
    expect((await worker.fetch(await signedRequest(payload, { tamperBody: true }), configured)).status).toBe(401);
    expect((await worker.fetch(await signedRequest({ ...payload, protocol_version: 2 }), configured)).status).toBe(422);
    expect((await worker.fetch(new Request(BASE + COLLECTOR_OBSERVATION_PATH, { method: "POST", body: "{}",
      headers: { "X-Collector-ID": "pi5-test", "Content-Type": "text/plain" } }), configured)).status).toBe(415);
    expect((await worker.fetch(await signedRequest(await observation("x".repeat(1_200_001))), configured)).status).toBe(413);
    const metric = await env.DB.prepare(`SELECT signature_failure_count, replay_rejected_count,
      timestamp_rejected_count, source_unauthorized_count, body_hash_failure_count,
      invalid_protocol_count, oversized_payload_count, invalid_observation_count
      FROM collector_rejection_metrics WHERE collector_id = 'pi5-test'`).first();
    expect(metric).toMatchObject({ signature_failure_count: 1, replay_rejected_count: 1,
      timestamp_rejected_count: 1, source_unauthorized_count: 1, body_hash_failure_count: 1,
      invalid_protocol_count: 1, oversized_payload_count: 1, invalid_observation_count: 1 });
    const columns = await env.DB.prepare("PRAGMA table_info(collector_rejection_metrics)").all<{ name: string }>();
    expect(columns.results.map((column) => column.name)).not.toContain("payload");
  });

  it("keeps cases untouched while collector is offline and restores direct schedule on explicit rollback", async () => {
    const configured = collectorEnv();
    expect((await worker.fetch(await signedRequest(await observation()), configured)).status).toBe(200);
    const heartbeat = { protocol_version: 1, collector_id: "pi5-test", source_id: "tainan-fire",
      kind: "HEARTBEAT", observed_at: new Date().toISOString() };
    expect((await worker.fetch(await signedRequest(heartbeat, { path: COLLECTOR_STATUS_PATH }), configured)).status).toBe(200);
    const before = await env.DB.prepare("SELECT missing_streak, listing_state FROM cases").first();
    const events = await env.DB.prepare("SELECT COUNT(*) AS n FROM case_events").first();
    const later = new Date(Date.now() + 20 * 60_000);
    const healthBody = await (await health(env.DB, getConfig(configured), later)).json() as {
      ingestion_sources: Record<string, { reasons: string[] }>;
    };
    expect(healthBody.ingestion_sources["tainan-fire"]?.reasons).toContain("collector_offline");
    expect(await env.DB.prepare("SELECT missing_streak, listing_state FROM cases").first()).toEqual(before);
    expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM case_events").first()).toEqual(events);
    const rollback = { ...configured, COLLECTOR_ENABLED: "false", COLLECTOR_SOURCE_IDS: "" };
    const minute = new Date("2026-10-02T00:04:00.000Z");
    expect(scheduledSources(getConfig(configured), minute).map((source) => source.id)).not.toContain("tainan-fire");
    expect(scheduledSources(getConfig(rollback), minute).map((source) => source.id)).toContain("tainan-fire");
    expect(await env.DB.prepare("SELECT missing_streak, listing_state FROM cases").first()).toEqual(before);
  });
});
