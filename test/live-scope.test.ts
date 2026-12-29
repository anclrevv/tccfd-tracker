import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { health } from "../src/api/health";
import { compactHealth } from "../src/api/compact-health";
import { getConfig } from "../src/config";
import { LIVE_DASHBOARD_JS } from "../src/dashboard/live-script";
import { LIVE_SCOPE_JS } from "../src/dashboard/live-scope";
import { sourceDefinition } from "../src/sources/registry";

const tai = "taitung-fire";
const city = sourceDefinition(tai);
const config = () => ({
  ...getConfig(env), collectorEnabled:true, collectorSourceIds:[tai],
  sources:[city], publicSources:[city], ingestSources:[city], publicSourceIds:[tai], ingestSourceIds:[tai],
});
const at = (minute: number) => new Date(Date.UTC(2026, 9, 11, 0, minute)).toISOString();
async function read(enabled = true) {
  const response = await compactHealth(new Request("https://tracker.example/api/v1/health/compact"),
    env.DB, { ...config(), collectorEnabled:enabled }, new Date(at(60)));
  const body = await response.json() as { sources: Record<string, unknown> };
  expect(JSON.stringify(body)).not.toContain("not-public");
  return body.sources[tai];
}
async function contact(minute: number, kind = "FETCH_FAILURE") {
  await env.DB.prepare("INSERT OR REPLACE INTO collector_status (source_id,collector_id,last_seen_at,last_kind,last_fetch_error) VALUES (?,?,?,?,?)")
    .bind(tai,"not-public-id",at(minute),kind,"not-public-detail").run();
}
async function success(minute: number) {
  await env.DB.prepare("INSERT INTO crawler_runs (source_id,started_at,finished_at,success,created_at,outcome,listing_complete) VALUES (?,?,?,1,?,'COMPLETED',1)")
    .bind(tai,at(minute),at(minute),at(minute)).run();
}
describe("collector health without fabricated successful observations", () => {
  it("reports only verified expiry codes and clears them after successful ingest", async () => {
    await success(0);
    await contact(56);
    const reasons = async () => {
      const full = await (await health(env.DB,config(),new Date(at(60)))).json() as {sources:Record<string,{reasons:string[]}>};
      return [full.sources[tai]!.reasons,(await read() as {reasons:string[]}).reasons];
    };
    for (const list of await reasons()) expect(list).not.toContain("source_certificate_expired");
    await env.DB.prepare("UPDATE collector_status SET last_fetch_error='TLS_CERT_EXPIRED' WHERE source_id=?").bind(tai).run();
    for (const list of await reasons()) expect(list).toContain("source_certificate_expired");
    await success(59);
    for (const list of await reasons()) {
      expect(list).not.toContain("source_certificate_expired");
      expect(list).not.toContain("collector_fetch_failed");
    }
  });
  it("keeps last success independent from later failure reports and recovers on new success", async () => {
    await success(0);
    await contact(55);
    await contact(58);
    expect(await read()).toMatchObject({ freshness:"stale", latest_attempt_at:at(58), last_collector_seen_at:at(58),
      last_success_at:at(0), operational_status:"FAILING", reasons:expect.arrayContaining(["collector_fetch_failed"]) });
    expect(await read(false)).toMatchObject({ latest_attempt_at:at(0), last_collector_seen_at:null });
    await success(59);
    expect(await read()).toMatchObject({ freshness:"fresh", latest_attempt_at:at(59), last_success_at:at(59), status:"healthy" });
    await contact(60, "HEARTBEAT");
    expect(await read()).toMatchObject({ last_collector_seen_at:at(60), latest_attempt_at:at(59), last_success_at:at(59) });
  });
  it("keeps a never-successful source unknown after a failure", async () => {
    await contact(59);
    expect(await read()).toMatchObject({ freshness:"unknown", latest_attempt_at:at(59), last_success_at:null, status:"degraded" });
  });
});

describe("live selector", () => {
  const state = { sourceMeta:{registered_sources:[{id:"live",identity_mode:"LIVE_UNRESOLVED"}]}, scopeSourceId:"", scopeCounts:new Map(), staleLiveSources:new Set() };
  const freshness = new Map([[tai,"stale"],["other","fresh"]]);
  const funcs = LIVE_DASHBOARD_JS.slice(LIVE_DASHBOARD_JS.indexOf("  function updateScopeCounts("),LIVE_DASHBOARD_JS.indexOf("  function updateScopeButton("));
  const model = new Function("state","sourceFreshness",LIVE_SCOPE_JS + funcs +
    "\nreturn {districtLabel,scopeCountText,updateScopeCounts,dashboardFreshness};")(state,freshness);
  it("distinguishes missing data, stale rows, exceptions, recovery and verified empty", () => {
    expect(model.scopeCountText(tai)).toBe("待同步");
    model.updateScopeCounts([{source_id:tai},{source_id:tai},{source_id:tai},{source_id:"other"}]);
    expect(model.scopeCountText(tai)).toBe("最後觀測 3 筆 · 來源逾時");
    expect(model.scopeCountText("")).toBe("4 筆 · 3 待確認");
    freshness.set(tai,model.dashboardFreshness({ freshness:"fresh", reasons:["collector_fetch_failed"] }));
    expect(model.scopeCountText(tai)).toContain("同步異常");
    freshness.delete(tai);
    expect(model.scopeCountText(tai)).toContain("時效未知");
    model.updateScopeCounts([]);
    expect(model.scopeCountText(tai)).toBe("時效未知");
    freshness.set("live","fresh");
    expect(model.scopeCountText("live")).toBe("暫無可驗證資料");
    freshness.set(tai,"fresh");
    expect(model.scopeCountText(tai)).toBe("0 筆");
    model.updateScopeCounts([{source_id:tai,snapshot_freshness:"STALE"}]);
    expect(model.scopeCountText(tai)).toContain("來源逾時");
  });
  it.each([
    ["雲林縣","北港鎮北港鎮","雲林縣 · 北港鎮"],
    ["台南市","（勿結）東區","臺南市 · 東區"],
    ["彰化縣","大城鄉大城夜市","彰化縣 · 大城鄉"],
    ["臺中市","東區","臺中市 · 東區"],
    ["臺中市","北港鎮","未辨識"],
    ["臺東縣",null,"未辨識"],
  ])("normalizes only the display label in %s", (municipality,district,expected) => {
    const item = Object.freeze({municipality,district});
    expect(model.districtLabel(item)).toBe(expected);
    expect(item.district).toBe(district);
  });
});
