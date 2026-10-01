import { describe, expect, it } from "vitest";
import { env } from "cloudflare:workers";
import worker from "../src/index";
import {
  canonicalSignature, COLLECTOR_OBSERVATION_PATH, COLLECTOR_STATUS_PATH,
  sha256Hex, signCollectorRequest,
} from "../src/collector/protocol";
import normal from "./fixtures/sources/dts-numbered-normal.html?raw";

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
  path?: string; nonce?: string; secret?: string; timestamp?: string; tamperBody?: boolean;
} = {}): Promise<Request> {
  const path = options.path ?? COLLECTOR_OBSERVATION_PATH;
  const body = JSON.stringify(payload);
  const hash = await sha256Hex(new TextEncoder().encode(body));
  const timestamp = options.timestamp ?? new Date().toISOString();
  const nonce = options.nonce ?? crypto.randomUUID();
  const signature = await signCollectorRequest(options.secret ?? SECRET,
    canonicalSignature("POST", path, timestamp, nonce, hash));
  return new Request(BASE + path, { method: "POST", body: options.tamperBody ? body + " " : body,
    headers: { "Content-Type": "application/json", "X-Collector-ID": "pi5-test",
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

  it("rejects an older signed snapshot instead of reverting a newer source state", async () => {
    const configured = collectorEnv();
    const current = new Date().toISOString();
    expect((await worker.fetch(await signedRequest(await observation(normal, current)), configured)).status).toBe(200);
    const old = new Date(Date.parse(current) - 1000).toISOString();
    const olderBody = normal.replace("已到達", "已出動");
    expect((await worker.fetch(await signedRequest(await observation(olderBody, old)), configured)).status).toBe(409);
    expect(await env.DB.prepare("SELECT raw_status FROM cases").first()).toMatchObject({ raw_status: "已到達" });
  });
});
