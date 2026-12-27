import { describe, expect, it, vi } from "vitest";
import { LIVE_DASHBOARD_JS } from "../src/dashboard/live-script";
import { fetchNwtOfficialResource } from "../src/resources/new-taipei";
import fixture from "./fixtures/new-taipei-resource.json" with { type: "json" };

function script(start: string, end: string) {
  const first = LIVE_DASHBOARD_JS.indexOf(start);
  const last = LIVE_DASHBOARD_JS.indexOf(end, first);
  if (first < 0 || last <= first) throw new Error("Missing dashboard function");
  return LIVE_DASHBOARD_JS.slice(first, last);
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

function harness() {
  const bindings = {
    state: { scopeEpoch: 0, sourceMeta: {}, scopeSourceId: "", refreshing: false, resourceLastAttemptAt: 0,
      refreshPlans: { nwt: { dueAt: 0 } }, resourceSnapshot: null as null | { observed_at: string } },
    updateRefreshCountdown: vi.fn(), enforceNwtResourceFreshness: vi.fn(),
    sortedCases: (cases: unknown[]) => cases, MAX_API_PAGES: 5, timeFormatter: { format: () => "12:34" },
    getJson: vi.fn(), getHealth: vi.fn(), getNwtResources: vi.fn(),
    applyHealth: vi.fn(), dashboardFreshness: vi.fn(), applyCases: vi.fn(), applySummary: vi.fn(),
    pulseLiveIndicator: vi.fn(), populateScopeSelector: vi.fn(), updateSummaryVisibility: () => true,
    byId: () => ({}), recordRefreshResult: vi.fn(), showError: vi.fn(),
    syncNwtResources: vi.fn(), hideNwtResourcePresentation: vi.fn(), showNwtResourceProblem: vi.fn(),
    shouldPollNwtResources: () => true,
  };
  const refresh = new Function(...Object.keys(bindings), [
    "let sourceFreshness = new Map();",
    script("  async function loadAllActiveCases(", "  function populateSelect("),
    script("  function applySourceFreshness(", "  function scheduleAutoRefresh("),
    "return refreshAll;",
  ].join("\n"))(...Object.values(bindings)) as (manual: boolean, silent: boolean, kinds: string[]) => Promise<void>;
  return { ...bindings, run: (...kinds: string[]) => refresh(false,false,kinds) };
}

describe("dashboard independent result commits", () => {
  it("commits complete cases before health and stats, then applies health and NWT despite a scope change", async () => {
    const h = harness();
    const rendered = deferred<void>();
    const stats = deferred<unknown>();
    const health = deferred<unknown>();
    const nwt = deferred<unknown>();
    h.applyCases.mockImplementation(() => rendered.resolve());
    h.getJson.mockResolvedValueOnce({ data: [{id:"case"}], next_cursor:null }).mockReturnValueOnce(stats.promise);
    h.getHealth.mockReturnValueOnce(health.promise);
    h.getNwtResources.mockReturnValueOnce(nwt.promise);
    const work = h.run("cases","stats","health","nwt");
    await rendered.promise;
    expect(h.state.refreshing).toBe(true);
    expect(h.applyCases).toHaveBeenCalledWith([{id:"case"}],false);
    h.state.scopeEpoch++;
    const snapshot = { observed_at: "2026-12-01T01:00:00Z", hospitals: [] };
    stats.resolve({ data: {today_total: 5} });
    health.resolve({ sources: {"test": { freshness:"stale" }} });
    nwt.resolve({ enabled:true, snapshot });
    await work;
    expect(h.applySummary).not.toHaveBeenCalled();
    expect(h.applyHealth).toHaveBeenCalledOnce();
    expect(h.syncNwtResources).toHaveBeenCalledWith(snapshot);
    expect(h.state.refreshing).toBe(false);
  });

  it("discards old-scope pages but still handles NWT rollback", async () => {
    const h = harness();
    h.getJson.mockResolvedValueOnce({ data:[{}], next_cursor:"old" });
    h.getNwtResources.mockResolvedValueOnce({ enabled:false });
    const work = h.run("cases","nwt");
    h.state.scopeEpoch++;
    await work;
    expect(h.applyCases).not.toHaveBeenCalled();
    expect(h.getJson).toHaveBeenCalledOnce();
    expect(h.hideNwtResourcePresentation).toHaveBeenCalledOnce();
  });

  it("does not replace a more recent NWT observation and hides resources on a fetch error", async () => {
    const h = harness();
    h.state.resourceSnapshot = { observed_at: "2026-12-01T01:05:00Z" };
    h.getNwtResources.mockResolvedValueOnce({ enabled:true, snapshot:{ observed_at:"2026-12-01T01:00:00Z" } }).mockRejectedValueOnce(new Error("503"));
    await h.run("nwt");
    expect(h.syncNwtResources).not.toHaveBeenCalled();
    await h.run("nwt");
    expect(h.showNwtResourceProblem).toHaveBeenCalledOnce();
    expect(h.recordRefreshResult).toHaveBeenLastCalledWith("nwt",false);
  });

  it.each([499,500,501])("preserves the last complete list at the page boundary (%i)", async (size) => {
    const h = harness();
    h.getJson.mockResolvedValueOnce({data:[{id:"before"}], next_cursor:null});
    await h.run("cases");
    for (let i = 0; i < size; i += 100) {
      h.getJson.mockResolvedValueOnce({data:Array.from({length:Math.min(100,size-i)},(_,j)=>({id:i+j})),next_cursor:i+100<size ? String(i+100) : null});
    }
    await h.run("cases");
    expect(h.getJson).toHaveBeenCalledTimes(6);
    if (size > 500) {
      expect(h.applyCases).toHaveBeenCalledOnce();
      expect(h.showError).toHaveBeenCalledWith(expect.stringMatching(/500.*12:34.*縣市/));
      expect(h.recordRefreshResult).toHaveBeenLastCalledWith("cases",false);
    } else {
      expect(h.applyCases.mock.calls[1]?.[0]).toHaveLength(size);
      expect(h.showError).not.toHaveBeenCalled();
    }
  });

  it("rejects missing continuation metadata without committing partial data", async () => {
    const h = harness();
    h.getJson.mockResolvedValueOnce({data:[{}],next_cursor:"next"}).mockResolvedValueOnce({data:[{}]});
    await h.run("cases");
    expect(h.applyCases).not.toHaveBeenCalled();
    expect(h.showError).toHaveBeenCalledOnce();
  });
});

describe("NWT upstream transport", () => {
  function load(body: Uint8Array | string, mime: string) {
    return fetchNwtOfficialResource(async () => new Response(body, {headers:{"content-type":mime}}), Date.now());
  }
  it("accepts JSON with parameters but rejects lookalike MIME types", async () => {
    const payload = JSON.stringify(fixture);
    await expect(load(payload,"Application/JSON; charset=utf-8")).resolves.toMatchObject({snapshot:{hospitals:expect.any(Array)}});
    await expect(load(payload,"application/jsonx")).rejects.toMatchObject({kind:"CONTENT_TYPE"});
    await expect(load(payload,"text/plain; note=application/json")).rejects.toMatchObject({kind:"CONTENT_TYPE"});
  });
  it("rejects invalid UTF-8 even in an ignored JSON field", async () => {
    const bytes = new TextEncoder().encode(JSON.stringify({extra:"X",...fixture}));
    bytes[bytes.indexOf(88)] = 255;
    await expect(load(bytes,"application/json")).rejects.toMatchObject({kind:"SCHEMA"});
  });
});
