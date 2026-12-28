import { HEALTH_PRESENTATION_JS } from "./health-presentation.ts";

export const ANALYTICS_DASHBOARD_JS = `(() => {
  "use strict";
  ${HEALTH_PRESENTATION_JS}
  const byId = (id) => document.getElementById(id);
  const statusLabels = { DISPATCHED:"已出動",ARRIVED_SCENE:"已到達",TRANSPORTING:"送醫中",LEFT_HOSPITAL:"已離院",RETURNING:"返隊中",RETURNED:"已返隊",UNKNOWN:"未知狀態" };
  const eventLabels = { CASE_CREATED:"首次觀察",STATUS_CHANGED:"狀態更新",UNITS_CHANGED:"派遣更新",LOCATION_CHANGED:"地點更新",CASE_NOT_LISTED:"離開即時列表",CASE_REAPPEARED:"重新出現",IDENTITY_AMBIGUITY:"識別待確認" };
  const weekdayLabels = { 0:"週日",1:"週一",2:"週二",3:"週三",4:"週四",5:"週五",6:"週六" };
  const state = { loading:false, displayed:"", sourceId:"" };

  async function getJson(url) {
    const response = await fetch(url,{ signal:AbortSignal.timeout(45000), headers:{ Accept:"application/json", "X-Requested-With":"XMLHttpRequest" } });
    if (response.status === 401 || response.status === 403) throw Object.assign(new Error("登入已逾時，請重新整理頁面以重新登入。"),{authRequired:true});
    if (!(response.headers.get("content-type") || "").includes("application/json")) throw new Error("登入狀態無法確認，請重新整理頁面。");
    const body = await response.json();
    if (!response.ok) throw new Error(body?.error?.message || "分析資料讀取失敗");
    return body;
  }
  function showError(error) { const banner = byId("errorBanner"); banner.textContent = error instanceof Error ? error.message : "分析資料讀取失敗"; banner.hidden = false; }
  function scopedParams(values) { const params = new URLSearchParams(values); if (state.sourceId) params.set("source_id",state.sourceId); return params; }
  async function populateSources() { const meta = await getJson("/api/v1/meta"); const select = byId("analyticsScope"); const fragment = document.createDocumentFragment(); const all = document.createElement("option"); all.value = ""; all.textContent = "全台公開來源"; fragment.append(all); (meta.data.registered_sources || []).filter((source) => source.enabled && source.identity_mode !== "LIVE_UNRESOLVED").forEach((source) => { const option = document.createElement("option"); option.value = source.id; option.textContent = source.municipality; fragment.append(option); }); select.replaceChildren(fragment); }
  function entries(values, labels) { return Object.entries(values || {}).map(([label,count]) => [labels && labels[label] ? labels[label] : label,Number(count)]).sort((a,b) => b[1] - a[1] || String(a[0]).localeCompare(String(b[0]),"zh-TW")); }
  function renderBars(targetId, values, labels) {
    const target = byId(targetId); target.replaceChildren(); const rows = entries(values,labels); const max = rows.reduce((value,row) => Math.max(value,row[1]),0);
    if (!rows.length) { const empty = document.createElement("p"); empty.className = "empty-copy"; empty.textContent = "期間內尚無資料"; target.append(empty); return; }
    const collapsible = ["analyticsDistrictChart","analyticsTypeChart","analyticsUnitChart"].includes(targetId) && rows.length > 8;
    const toggle = document.createElement("button");
    function draw(expanded) {
      const fragment = document.createDocumentFragment();
      (expanded ? rows : rows.slice(0,8)).forEach(([label,count]) => { const row = document.createElement("div"); row.className = "bar-row"; const name = document.createElement("span"); name.textContent = label; const bar = document.createElement("progress"); bar.max = max || 1; bar.value = count; bar.setAttribute("aria-label",label + " " + count + " 件"); const value = document.createElement("span"); value.className = "bar-value"; value.textContent = count + " 件"; row.append(name,bar,value); fragment.append(row); });
      if (collapsible) {
        toggle.textContent = expanded ? "收合至前 8 項" : "顯示全部 " + rows.length + " 項";
        toggle.setAttribute("aria-expanded",String(expanded));
        fragment.append(toggle);
      }
      target.replaceChildren(fragment);
    }
    toggle.type = "button";
    toggle.className = "button button-quiet";
    toggle.addEventListener("click",() => {
      draw(toggle.getAttribute("aria-expanded") !== "true");
      toggle.focus({preventScroll:true});
    });
    draw(!collapsible);
  }
  function dateSequence(startDate, days) { const start = Date.parse(startDate + "T00:00:00.000Z"); return Array.from({length:days},(_,index) => new Date(start + index * 86400000).toISOString().slice(0,10)); }
  function renderTrend(data) {
    const target = byId("trendChart"); target.replaceChildren(); const lookup = new Map((data.daily || []).map((item) => [item.date,Number(item.count)])); const dates = dateSequence(data.range.start_date,data.range.days); const values = dates.map((date) => lookup.get(date) || 0); const max = Math.max(1,...values); const fragment = document.createDocumentFragment();
    dates.forEach((date,index) => { const item = document.createElement("div"); item.className = "trend-column"; item.title = date + "：" + values[index] + " 件"; item.setAttribute("aria-label",item.title); const value = document.createElement("strong"); value.textContent = String(values[index]); const bar = document.createElement("span"); bar.className = "trend-bar"; bar.style.setProperty("--bar-size",String((values[index] / max) * 100) + "%"); const label = document.createElement("small"); label.textContent = date.slice(5).replace("-","/"); item.append(value,bar,label); fragment.append(item); }); target.append(fragment); byId("trendCaption").textContent = data.range.start_date + " → " + data.range.end_date;
  }
  function renderHours(values) {
    const target = byId("hourChart"); target.replaceChildren(); const counts = Array.from({length:24},(_,hour) => Number(values[String(hour).padStart(2,"0")] || 0)); const max = Math.max(1,...counts); const fragment = document.createDocumentFragment();
    counts.forEach((count,hour) => { const item = document.createElement("div"); item.className = "hour-column"; item.title = String(hour).padStart(2,"0") + ":00–" + String((hour + 1) % 24).padStart(2,"0") + ":00：" + count + " 件"; item.setAttribute("aria-label",item.title); const value = document.createElement("strong"); value.textContent = String(count); const bar = document.createElement("span"); bar.className = "hour-bar"; bar.style.setProperty("--bar-size",String((count / max) * 100) + "%"); const label = document.createElement("small"); label.textContent = hour % 3 === 0 ? String(hour).padStart(2,"0") : ""; item.append(value,bar,label); fragment.append(item); }); target.append(fragment);
  }
  function topEntry(values) { return entries(values)[0] || null; }
  function qualityItem(term,value,detail) { const wrap = document.createElement("div"); const dt = document.createElement("dt"); dt.textContent = term; const dd = document.createElement("dd"); dd.textContent = value; const small = document.createElement("small"); small.textContent = detail; wrap.append(dt,dd,small); return wrap; }
  function renderQuality(data) {
    const target = byId("qualitySummary"); target.replaceChildren(); const quality = data.quality || {}; const reliability = data.reliability || {}; const successRate = reliability.total_runs ? Math.round((reliability.completed_runs / reliability.total_runs) * 100) + "%" : "—";
    target.append(
      qualityItem("未知狀態",String(quality.unknown_status || 0) + " 件","保留官方原始狀態文字"),
      qualityItem("缺少行政區",String(quality.missing_district || 0) + " 件","未由地址辨識出行政區"),
      qualityItem("來源歸檔",String(quality.archived || 0) + " 件","已不在官方即時列表"),
      qualityItem("抓取成功率",successRate,"期間內完整完成的排程"),
      qualityItem("抓取失敗",String(reliability.failed_runs || 0) + " 次","不包含 lease contention 跳過"),
      qualityItem("平均來源列數",reliability.average_row_count == null ? "—" : Number(reliability.average_row_count).toFixed(1),"每次成功抓取")
    );
  }
  function setSummary(data) {
    const district = topEntry(data.by_district); const hour = topEntry(data.by_hour);
    byId("analyticsTotal").textContent = String(data.total); byId("analyticsRange").textContent = data.range.start_date + " → " + data.range.end_date;
    byId("analyticsAverage").textContent = (data.total / data.range.days).toFixed(1);
    byId("analyticsPeakHour").textContent = hour ? hour[0] + ":00" : "—"; byId("analyticsPeakHourCount").textContent = hour ? hour[1] + " 件" : "依受理時間";
    byId("analyticsTopDistrict").textContent = district ? district[0] : "—"; byId("analyticsTopDistrictCount").textContent = district ? district[1] + " 件" : "期間統計";
  }
  const form = byId("analyticsForm");
  const button = form.querySelector("button");
  const scope = byId("analyticsScope"), days = byId("analyticsDays");
  const feedback = byId("analyticsFeedback");
  function describeSelection() {
    return scope.selectedOptions[0].textContent + " · 最近 " + days.value + " 天";
  }
  function explain() {
    feedback.textContent = !state.displayed ? "選擇資料範圍及期間後，按「查詢分析」。"
      : "目前顯示 " + state.displayed + (state.displayed === describeSelection()
        ? "。同條件的結果最多保留 60 秒。" : "。條件已變更，請按「查詢分析」更新。");
  }
  async function loadAnalytics() {
    if (state.loading || button.disabled) return;
    state.sourceId = scope.value;
    state.loading = button.disabled = scope.disabled = days.disabled = true;
    byId("errorBanner").hidden = true;
    feedback.textContent = "正在查詢 " + describeSelection() + "…";
    try {
      const result = await getJson("/api/v1/archive/stats/analytics?" + scopedParams({ days:days.value }).toString());
      const data = result.data; setSummary(data); renderTrend(data); renderHours(data.by_hour || {}); renderBars("weekdayChart",data.by_weekday,weekdayLabels); renderBars("analyticsClassChart",data.by_class); renderBars("analyticsDistrictChart",data.by_district); renderBars("analyticsTypeChart",data.by_type); renderBars("analyticsUnitChart",data.by_unit); renderBars("analyticsStatusChart",data.by_status,statusLabels); renderBars("analyticsEventChart",data.events,eventLabels); renderQuality(data);
      byId("analyticsSummary").hidden = byId("analyticsCharts").hidden = false;
      state.displayed = describeSelection();
    }
    catch (error) {
      if (error.authRequired) {
        state.displayed = "";
        byId("analyticsSummary").hidden = byId("analyticsCharts").hidden = true;
      }
      showError(error);
    } finally {
      state.loading = button.disabled = scope.disabled = days.disabled = false;
      explain();
    }
  }
  async function loadHealth() { try { const response = await fetch("/health",{ cache:"no-store",headers:{Accept:"application/json"} }); const health = await response.json(); if (!health.public_status) throw new Error("Invalid health response"); renderHealthHeader(health); } catch { byId("systemState").textContent = "狀態無法取得"; } }
  form.addEventListener("submit",(event) => { event.preventDefault(); void loadAnalytics(); });
  form.addEventListener("change", explain);
  void populateSources().then(() => {
    button.disabled = false;
    explain();
  }).catch((error) => { feedback.hidden = true; showError(error); }).finally(loadHealth);
})();`;
