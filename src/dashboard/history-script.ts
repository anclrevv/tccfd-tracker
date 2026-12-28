import { HISTORY_STATUS_LABELS } from "../api/history-filter.ts";
import { HISTORY_FILTER_JS } from "./history-filter.ts";
import { HEALTH_PRESENTATION_JS } from "./health-presentation.ts";

export const HISTORY_DASHBOARD_JS = `(() => {
  "use strict";
  ${HEALTH_PRESENTATION_JS}
  ${HISTORY_FILTER_JS}
  const byId = (id) => document.getElementById(id); const PAGE_SIZE = 20;
  const state = { cases: [], page: 0, loading: false, queried: false, filters:null, pageStarts:[], nextCursor:null, scanned:0, queryGeneration: 0, versionRequest: 0, sourceId: "", versions: [], nextBefore: null, liveSourceIds: new Set(), details: new Map(), detailLoading: new Set() };
  const statusLabels = ${JSON.stringify(HISTORY_STATUS_LABELS)};
  const statusClasses = { DISPATCHED:"status-dispatched",ARRIVED_SCENE:"status-arrived",TRANSPORTING:"status-transporting",LEFT_HOSPITAL:"status-left",RETURNING:"status-returning",RETURNED:"status-returned",UNKNOWN:"status-unknown" };
  const formatter = new Intl.DateTimeFormat("zh-TW", { timeZone:"Asia/Taipei",month:"2-digit",day:"2-digit",hour:"2-digit",minute:"2-digit",second:"2-digit",hourCycle:"h23" });
  function todayTaipei() { const shifted = new Date(Date.now() + 8 * 60 * 60 * 1000); return shifted.toISOString().slice(0, 10); }
  async function getJson(url,payload) {
    const headers = {Accept:"application/json","X-Requested-With":"XMLHttpRequest"};
    const options = {signal:AbortSignal.timeout(45000),headers};
    if (payload) { headers["Content-Type"] = "application/json"; options.method = "POST"; options.body = JSON.stringify(payload); }
    const response = await fetch(url,options);
    if (response.status === 401 || response.status === 403) {
      clearResultsForChangedConditions();
      setFeedback("");
      const error = new Error("登入已逾時，請重新整理頁面以重新登入。");
      showError(error);
      throw error;
    }
    if (!(response.headers.get("content-type") || "").includes("application/json")) throw new Error("登入狀態無法確認，請重新整理頁面。"); const body = await response.json(); if (!response.ok) throw new Error(body?.error?.message || "資料讀取失敗"); return body; }
  function showError(error) { const banner = byId("errorBanner"); banner.textContent = error instanceof Error ? error.message : "資料讀取失敗"; banner.hidden = false; }
  function textCell(label, value, detail) { const cell = document.createElement("td"); cell.dataset.label = label; const stack = document.createElement("span"); stack.className = "cell-stack"; const main = document.createElement("span"); main.textContent = value || "—"; stack.append(main); if (detail) { const small = document.createElement("small"); small.textContent = detail; stack.append(small); } cell.append(stack); return cell; }
  function statusCell(item) { const cell = document.createElement("td"); cell.dataset.label = "狀態"; const badge = document.createElement("span"); badge.className = "status-badge " + (statusClasses[item.normalized_status] || statusClasses.UNKNOWN); badge.textContent = item.raw_status || statusLabels[item.normalized_status] || "未知"; cell.append(badge); return cell; }
  function archiveCell(item) { const cell = document.createElement("td"); cell.dataset.label = "歸檔狀態"; const badge = document.createElement("span"); badge.className = "listing-badge" + (item.listing_state === "ACTIVE" ? "" : " listing-off"); badge.textContent = item.record_kind === "LIVE_UNRESOLVED" ? "清單觀測列" : item.listing_state === "ACTIVE" ? "官方列表可見" : "已歸檔"; cell.append(badge); return cell; }
  function eventValue(value, type) { if (value === null || value === undefined || value === "") return "未提供"; try { const parsed = typeof value === "string" ? JSON.parse(value) : value; if (type === "STATUS_CHANGED" && parsed && typeof parsed === "object" && !Array.isArray(parsed)) { const raw = parsed.raw || ""; const normalized = parsed.normalized || ""; return String(raw || statusLabels[normalized] || normalized || "未提供"); } if (Array.isArray(parsed)) return parsed.map((entry) => String(entry)).join("、") || "未提供"; if (parsed && typeof parsed === "object") return JSON.stringify(parsed); return String(parsed); } catch { return String(value); } }
  function eventLabel(type) { return ({ CASE_CREATED:"首次觀察到案件",STATUS_CHANGED:"狀態變更",UNITS_CHANGED:"派遣分隊變更",LOCATION_CHANGED:"地點變更",CASE_NOT_LISTED:"離開即時列表",CASE_REAPPEARED:"案件重新出現",IDENTITY_AMBIGUITY:"身分辨識需留意",MAP_POSITION_UPDATED:"定位更新" })[type] || "資料變更"; }
  function renderTimeline(events) { const list = document.createElement("ol"); list.className = "history-timeline"; (Array.isArray(events) ? events : []).forEach((event) => { const item = document.createElement("li"); item.className = "history-timeline-item"; const time = document.createElement("time"); const observed = typeof event.observed_at === "string" ? event.observed_at : ""; time.dateTime = observed; const date = observed ? new Date(observed) : null; time.textContent = date && !Number.isNaN(date.getTime()) ? formatter.format(date) : "時間未提供"; const body = document.createElement("div"); const type = String(event.event_type || ""); const title = document.createElement("strong"); title.textContent = eventLabel(type); body.append(title); if (type === "CASE_CREATED") { const note = document.createElement("p"); note.className = "history-change"; note.textContent = "系統首次在官方公開列表中觀察到此案件。"; body.append(note); } else if (type === "UNITS_CHANGED") { let oldUnits = [], newUnits = [], unitsValid = false; try { oldUnits = JSON.parse(event.old_value); newUnits = JSON.parse(event.new_value); unitsValid = Array.isArray(oldUnits) && Array.isArray(newUnits) && oldUnits.every((unit) => typeof unit === "string") && newUnits.every((unit) => typeof unit === "string"); } catch {} if (unitsValid) { const added = newUnits.filter((unit) => !oldUnits.includes(unit)); const removed = oldUnits.filter((unit) => !newUnits.includes(unit)); if (added.length) { const change = document.createElement("p"); change.className = "history-change"; change.textContent = "新增：" + added.join("、"); body.append(change); } if (removed.length) { const change = document.createElement("p"); change.className = "history-change"; change.textContent = "移除：" + removed.join("、"); body.append(change); } if (!added.length && !removed.length && oldUnits.join("|") !== newUnits.join("|")) { const change = document.createElement("p"); change.className = "history-change"; change.textContent = "順序：派遣分隊順序調整（內容相同）"; body.append(change); } } else { const fallback = document.createElement("p"); fallback.className = "history-change"; fallback.textContent = "此筆歷史紀錄未保存完整變更內容。"; body.append(fallback); } } else if (event.old_value !== null && event.old_value !== undefined || event.new_value !== null && event.new_value !== undefined) { const change = document.createElement("p"); change.className = "history-change"; change.textContent = (event.old_value === null || event.old_value === undefined ? "—" : eventValue(event.old_value,type)) + " → " + (event.new_value === null || event.new_value === undefined ? "—" : eventValue(event.new_value,type)); body.append(change); } item.append(time,body); list.append(item); }); if (!list.children.length) { const empty = document.createElement("li"); empty.className = "empty-copy"; empty.textContent = "目前沒有可顯示的案件事件。"; list.append(empty); } return list; }
  // Keep draft text with the original revision in memory only, never in browser storage.
  const drafts = new Map();
  window.addEventListener("beforeunload",(event) => {
    if (drafts.size) { event.preventDefault(); event.returnValue = true; }
  });
  async function appendCaseNote(container, caseId) {
    const section = document.createElement("section"); section.className = "case-note";
    const label = document.createElement("label"); label.textContent = "案件備註（登入者共用）";
    const field = document.createElement("textarea"); field.rows = 3; field.maxLength = 2000; field.disabled = true; label.append(field);
    const save = document.createElement("button"); save.type = "button"; save.className = "button button-quiet"; save.textContent = "儲存備註"; save.disabled = true;
    const message = document.createElement("p"); message.setAttribute("role","status"); message.textContent = "正在載入備註…";
    section.append(label,save,message); container.append(section);
    const url = "/api/v1/archive/cases/" + encodeURIComponent(caseId) + "/note"; let revision = 0;
    let original = "";
    try {
      const result = await getJson(url);
      const draft = drafts.get(caseId);
      original = result.data.note || "";
      revision = draft?.revision ?? Number(result.data.revision);
      field.value = draft?.text ?? original;
      field.disabled = false;
      save.disabled = false;
      message.textContent = draft ? "已還原未儲存的草稿" : result.data.updated_at ? "最近儲存：" + formatter.format(new Date(result.data.updated_at)) : "尚無備註";
    }
    catch { message.textContent = "備註無法載入，請確認已登入並稍後重試。"; return; }
    field.addEventListener("input",() => {
      if (original === field.value) drafts.delete(caseId);
      else drafts.set(caseId,{text:field.value,revision});
      message.textContent = drafts.has(caseId) ? "尚未儲存，離開頁面將捨棄草稿。" : "沒有變更";
    });
    save.addEventListener("click",async () => { save.disabled = true; field.disabled = true; message.textContent = "正在儲存…";
      try { const response = await fetch(url,{method:"PUT",signal:AbortSignal.timeout(30000),headers:{"Content-Type":"application/json","Accept":"application/json","X-Requested-With":"XMLHttpRequest"},body:JSON.stringify({note:field.value,revision})});
        if (response.status === 409) { message.textContent = "備註已有更新，請先複製草稿，再重新整理頁面查看。"; return; }
        if (!response.ok) throw new Error("save_failed"); const result = await response.json(); const draft = drafts.get(caseId);
        if (draft?.text === field.value && draft.revision === revision) drafts.delete(caseId);
        revision = Number(result.data.revision);
        original = field.value;
        message.textContent = "已儲存";
      } catch { message.textContent = "儲存失敗，請確認登入狀態後重試。"; } finally { save.disabled = false; field.disabled = false; }
    });
  }
  async function toggleTimeline(item, row) { if (item.record_kind === "LIVE_UNRESOLVED" || !item.id) return; const key = String(item.id); const existing = state.details.get(key); if (existing) { existing.hidden = !existing.hidden; const button = row.querySelector(".history-detail-button"); if (button) { button.setAttribute("aria-expanded", String(!existing.hidden)); button.textContent = existing.hidden ? "查看事件與備註" : "收合事件與備註"; } return; } if (state.detailLoading.has(key)) return; state.detailLoading.add(key); const detailRow = document.createElement("tr"); const detailCell = document.createElement("td"); detailCell.colSpan = 8; detailCell.className = "history-detail-cell"; detailCell.textContent = "正在載入案件事件…"; detailRow.append(detailCell); row.after(detailRow); try { const result = await getJson("/api/v1/cases/" + encodeURIComponent(key) + "/events"); if (!detailRow.isConnected) return; detailCell.replaceChildren(renderTimeline(result.data)); void appendCaseNote(detailCell, key); if (result.meta && result.meta.has_more) { const note = document.createElement("p"); note.className = "timeline-note"; note.textContent = "為維持頁面效能，目前僅顯示較早的 " + (Number(result.meta.event_history_limit) || (result.data || []).length) + " 筆歷程。"; detailCell.append(note); } state.details.set(key, detailRow); const button = row.querySelector(".history-detail-button"); if (button) { button.setAttribute("aria-expanded", "true"); button.textContent = "收合事件與備註"; } } catch (error) { if (!detailRow.isConnected) return; detailCell.textContent = error instanceof Error ? error.message : "案件事件讀取失敗"; state.details.set(key, detailRow); } finally { state.detailLoading.delete(key); } }
  function filteredCases() {
    return filterHistoryCases(state.cases,byId("historyKeyword").value,byId("historyStatus").value,byId("historyListing").value,statusLabels);
  }
  function renderCases() {
    const body = byId("historyRows"); body.replaceChildren(); state.details.clear();
    const live = liveHistoryMode();
    const filtered = live ? filteredCases() : state.cases;
    const pageCount = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
    if (live) state.page = Math.min(state.page, pageCount - 1);
    const visible = live ? filtered.slice(state.page * PAGE_SIZE,(state.page + 1) * PAGE_SIZE) : filtered;
    const fragment = document.createDocumentFragment();
    visible.forEach((item) => { const row = document.createElement("tr"); row.append(textCell("受理時間",formatter.format(new Date(item.accepted_at))),textCell("縣市",item.municipality || item.jurisdiction_code || "—"),textCell("行政區／案類／案別",item.district || "未提供",(item.case_class || "未分類案類") + "／" + (item.case_type || "未分類案別")),textCell("地點",item.location || "未提供"),textCell("派遣分隊",(item.dispatch_units || []).join("、") || "未提供"),statusCell(item),archiveCell(item)); const action = document.createElement("td"); action.dataset.label = "事件歷程"; if (item.record_kind === "LIVE_UNRESOLVED") { action.textContent = "僅保存版本"; } else { const button = document.createElement("button"); button.type = "button"; button.className = "button button-quiet history-detail-button"; button.textContent = "查看事件與備註"; button.setAttribute("aria-expanded", "false"); button.addEventListener("click", () => void toggleTimeline(item, row)); action.append(button); } row.append(action); fragment.append(row); });
    if (!visible.length) {
      const row = document.createElement("tr"); const cell = document.createElement("td");
      cell.colSpan = 8; cell.className = "empty-copy";
      cell.textContent = state.loading ? "正在載入當日案件…" : !state.queried ? "請設定條件後按「查詢紀錄」查詢"
        : state.nextCursor ? "此批次沒有符合的案件，請按「繼續搜尋」查詢較早資料。"
        : !live && state.page ? "已搜尋到當日最早資料，此批次無符合案件。" : "沒有符合篩選條件的案件";
      row.append(cell); fragment.append(row);
    }
    body.append(fragment);
    byId("historyCaseCount").textContent = live ? "符合 " + filtered.length + " / 已載入 " + state.cases.length + " 筆"
      : "本頁 " + state.cases.length + " 筆" + (state.filters?.keyword ? " · 已檢查此批 " + state.scanned + " 筆" : "");
    byId("historyPageIndicator").textContent = live ? (state.page + 1) + " / " + pageCount : "第 " + (state.page + 1) + " 頁";
    const pending = !live && state.filters && JSON.stringify(state.filters) !== JSON.stringify(currentFilters());
    byId("historyPrevious").disabled = state.loading || pending || state.page === 0;
    byId("historyNext").disabled = state.loading || pending || (live ? state.page >= pageCount - 1 : !state.nextCursor);
    byId("historyNext").textContent = !live && state.nextCursor && state.filters?.keyword ? "繼續搜尋" : "下一頁";
  }
  function renderBars(targetId, values) { const target = byId(targetId); target.replaceChildren(); const entries = Object.entries(values || {}).sort((a,b) => b[1] - a[1]); const max = entries.reduce((value,entry) => Math.max(value,Number(entry[1])),0); if (!entries.length) { const empty = document.createElement("p"); empty.className = "empty-copy"; empty.textContent = "此日尚無資料"; target.append(empty); return; } entries.forEach(([label,count]) => { const row = document.createElement("div"); row.className = "bar-row"; const name = document.createElement("span"); name.textContent = statusLabels[label] || label; const bar = document.createElement("progress"); bar.max = max || 1; bar.value = Number(count); bar.setAttribute("aria-label", name.textContent + " " + count + " 件"); const value = document.createElement("span"); value.className = "bar-value"; value.textContent = count + " 件"; row.append(name,bar,value); target.append(row); }); }
  function scopedParams(values, sourceId = state.sourceId) { const params = new URLSearchParams(values); if (sourceId) params.set("source_id",sourceId); return params; }
  async function populateSources() { const meta = await getJson("/api/v1/meta"); const select = byId("historyScope"); const fragment = document.createDocumentFragment(); const all = document.createElement("option"); all.value = ""; all.textContent = "全台公開來源"; fragment.append(all); const sources = (meta.data.registered_sources || []).filter((source) => source.enabled); state.liveSourceIds = new Set(sources.filter((source) => source.identity_mode === "LIVE_UNRESOLVED").map((source) => source.id)); sources.forEach((source) => { const option = document.createElement("option"); option.value = source.id; option.textContent = source.municipality; fragment.append(option); }); select.replaceChildren(fragment); }
  const filterFields = ["historyKeyword","historyStatus","historyListing"];
  const searchNote = "依受理時間分批搜尋，摘要及圖表仍為整日統計。";
  function currentFilters() {
    return {keyword:byId("historyKeyword").value.trim(),status:byId("historyStatus").value,listing:byId("historyListing").value};
  }
  function setPageBusy(busy) {
    state.loading = busy;
    submit.disabled = busy || !sourcesReady;
    for (const id of [...filterFields,"historyClearFilters","historyApplyFilters"]) byId(id).disabled = busy;
    if (busy) byId("historyNext").disabled = byId("historyPrevious").disabled = true;
    byId("historyRows").setAttribute("aria-busy",String(busy));
  }
  async function readPage(date, sourceId, filters, cursor) {
    return getJson("/api/v1/archive/cases?" + scopedParams({ date },sourceId).toString(),{...filters,cursor});
  }
  function commitPage(result, page, cursor, filters) {
    state.filters = filters;
    state.cases = result.data;
    state.nextCursor = result.next_cursor;
    state.page = page;
    state.pageStarts.length = page;
    state.pageStarts.push(cursor);
    state.scanned = result.meta.scanned;
    byId("historyFilterNote").textContent = searchNote;
  }
  async function loadPage(page) {
    if (state.loading || !state.queried || liveHistoryMode()) return;
    const filters = page === 0 ? currentFilters() : state.filters;
    const cursor = page === 0 ? null : page > state.page ? state.nextCursor : state.pageStarts[page];
    if (page && !cursor) return;
    const generation = ++state.queryGeneration;
    setPageBusy(true);
    setFeedback("正在搜尋當日案件…");
    byId("errorBanner").hidden = true;
    try {
      const result = await readPage(byId("historyDate").value,state.sourceId,filters,cursor);
      if (generation === state.queryGeneration) commitPage(result,page,cursor,filters);
    } catch (error) {
      if (generation !== state.queryGeneration) return;
      showError(error);
      byId("historyFilterNote").textContent = "查詢失敗，清單保留上次成功的結果。";
    } finally {
      if (generation === state.queryGeneration) { setPageBusy(false); setFeedback(""); renderCases(); }
    }
  }
  function applyFilters() {
    if (liveHistoryMode()) { state.page = 0; renderCases(); }
    else void loadPage(0);
  }
  function liveHistoryMode() { return state.liveSourceIds.has(state.sourceId); }
  const submit = byId("dateForm").querySelector("button");
  function setFeedback(message) {
    byId("historyFeedback").textContent = message;
    byId("historyFeedback").hidden = !message;
  }
  async function loadLiveVersion(version, sourceId = state.sourceId, generation = state.queryGeneration) {
    const request = ++state.versionRequest;
    const current = () => generation === state.queryGeneration && request === state.versionRequest;
    byId("historyResults").hidden = true;
    byId("liveHistoryObserved").textContent = "正在讀取此版本…";
    byId("errorBanner").hidden = true;
    state.cases = [];
    try {
      const result = await getJson("/api/v1/archive/cases/live-history/" + encodeURIComponent(version) + "?source_id=" + encodeURIComponent(sourceId));
      if (!current()) return;
      state.cases = result.data;
      state.page = 0;
      renderCases();
      byId("historyResults").hidden = false;
      byId("liveHistoryObserved").textContent = "觀測時間 " + formatter.format(new Date(result.meta.observed_at)) + " · " + result.meta.row_count + " 列 · 僅保存清單版本";
    } catch (error) {
      if (!current()) return;
      byId("liveHistoryObserved").textContent = "此版本無法載入，請重新查詢。";
      showError(error);
    }
  }
  async function loadLiveVersions(date, append, sourceId = state.sourceId, generation = state.queryGeneration) {
    const params = scopedParams({ date },sourceId); if (append && state.nextBefore) params.set("before",state.nextBefore);
    const result = await getJson("/api/v1/archive/cases/live-history?" + params.toString());
    if (generation !== state.queryGeneration) return;
    if (!append) state.versions = [];
    state.versions.push(...result.data); state.nextBefore = result.next_before;
    const selector = byId("liveHistoryVersion"); const selected = append ? selector.value : result.data[0]?.snapshot_version;
    const fragment = document.createDocumentFragment(); state.versions.forEach((version) => { const option = document.createElement("option"); option.value = version.snapshot_version; option.textContent = formatter.format(new Date(version.observed_at)) + " · " + version.row_count + " 列"; fragment.append(option); });
    selector.replaceChildren(fragment); if (selected) selector.value = selected;
    byId("liveHistoryOlder").hidden = !state.nextBefore;
    selector.disabled = !selected;
    if (!append) { if (selected) await loadLiveVersion(selected,sourceId,generation); else { state.cases = []; renderCases(); byId("liveHistoryObserved").textContent = "此日尚無可回溯的清單版本；功能啟用前的快照無法補建。"; } }
  }
  async function loadDate(date) {
    const generation = ++state.queryGeneration; const sourceId = state.sourceId;
    setPageBusy(true);
    setFeedback("正在查詢 " + date + " 的紀錄…");
    byId("liveHistoryVersion").replaceChildren();
    byId("liveHistoryObserved").textContent = "";
    byId("liveHistoryOlder").hidden = true;
    byId("liveHistoryOlder").disabled = false;
    byId("historyResults").hidden = true;
    state.queried = true; state.pageStarts = []; state.nextCursor = null; state.filters = null; state.cases = []; state.page = 0; state.details.clear(); renderCases(); byId("errorBanner").hidden = true;
    try {
      const live = liveHistoryMode(); byId("liveHistoryControls").hidden = true;
      byId("trackedHistorySummary").hidden = byId("trackedHistoryCharts").hidden = true;
      byId("historyListing").closest("label").hidden = live;
      if (live) byId("historyListing").value = "";
      byId("historyFilterNote").textContent = live ? "僅篩選所選版本的觀測列。" : searchNote;
      byId("historyTableTitle").textContent = live ? "當次官方清單" : "當日案件歸檔";
      if (live) {
        byId("liveHistoryTitle").textContent = byId("historyScope").selectedOptions[0].textContent + "官方清單紀錄";
        await loadLiveVersions(date, false, sourceId, generation);
        if (generation === state.queryGeneration) byId("liveHistoryControls").hidden = false;
        return;
      }
      const filters = currentFilters();
      const [stats,caseResult] = await Promise.all([
        getJson("/api/v1/archive/stats/daily?" + scopedParams({ date },sourceId).toString()),
        readPage(date,sourceId,filters,null)
      ]);
      if (generation !== state.queryGeneration) return;
      const data = stats.data;
      commitPage(caseResult,0,null,filters);
      byId("historyTotal").textContent = String(data.total); byId("historyArchived").textContent = String(data.archived); byId("historyDateLabel").textContent = date + " · Asia/Taipei";
      byId("historyTopUnit").textContent = data.top_dispatch_unit ? data.top_dispatch_unit.name : "—"; byId("historyTopUnitCount").textContent = data.top_dispatch_unit ? data.top_dispatch_unit.count + " 次派遣" : "當日尚無資料";
      byId("historyTopDistrict").textContent = data.top_district ? data.top_district.name : "—"; byId("historyTopDistrictCount").textContent = data.top_district ? data.top_district.count + " 件" : "當日尚無資料";
      renderBars("historyDistrictChart",data.by_district); renderBars("historyClassChart",data.by_class); renderBars("historyTypeChart",data.by_type); renderBars("historyStatusChart",data.by_status);
      byId("trackedHistorySummary").hidden = byId("trackedHistoryCharts").hidden = false;
      byId("historyResults").hidden = false;
    } catch (error) { if (generation === state.queryGeneration) { state.cases = []; showError(error); } }
    finally { if (generation === state.queryGeneration) { setPageBusy(false); setFeedback(""); renderCases(); } }
  }
  async function loadHealth() { try { const response = await fetch("/health",{headers:{Accept:"application/json"}}); const health = await response.json(); if (!health.public_status) throw new Error("Invalid health response"); renderHealthHeader(health); } catch { byId("systemState").textContent = "狀態無法取得"; } }
  function clearResultsForChangedConditions() {
    state.queryGeneration++;
    setPageBusy(false); state.queried = false; state.nextCursor = null; state.pageStarts = []; state.filters = null; state.page = 0; byId("historyFilterForm").reset();
    state.cases = []; state.versions = []; state.nextBefore = null;
    for (const id of ["errorBanner","liveHistoryControls","trackedHistorySummary","trackedHistoryCharts","historyResults"]) byId(id).hidden = true;
    submit.disabled = !sourcesReady;
    setFeedback("按「查詢紀錄」載入所選日期，查詢後可再用關鍵字篩選。");
    renderCases();
  }
  let sourcesReady = false;
  const today = todayTaipei(); byId("historyDate").value = today; byId("historyDate").max = today;
  byId("dateForm").addEventListener("submit",(event) => { event.preventDefault(); if (!sourcesReady || state.loading) return; void loadDate(byId("historyDate").value); });
  byId("historyScope").addEventListener("change",() => { state.sourceId = byId("historyScope").value; clearResultsForChangedConditions(); });
  byId("historyDate").addEventListener("change",clearResultsForChangedConditions);
  byId("liveHistoryVersion").addEventListener("change",() => { void loadLiveVersion(byId("liveHistoryVersion").value).catch(showError); });
  byId("liveHistoryOlder").addEventListener("click",async () => {
    const generation = state.queryGeneration;
    byId("liveHistoryOlder").disabled = true;
    byId("errorBanner").hidden = true;
    try { await loadLiveVersions(byId("historyDate").value,true); }
    catch (error) { if (generation === state.queryGeneration) showError(error); }
    finally { if (generation === state.queryGeneration) byId("liveHistoryOlder").disabled = false; }
  });
  byId("historyFilterForm").addEventListener("submit",(event) => { event.preventDefault(); applyFilters(); });
  for (const id of filterFields) byId(id).addEventListener(id === "historyKeyword" ? "input" : "change",() => {
    if (liveHistoryMode()) { state.page = 0; renderCases(); return; }
    const pending = JSON.stringify(currentFilters()) !== JSON.stringify(state.filters);
    byId("historyFilterNote").textContent = pending ? "條件已變更，請按「套用篩選」更新清單。" : searchNote;
    byId("historyPrevious").disabled = pending || state.page === 0;
    byId("historyNext").disabled = pending || !state.nextCursor;
  });
  byId("historyClearFilters").addEventListener("click",() => { byId("historyFilterForm").reset(); applyFilters(); });
  byId("historyPrevious").addEventListener("click",() => {
    if (liveHistoryMode()) { state.page = Math.max(0,state.page-1); renderCases(); }
    else if (state.page) void loadPage(state.page - 1);
  });
  byId("historyNext").addEventListener("click",() => {
    if (liveHistoryMode()) { const pages = Math.max(1,Math.ceil(filteredCases().length / PAGE_SIZE)); state.page = Math.min(pages-1,state.page+1); renderCases(); }
    else if (state.nextCursor) void loadPage(state.page + 1);
  });
  renderCases(); void populateSources().then(() => { const source = new URLSearchParams(location.search).get("source_id"); if (source && Array.from(byId("historyScope").options).some((option) => option.value === source)) { state.sourceId = source; byId("historyScope").value = source; }
    sourcesReady = true;
    clearResultsForChangedConditions();
  }).catch((error) => { setFeedback("無法取得來源，請重新整理頁面。"); showError(error); });
  void loadHealth();
})();`;
