import { describe, expect, it } from "vitest";
import { env } from "cloudflare:workers";
import worker from "./authorized-worker";

const base = "https://tracker.example";
const day = "?date=2026-10-22";
type SearchResult = {data: {id: string; location: string; coordinates: null}[]; next_cursor: string | null; meta:{scanned:number}};
async function request(filters: Record<string, unknown>, params = day, headers: Record<string, string> = {}) {
  return worker.fetch(new Request(base + "/api/v1/archive/cases" + params, {method:"POST",
    headers:{"Content-Type":"application/json", Origin:base, ...headers}, body:JSON.stringify(filters)}),
    {...env, PUBLIC_LOCATION_PRECISION:"ROAD"} as unknown as Env);
}
async function read(filters: Record<string, unknown>, params = day) {
  const response = await request(filters, params);
  expect(response.status).toBe(200);
  expect(response.headers.get("Cache-Control")).toContain("no-store");
  return response.json() as Promise<SearchResult>;
}
async function seed(count: number) {
  await env.DB.prepare(`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<?)
    INSERT INTO cases (id, source_key, accepted_at, case_class, district, location_raw, location_normalized,
      normalized_status, first_seen_at, last_seen_at, created_at, updated_at, dispatch_units_json)
    SELECT printf('sample-%04d',i), 'key-' || i, '2026-10-22T01:00:00.000Z', '測試', '測試區', '示例路987號', '示例路987號',
      'DISPATCHED', 'x','x','x','x', CASE WHEN i=1 THEN '["範例１２"]' ELSE '[]' END FROM n`).bind(count).run();
}

describe("private archive search", () => {
  it("reads one page, keeps same-second rows separate and continues after the last returned match", async () => {
    await seed(21);
    const page = await read({status:"DISPATCHED", listing:"ACTIVE"});
    expect(page.meta.scanned).toBe(20);
    expect(page.data).toHaveLength(20);
    expect(page.data[0]).toMatchObject({id:"sample-0021",location:"示例路",coordinates:null});
    expect(page.next_cursor).toBeTruthy();
    const next = await read({cursor:page.next_cursor,status:"DISPATCHED", listing:"ACTIVE"});
    expect(next.data.map(row=>row.id)).toEqual(["sample-0001"]);
    expect(next.next_cursor).toBeNull();
    expect((await read({keyword:"已出動"})).next_cursor).toBe(page.next_cursor);
    expect((await read({keyword:"987號"})).data).toHaveLength(0);
    expect((await read({keyword:"台中",listing:"NOT_LISTED"})).data).toHaveLength(0);
    expect((await read({keyword:"台中",status:"RETURNED"})).data).toHaveLength(0);
    expect((await read({keyword:"台中"},day+"&source_id=taichung-fire")).data).toHaveLength(20);
    expect((await request({cursor:page.next_cursor},"?date=2026-10-23")).status).toBe(400);
  });

  it("bounds sparse keyword searches but reaches row 1,001 without truncating or inspecting private addresses", async () => {
    await seed(1001);
    let cursor: string | null = null;
    for (let i=0;i<5;i++) {
      const result: SearchResult = await read({keyword:"範例12",cursor});
      expect(result.meta.scanned).toBe(200);
      expect(result.data).toEqual([]);
      cursor=result.next_cursor;
      expect(cursor).toBeTruthy();
    }
    const result = await read({keyword:"範例12",cursor});
    expect(result.data.map(row=>row.id)).toEqual(["sample-0001"]);
    expect(result.next_cursor).toBeNull();
  });

  it("rejects cross-site and unauthenticated searches, hidden sources, invalid filters, and unbounded dates", async () => {
    expect((await request({},day,{Origin:"https://other.example"})).status).toBe(403);
    expect((await request({},day,{cookie:"invalid=1"})).status).toBe(401);
    expect((await request({},day+"&source_id=keelung-fire")).status).toBe(404);
    expect((await request({},"")).status).toBe(400);
    expect((await request({},day+"&q=bad")).status).toBe(400);
    for (const filters of [{keyword:"x".repeat(101)}, {keyword:"x".repeat(5000)}, {listing:"unspecified"},
      {status:"invalid"}, {cursor:"bad"}, {other:"invalid"}]) {
      expect((await request(filters)).status).toBe(400);
    }
    await seed(1);
    await env.DB.prepare("UPDATE cases SET source_id='keelung-fire'").run();
    expect((await read({})).data).toEqual([]);
  });
});
