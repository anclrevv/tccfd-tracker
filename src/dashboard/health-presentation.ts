// Presentation only: warnings and severity remain authoritative in /health.
// Shared by all dashboard pages, without adding a public diagnostic control.
export const HEALTH_PRESENTATION_JS = `
  function healthPresentation(data) {
    const summary = data.public_status || {};
    const sources = Object.values(data.sources || {});
    const total = summary.enabled_sources ?? sources.length;
    const healthy = summary.healthy_sources ?? sources.filter((source) => source.status === "healthy").length;
    const ingestion = data.ingestion_status || {};
    const interrupted = healthy < total || (Number.isFinite(ingestion.healthy_sources) && ingestion.healthy_sources < ingestion.enabled_sources);
    const reasons = [...(summary.reasons || []),...(ingestion.reasons || [])];
    const recentReasons = ["parser_failures_recent","schema_failures_recent","identity_ambiguity_recent","not_listed_storm_suspected","case_created_storm_suspected","reappearance_churn_suspected"];
    const qualityReasons = [...recentReasons,"unknown_status_spike","row_count_collapse","row_count_spike","duplicate_source_keys","geocode_failure_spike"];
    const recentOnly = reasons.length > 0 && reasons.every((reason) => recentReasons.includes(reason));
    const qualityOnly = reasons.length > 0 && reasons.every((reason) => qualityReasons.includes(reason));
    const amber = data.status !== "healthy";
    const qualifier = !amber ? "" : interrupted ? " · 同步需注意" : recentOnly ? " · 近期品質警示" : qualityOnly ? " · 資料品質警示" : " · 系統警示";
    return {amber, text:healthy+" / "+total+" 來源正常"+qualifier,
      title: interrupted ? "部分來源同步異常" : amber ? "同步正常，仍有警示" : "來源運作正常",
      explanation: interrupted ? "部分來源目前延遲或同步失敗，請查看下方來源狀態。" : amber ? "目前來源同步正常，但"+(qualityOnly?"資料品質":"系統")+"指標仍觸發警示。近期紀錄與累計資料指標不同，詳見下方說明；成功同步不代表警示已解決。" : "目前來源同步正常，沒有觸發系統警示。"};
  }
  function renderHealthHeader(data) {
    const view = healthPresentation(data); const link = document.getElementById("systemState");
    if (link) { link.textContent=view.text; link.title=view.explanation; link.classList.toggle("is-degraded",view.amber); }
    const dot = document.querySelector(".header-status .live-dot"); if (dot) dot.classList.toggle("degraded",view.amber);
    return view;
  }
  function qualityWarningView(code,source) {
    const q=source.quality||{}, hours=q.window_hours||24;
    const recent={parser_failures_recent:["曾無法讀取案件格式",q.parser_failures],schema_failures_recent:["曾遇到來源格式不符",q.schema_failures],identity_ambiguity_recent:["案件識別需覆核",(q.events||{}).IDENTITY_AMBIGUITY],not_listed_storm_suspected:["列表案件大量離開，待覆核",(q.events||{}).CASE_NOT_LISTED],case_created_storm_suspected:["新增案件數偏高，待覆核",(q.events||{}).CASE_CREATED],reappearance_churn_suspected:["案件反覆出現，待覆核",(q.events||{}).CASE_REAPPEARED]};
    if (recent[code]) return {title:recent[code][0],detail:"最近 "+hours+" 小時 · "+(recent[code][1]??"未提供")+" 次；紀錄移出時間窗後自動清除。最新同步"+(source.operational_status==="HEALTHY"?"正常":"需注意")+"，不代表品質問題已解決。"};
    if (code==="unknown_status_spike") return {title:"部分官方狀態尚未對應",detail:"累計已儲存案件 "+((q.cases||{}).unknown_statuses??"—")+" / "+((q.cases||{}).total??"—")+" 筆；不是來源中斷，也不是僅近 24 小時。比例降至 50% 以下或總數不足 5 筆時清除。"};
    if (code==="row_count_collapse"||code==="row_count_spike") return {title:code==="row_count_collapse"?"最新列表案件數明顯下降":"最新列表案件數明顯增加",detail:"最新成功觀測 "+((q.rows||{}).latest??"—")+" 筆，中位數 "+((q.rows||{}).median??"—")+" 筆（最近最多 24 輪）。目前觸發比較門檻，需覆核，不等同已證實遺失案件；後續不再達門檻時清除。"};
    if (code==="duplicate_source_keys") return {title:"案件識別鍵重複",detail:"目前累計重複 "+((q.cases||{}).duplicate_source_keys??"—")+" 筆；重複數歸零才清除。"};
    if (code==="geocode_failure_spike") return {title:"部分地點定位失敗",detail:"目前定位快取失敗 "+((q.geocoding||{}).failed??"—")+" 筆；少於 5 筆時清除。"};
    if (code==="consecutive_failures") return {title:"來源連續同步失敗",detail:"目前連續 "+(q.consecutive_failures??"—")+" 次；需等待真實成功觀測恢復。"};
    return {title:"其他系統警示",detail:"請依技術代碼進一步確認，未推定為歷史或已解決。"};
  }
`;
