import { HEALTH_PRESENTATION_JS } from "./health-presentation.ts";

export const HISTORY_DASHBOARD_JS = `(() => {
  "use strict";
  ${HEALTH_PRESENTATION_JS}
  const byId = (id) => document.getElementById(id); const PAGE_SIZE = 20;
  const state = { cases: [], page: 0, loading: false, sourceId: "", versions: [], nextBefore: null, liveSourceIds: new Set() };
  const statusLabels = { DISPATCHED:"已出動",ARRIVED_SCENE:"已到達",TRANSPORTING:"送醫中",LEFT_HOSPITAL:"已離院",RETURNING:"返隊中",RETURNED:"已返隊",UNKNOWN:"未知" };
  const statusClasses = { DISPATCHED:"status-dispatched",ARRIVED_SCENE:"status-arrived",TRANSPORTING:"status-transporting",LEFT_HOSPITAL:"status-left",RETURNING:"status-returning",RETURNED:"status-returned",UNKNOWN:"status-unknown" };
  const formatter = new Intl.DateTimeFormat("zh-TW", { timeZone:"Asia/Taipei",month:"2-digit",day:"2-digit",hour:"2-digit",minute:"2-digit",hourCycle:"h23" });
  function todayTaipei() { const shifted = new Date(Date.now() + 8 * 60 * 60 * 1000); return shifted.toISOString().slice(0, 10); }
  async function getJson(url) { const response = await fetch(url, { headers:{ Accept:"application/json" } }); const body = await response.json(); if (!response.ok) throw new Error(body && body.error ? body.error.message : "資料讀取失敗"); return body; }
  function showError(error) { const banner = byId("errorBanner"); banner.textContent = error instanceof Error ? error.message : "資料讀取失敗"; banner.hidden = false; }
  function textCell(label, value, detail) { const cell = document.createElement("td"); cell.dataset.label = label; const stack = document.createElement("span"); stack.className = "cell-stack"; const main = document.createElement("span"); main.textContent = value || "—"; stack.append(main); if (detail) { const small = document.createElement("small"); small.textContent = detail; stack.append(small); } cell.append(stack); return cell; }
  function statusCell(item) { const cell = document.createElement("td"); cell.dataset.label = "狀態"; const badge = document.createElement("span"); badge.className = "status-badge " + (statusClasses[item.normalized_status] || statusClasses.UNKNOWN); badge.textContent = item.raw_status || statusLabels[item.normalized_status] || "未知"; cell.append(badge); return cell; }
  function archiveCell(item) { const cell = document.createElement("td"); cell.dataset.label = "歸檔狀態"; const badge = document.createElement("span"); badge.className = "listing-badge" + (item.listing_state === "ACTIVE" ? "" : " listing-off"); badge.textContent = item.record_kind === "LIVE_UNRESOLVED" ? "清單觀測列" : item.listing_state === "ACTIVE" ? "官方列表可見" : "已歸檔"; cell.append(badge); return cell; }
  function renderCases() {
    const body = byId("historyRows"); body.replaceChildren(); const pageCount = Math.max(1, Math.ceil(state.cases.length / PAGE_SIZE)); state.page = Math.min(state.page, pageCount - 1);
    const visible = state.cases.slice(state.page * PAGE_SIZE, (state.page + 1) * PAGE_SIZE); const fragment = document.createDocumentFragment();
    visible.forEach((item) => { const row = document.createElement("tr"); row.append(textCell("受理時間",formatter.format(new Date(item.accepted_at))),textCell("縣市",item.municipality || item.jurisdiction_code || "—"),textCell("行政區／案類／案別",item.district || "未提供",(item.case_class || "未分類案類") + "／" + (item.case_type || "未分類案別")),textCell("地點",item.location || "未提供"),textCell("派遣分隊",(item.dispatch_units || []).join("、") || "未提供"),statusCell(item),archiveCell(item)); fragment.append(row); });
    if (!visible.length) { const row = document.createElement("tr"); const cell = document.createElement("td"); cell.colSpan = 7; cell.className = "empty-copy"; cell.textContent = state.loading ? "正在載入當日案件…" : "這一天沒有案件資料"; row.append(cell); fragment.append(row); }
    body.append(fragment); byId("historyCaseCount").textContent = state.cases.length + " 筆"; byId("historyPageIndicator").textContent = (state.page + 1) + " / " + pageCount;
    byId("historyPrevious").disabled = state.cases.length <= PAGE_SIZE; byId("historyNext").disabled = state.cases.length <= PAGE_SIZE;
  }
  function renderBars(targetId, values) { const target = byId(targetId); target.replaceChildren(); const entries = Object.entries(values || {}).sort((a,b) => b[1] - a[1]); const max = entries.reduce((value,entry) => Math.max(value,Number(entry[1])),0); if (!entries.length) { const empty = document.createElement("p"); empty.className = "empty-copy"; empty.textContent = "此日尚無資料"; target.append(empty); return; } entries.forEach(([label,count]) => { const row = document.createElement("div"); row.className = "bar-row"; const name = document.createElement("span"); name.textContent = statusLabels[label] || label; const bar = document.createElement("progress"); bar.max = max || 1; bar.value = Number(count); bar.setAttribute("aria-label", name.textContent + " " + count + " 件"); const value = document.createElement("span"); value.className = "bar-value"; value.textContent = count + " 件"; row.append(name,bar,value); target.append(row); }); }
  function scopedParams(values) { const params = new URLSearchParams(values); if (state.sourceId) params.set("source_id",state.sourceId); return params; }
  async function populateSources() { const meta = await getJson("/api/v1/meta"); const select = byId("historyScope"); const fragment = document.createDocumentFragment(); const all = document.createElement("option"); all.value = ""; all.textContent = "全台公開來源"; fragment.append(all); const sources = (meta.data.registered_sources || []).filter((source) => source.enabled); state.liveSourceIds = new Set(sources.filter((source) => source.identity_mode === "LIVE_UNRESOLVED").map((source) => source.id)); sources.forEach((source) => { const option = document.createElement("option"); option.value = source.id; option.textContent = source.municipality; fragment.append(option); }); select.replaceChildren(fragment); }
  async function loadAllCases(date) { let cursor = null; const cases = []; for (let page = 0; page < 10; page += 1) { const params = scopedParams({ date, limit:"100" }); if (cursor) params.set("cursor",cursor); const result = await getJson("/api/v1/cases?" + params.toString()); cases.push(...result.data); cursor = result.next_cursor; if (!cursor) break; } return cases; }
  function liveHistoryMode() { return state.liveSourceIds.has(state.sourceId); }
  async function loadLiveVersion(version) {
    const result = await getJson("/api/v1/cases/live-history/" + encodeURIComponent(version) + "?source_id=" + encodeURIComponent(state.sourceId));
    state.cases = result.data; state.page = 0; renderCases();
    byId("liveHistoryObserved").textContent = "本系統觀測時間：" + formatter.format(new Date(result.meta.observed_at)) + " · " + result.meta.row_count + " 列；僅為當次官方清單，無逐案永久歷程。";
  }
  async function loadLiveVersions(date, append) {
    const params = scopedParams({ date }); if (append && state.nextBefore) params.set("before",state.nextBefore);
    const result = await getJson("/api/v1/cases/live-history?" + params.toString());
    if (!append) state.versions = [];
    state.versions.push(...result.data); state.nextBefore = result.next_before;
    const selector = byId("liveHistoryVersion"); const selected = append ? selector.value : result.data[0]?.snapshot_version;
    const fragment = document.createDocumentFragment(); state.versions.forEach((version) => { const option = document.createElement("option"); option.value = version.snapshot_version; option.textContent = formatter.format(new Date(version.observed_at)) + " · " + version.row_count + " 列"; fragment.append(option); });
    selector.replaceChildren(fragment); if (selected) selector.value = selected;
    byId("liveHistoryOlder").hidden = !state.nextBefore;
    if (!append) { if (selected) await loadLiveVersion(selected); else { state.cases = []; renderCases(); byId("liveHistoryObserved").textContent = "此日尚無可回溯的清單版本；功能啟用前的快照無法補建。"; } }
  }
  async function loadDate(date) {
    if (state.loading) return; state.loading = true; state.page = 0; renderCases(); byId("errorBanner").hidden = true;
    try {
      const live = liveHistoryMode(); byId("liveHistoryControls").hidden = !live; byId("trackedHistorySummary").hidden = live; byId("trackedHistoryCharts").hidden = live;
      byId("historyTableTitle").textContent = live ? "當次官方清單" : "當日案件歸檔";
      if (live) { await loadLiveVersions(date, false); return; }
      const [stats, cases] = await Promise.all([getJson("/api/v1/stats/daily?" + scopedParams({ date }).toString()), loadAllCases(date)]); const data = stats.data; state.cases = cases;
      byId("historyTotal").textContent = String(data.total); byId("historyArchived").textContent = String(data.archived); byId("historyDateLabel").textContent = date + " · Asia/Taipei";
      byId("historyTopUnit").textContent = data.top_dispatch_unit ? data.top_dispatch_unit.name : "—"; byId("historyTopUnitCount").textContent = data.top_dispatch_unit ? data.top_dispatch_unit.count + " 次派遣" : "當日尚無資料";
      byId("historyTopDistrict").textContent = data.top_district ? data.top_district.name : "—"; byId("historyTopDistrictCount").textContent = data.top_district ? data.top_district.count + " 件" : "當日尚無資料";
      renderBars("historyDistrictChart",data.by_district); renderBars("historyClassChart",data.by_class); renderBars("historyTypeChart",data.by_type); renderBars("historyStatusChart",data.by_status);
    } catch (error) { state.cases = []; showError(error); }
    finally { state.loading = false; renderCases(); }
  }
  async function loadHealth() { try { const response = await fetch("/health",{headers:{Accept:"application/json"}}); renderHealthHeader(await response.json()); } catch { byId("systemState").textContent = "狀態無法取得"; } }
  const today = todayTaipei(); byId("historyDate").value = today; byId("historyDate").max = today;
  byId("dateForm").addEventListener("submit",(event) => { event.preventDefault(); void loadDate(byId("historyDate").value); });
  byId("historyScope").addEventListener("change",() => { state.sourceId = byId("historyScope").value; void loadDate(byId("historyDate").value); });
  byId("liveHistoryVersion").addEventListener("change",() => { void loadLiveVersion(byId("liveHistoryVersion").value).catch(showError); });
  byId("liveHistoryOlder").addEventListener("click",() => { void loadLiveVersions(byId("historyDate").value,true).catch(showError); });
  byId("historyPrevious").addEventListener("click",() => { const pages = Math.max(1,Math.ceil(state.cases.length / PAGE_SIZE)); state.page = state.page > 0 ? state.page - 1 : pages - 1; renderCases(); });
  byId("historyNext").addEventListener("click",() => { const pages = Math.max(1,Math.ceil(state.cases.length / PAGE_SIZE)); state.page = state.page + 1 < pages ? state.page + 1 : 0; renderCases(); });
  void populateSources().then(() => { const source = new URLSearchParams(location.search).get("source_id"); if (source && Array.from(byId("historyScope").options).some((option) => option.value === source)) { state.sourceId = source; byId("historyScope").value = source; } return loadDate(today); }).catch(showError); void loadHealth();
})();`;
