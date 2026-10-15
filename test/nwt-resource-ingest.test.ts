import { describe, expect, it } from "vitest";
import { env } from "cloudflare:workers";
import worker from "../src/index";
import { canonicalSignature, NWT_RESOURCE_INGEST_PATH, sha256Hex, signCollectorRequest } from "../src/collector/protocol";
import { routeNwtResources } from "../src/resources/new-taipei";
import { NWT_RESOURCE_FRESH_TTL_MS, NWT_RESOURCE_STALE_TTL_MS, storedNwtResourceSnapshot } from "../src/resources/new-taipei-ingest";
import fixture from "./fixtures/new-taipei-resource.json" with { type: "json" };

const BASE = "https://local.example";
const SECRET = "7c".repeat(32);
const ID = "pi5-nwt-resource";

function configured() {
  return { ...env, DB: env.DB, NWT_RESOURCE_COLLECTOR_CREDENTIALS: JSON.stringify({ collector_id: ID, secret: SECRET }) } as unknown as Env;
}

async function request(payload: Record<string, unknown>, options: { nonce?: string; timestamp?: string; secret?: string } = {}): Promise<Request> {
  const body = JSON.stringify(payload); const hash = await sha256Hex(new TextEncoder().encode(body));
  const timestamp = options.timestamp ?? new Date().toISOString(); const nonce = options.nonce ?? crypto.randomUUID();
  const signature = await signCollectorRequest(options.secret ?? SECRET, canonicalSignature("POST", NWT_RESOURCE_INGEST_PATH, timestamp, nonce, hash));
  return new Request(BASE + NWT_RESOURCE_INGEST_PATH, { method: "POST", body, headers: {
    "Content-Type": "application/json", "X-NWT-Resource-Collector-ID": ID,
    "X-NWT-Resource-Timestamp": timestamp, "X-NWT-Resource-Nonce": nonce,
    "X-NWT-Resource-Content-SHA256": hash, "X-NWT-Resource-Signature": signature,
  } });
}

async function payload(observedAt = new Date().toISOString(), geojson: unknown = fixture) {
  return { protocol_version: 1, collector_id: ID, source_id: "new-taipei-resource-map", observed_at: observedAt,
    geojson, geojson_sha256: await sha256Hex(new TextEncoder().encode(JSON.stringify(geojson))) };
}

describe("isolated New Taipei resource ingest", () => {
  it("accepts a signed validated snapshot without touching cases or events", async () => {
    const response = await worker.fetch(await request(await payload()), configured());
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ accepted: true, hospital_count: 2 });
    expect(await env.DB.prepare("SELECT COUNT(*) n FROM cases").first()).toMatchObject({ n: 0 });
    expect(await env.DB.prepare("SELECT COUNT(*) n FROM case_events").first()).toMatchObject({ n: 0 });
    const stored = await env.DB.prepare("SELECT snapshot_json, geojson_sha256 FROM nwt_resource_snapshots").first<{ snapshot_json: string }>();
    expect(stored?.snapshot_json).toContain("示範醫院");
    expect(stored?.snapshot_json).not.toContain('"data"');
  });

  it("rejects unsigned, replayed, invalid, and out-of-order payloads without overwriting a current snapshot", async () => {
    const firstAt = new Date().toISOString(); const first = await payload(firstAt);
    expect((await worker.fetch(await request(first, { nonce: "nwt-replay-test-123456" }), configured())).status).toBe(200);
    expect((await worker.fetch(await request(first, { nonce: "nwt-replay-test-123456" }), configured())).status).toBe(409);
    expect((await worker.fetch(await request(first, { secret: "aa".repeat(32) }), configured())).status).toBe(401);
    const broken = { ...(await payload(new Date(Date.now() + 1000).toISOString())), geojson: { status: 200, data: "{}" } };
    expect((await worker.fetch(await request(broken), configured())).status).toBe(422);
    const older = await payload(new Date(Date.parse(firstAt) - 1000).toISOString());
    expect((await worker.fetch(await request(older), configured())).status).toBe(409);
    expect(await env.DB.prepare("SELECT COUNT(*) n FROM nwt_resource_snapshots").first()).toMatchObject({ n: 1 });
  });

  it("uses the stored short-lived projection for the public map reader and keeps the endpoint flag-gated", async () => {
    expect((await worker.fetch(await request(await payload()), configured())).status).toBe(200);
    const enabled = await routeNwtResources(new Request(BASE + "/api/resources/new-taipei"), true, fetch, env.DB);
    expect(enabled?.status).toBe(200);
    expect(await enabled?.json()).toMatchObject({ data: { source_id: "new-taipei-resource-map", stale: false } });
    expect((await routeNwtResources(new Request(BASE + "/api/resources/new-taipei"), false, fetch, env.DB))?.status).toBe(404);
  });

  it("keeps the newest concurrent snapshot and applies fresh, stale, and expiry boundaries", async () => {
    const now = Date.now();
    const olderAt = new Date(now - 1_000).toISOString();
    const newerAt = new Date(now + 1_000).toISOString();
    const [older, newer] = await Promise.all([
      worker.fetch(await request(await payload(olderAt), { nonce: "nwt-concurrent-old-123456" }), configured()),
      worker.fetch(await request(await payload(newerAt), { nonce: "nwt-concurrent-new-123456" }), configured()),
    ]);
    expect([older.status, newer.status]).toContain(200);
    const stored = await env.DB.prepare("SELECT observed_at FROM nwt_resource_snapshots WHERE source_id = ?")
      .bind("new-taipei-resource-map").first<{ observed_at: string }>();
    expect(stored?.observed_at).toBe(newerAt);
    const snapshotTime = Date.parse(newerAt);
    expect(await storedNwtResourceSnapshot(env.DB, new Date(snapshotTime + NWT_RESOURCE_FRESH_TTL_MS - 1))).toMatchObject({ stale: false });
    expect(await storedNwtResourceSnapshot(env.DB, new Date(snapshotTime + NWT_RESOURCE_FRESH_TTL_MS + 1))).toMatchObject({ stale: true });
    expect(await storedNwtResourceSnapshot(env.DB, new Date(snapshotTime + NWT_RESOURCE_STALE_TTL_MS + 1))).toBeNull();
  });
});
