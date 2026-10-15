import { describe, expect, it } from "vitest";
import fixture from "./fixtures/new-taipei-resource.json" with { type: "json" };
import {
  NWT_RESOURCE_CACHE_TTL_MS,
  NWT_RESOURCE_MAX_BYTES,
  NwtResourceSchemaError,
  fetchNwtResourceSnapshot,
  parseNwtResourceGeoJson,
  routeNwtResources,
} from "../src/resources/new-taipei";

class MemoryCache {
  response: Response | null = null;
  async match(): Promise<Response | undefined> { return this.response?.clone(); }
  async put(_key: RequestInfo | URL, response: Response): Promise<void> { this.response = response.clone(); }
}

class CacheReadFailure {
  async match(): Promise<Response | undefined> { throw new Error("cache backend unavailable"); }
  async put(_key: RequestInfo | URL, _response: Response): Promise<void> {}
}

class CacheWriteFailure extends MemoryCache {
  override async put(_key: RequestInfo | URL, _response: Response): Promise<void> { throw new Error("cache backend unavailable"); }
}

function response(body: unknown, init: ResponseInit = {}): Response {
  return new Response(JSON.stringify(body), { ...init, headers: { "content-type": "application/json", ...(init.headers || {}) } });
}

describe("New Taipei resource map", () => {
  it("parses, groups, and bounds valid AmbulanceBack resources without treating FireV2 as equivalent", () => {
    const snapshot = parseNwtResourceGeoJson(fixture, "2026-10-15T00:00:00.000Z");
    expect(snapshot.hospitals).toHaveLength(2);
    expect(snapshot.hospitals[0]).toMatchObject({ hospital_name: "示範醫院", task_count: 2, destination: { latitude: 25.02, longitude: 121.52 } });
    expect(snapshot.hospitals[0]?.tasks[0]).toMatchObject({ feature_id: "sanitized-ambulance-1", vehicle_name: "救護車示範91", vehicle_start: { latitude: 25.01, longitude: 121.51 } });
    expect(snapshot.hospitals[0]?.tasks[0]?.route).toHaveLength(2);
    expect(JSON.stringify(snapshot)).not.toContain("sanitized-fire-1");
  });

  it("does not merge hospitals that only share a name", () => {
    const payload = structuredClone(fixture) as { data: string };
    const collection = JSON.parse(payload.data) as { features: Array<{ properties: Record<string, unknown>; geometry: Record<string, unknown> }> };
    collection.features[1]!.properties.endPointInfo = "示範醫院";
    payload.data = JSON.stringify(collection);
    expect(parseNwtResourceGeoJson(payload).hospitals).toHaveLength(2);
  });

  it("keeps FireV2 structurally and semantically isolated from AmbulanceBack parsing", () => {
    const payload = structuredClone(fixture) as { data: string };
    const collection = JSON.parse(payload.data) as { features: Array<{ properties: Record<string, unknown>; geometry?: unknown }> };
    collection.features[2]!.geometry = { type: "UnverifiedFireGeometry" };
    payload.data = JSON.stringify(collection);
    expect(parseNwtResourceGeoJson(payload).hospitals).toHaveLength(2);
  });

  it.each([
    ["invalid JSON", { data: "not-json" }],
    ["invalid coordinate", { ...fixture, data: JSON.stringify({ type: "FeatureCollection", features: [{ type: "Feature", properties: { type: "AmbulanceBack", featureId: "x", endPointInfo: "醫院", caseList: [{ path: [], startPoint: null }] }, geometry: { type: "Point", coordinates: [999, 999] } }] }) }],
    ["invalid route", { ...fixture, data: JSON.stringify({ type: "FeatureCollection", features: [{ type: "Feature", properties: { type: "AmbulanceBack", featureId: "x", endPointInfo: "醫院", caseList: [{ path: [[25, 121]], startPoint: [25, 121] }] }, geometry: { type: "Point", coordinates: [121, 25] } }] }) }],
  ])("fails closed for %s", (_name, payload) => {
    expect(() => parseNwtResourceGeoJson(payload)).toThrow(NwtResourceSchemaError);
  });

  it("accepts an empty collection as an empty resource map", () => {
    expect(parseNwtResourceGeoJson({ status: 200, data: JSON.stringify({ type: "FeatureCollection", features: [] }) }).hospitals).toEqual([]);
  });

  it("uses a fresh cache, serves stale data after an upstream failure, and never turns failure into empty", async () => {
    const cache = new MemoryCache();
    let requests = 0;
    const fetcher: typeof fetch = async () => { requests += 1; return response(fixture); };
    const initial = await fetchNwtResourceSnapshot(fetcher, cache as unknown as Cache, 1_000);
    const fresh = await fetchNwtResourceSnapshot(fetcher, cache as unknown as Cache, 1_000 + NWT_RESOURCE_CACHE_TTL_MS - 1);
    expect(requests).toBe(1);
    expect(fresh.stale).toBe(false);
    const stale = await fetchNwtResourceSnapshot(async () => { throw new Error("timeout"); }, cache as unknown as Cache, 1_000 + NWT_RESOURCE_CACHE_TTL_MS + 1);
    expect(stale.stale).toBe(true);
    expect(stale.hospitals).toEqual(initial.hospitals);
    await expect(fetchNwtResourceSnapshot(async () => { throw new Error("timeout"); }, cache as unknown as Cache, 1_000 + 30 * 60_000 + 1))
      .rejects.toMatchObject({ kind: "NETWORK" });
  });

  it("treats cache read and write failures as best effort around a valid upstream snapshot", async () => {
    const fromReadFailure = await fetchNwtResourceSnapshot(async () => response(fixture), new CacheReadFailure() as unknown as Cache, 1_000);
    expect(fromReadFailure.hospitals).toHaveLength(2);

    const fromWriteFailure = await fetchNwtResourceSnapshot(async () => response(fixture), new CacheWriteFailure() as unknown as Cache, 1_000);
    expect(fromWriteFailure.hospitals).toHaveLength(2);
    expect(fromWriteFailure.stale).toBe(false);
  });

  it.each([
    ["upstream unavailable", async () => { throw new Error("network detail with secret route"); }, "NETWORK"],
    ["upstream HTTP", async () => response({ error: "upstream detail" }, { status: 503 }), "HTTP"],
    ["upstream content type", async () => new Response("<html>upstream detail</html>", { headers: { "content-type": "text/html" } }), "CONTENT_TYPE"],
    ["upstream schema", async () => response({ status: 200, data: JSON.stringify({ type: "NotGeoJson", features: [] }) }), "SCHEMA"],
    ["upstream timeout", async () => { throw Object.assign(new Error("timeout detail"), { name: "AbortError" }); }, "TIMEOUT"],
  ] as const)("classifies %s internally and keeps the public response generic", async (_name, fetcher, kind) => {
    await expect(fetchNwtResourceSnapshot(fetcher, new MemoryCache() as unknown as Cache, 1_000))
      .rejects.toMatchObject({ kind });
    expect(await routeNwtResources(new Request("https://tracker.example/api/resources/new-taipei"), true, fetcher)).toMatchObject({ status: 503 });
    const routeResponse = await routeNwtResources(new Request("https://tracker.example/api/resources/new-taipei"), true, fetcher);
    expect(await routeResponse?.text()).not.toContain("upstream detail");
    expect(await routeResponse?.text()).not.toContain("secret route");
  });

  it("updates an existing feature only after a complete new snapshot", async () => {
    const cache = new MemoryCache();
    const initial = await fetchNwtResourceSnapshot(async () => response(fixture), cache as unknown as Cache, 1_000);
    const changed = structuredClone(fixture) as { data: string };
    const collection = JSON.parse(changed.data) as { features: Array<{ properties: { endPointInfo?: string } }> };
    collection.features[0]!.properties.endPointInfo = "更新後示範醫院";
    changed.data = JSON.stringify(collection);
    const updated = await fetchNwtResourceSnapshot(async () => response(changed), cache as unknown as Cache, 1_000 + NWT_RESOURCE_CACHE_TTL_MS + 1);
    expect(initial.hospitals[0]?.hospital_name).toBe("示範醫院");
    expect(updated.hospitals[0]?.hospital_name).toBe("更新後示範醫院");
  });

  it("fails closed when an AmbulanceBack row is incomplete, even if FireV2 is present", () => {
    const payload = {
      data: JSON.stringify({ type: "FeatureCollection", features: [
        { type: "Feature", properties: { type: "AmbulanceBack", featureId: "x", endPointInfo: "醫院", caseList: [] }, geometry: { type: "Point", coordinates: [121, 25] } },
        { type: "Feature", properties: { type: "FireV2" }, geometry: { type: "Point", coordinates: [121, 25] } },
      ] }),
    };
    expect(() => parseNwtResourceGeoJson(payload)).toThrow(NwtResourceSchemaError);
  });

  it("rejects an oversized official payload and keeps the resource route feature-flagged", async () => {
    const oversized = new Response("x".repeat(NWT_RESOURCE_MAX_BYTES + 1), { headers: { "content-type": "application/json" } });
    await expect(fetchNwtResourceSnapshot(async () => oversized, new MemoryCache() as unknown as Cache, Date.now())).rejects.toThrow(NwtResourceSchemaError);
    const disabled = await routeNwtResources(new Request("https://tracker.example/api/resources/new-taipei"), false);
    expect(disabled?.status).toBe(404);
  });

  it("returns a map-only response when enabled without exposing cases or statistics", async () => {
    const result = await routeNwtResources(new Request("https://tracker.example/api/resources/new-taipei"), true, async () => response(fixture));
    expect(result?.status).toBe(200);
    const body = await result?.json() as { data: { hospitals: unknown[]; source_id: string } };
    expect(body.data.source_id).toBe("new-taipei-resource-map");
    expect(body.data.hospitals).toHaveLength(2);
  });

  it("rejects non-GET resource requests and does not create a second incident feed", async () => {
    const result = await routeNwtResources(new Request("https://tracker.example/api/resources/new-taipei", { method: "POST" }), true);
    expect(result?.status).toBe(405);
    expect(await result?.text()).not.toContain("case_events");
  });
});
