import { LIVE_SCOPE_JS } from "./live-scope.ts";
import { HEALTH_PRESENTATION_JS } from "./health-presentation.ts";
import { NWT_RESOURCE_PRESENTATION_JS } from "./nwt-resource-presentation.ts";

export const LIVE_REFRESH_CADENCES_MS = Object.freeze({
  cases: 60_000,
  stats: 3 * 60_000,
  health: 60_000,
  nwt: 5 * 60_000,
});
export const LIVE_REFRESH_JITTER_MS = 5_000;
export const LIVE_REFRESH_MAX_BACKOFF_MS = 5 * 60_000;
export const LIVE_RECOVERY_COOLDOWN_MS = 15_000;

/** Deterministic when randomValue is supplied, so browser scheduling can be fake-clock tested. */
export function calculateLiveRefreshDelay(baseMs: number, failureCount: number, randomValue = Math.random()): number {
  const failures = Math.max(0, Math.floor(failureCount));
  const exponential = failures > 0 ? baseMs * (2 ** Math.max(0, failures - 1)) : baseMs;
  const boundedRandom = Math.min(1, Math.max(0, Number.isFinite(randomValue) ? randomValue : 0));
  const jitter = Math.floor(boundedRandom * LIVE_REFRESH_JITTER_MS);
  return failures > 0 ? Math.min(LIVE_REFRESH_MAX_BACKOFF_MS, exponential + jitter) : baseMs + jitter;
}

export const LIVE_DASHBOARD_JS = `(() => {
  "use strict";
  ${HEALTH_PRESENTATION_JS}
  ${NWT_RESOURCE_PRESENTATION_JS}
  const byId = (id) => document.getElementById(id);
  const REFRESH_CADENCES_MS = Object.freeze({cases:${LIVE_REFRESH_CADENCES_MS.cases},stats:${LIVE_REFRESH_CADENCES_MS.stats},health:${LIVE_REFRESH_CADENCES_MS.health},nwt:${LIVE_REFRESH_CADENCES_MS.nwt}});
  const REFRESH_KINDS = Object.freeze(["cases","stats","health","nwt"]);
  const LIVE_REFRESH_JITTER_MS = ${LIVE_REFRESH_JITTER_MS};
  const LIVE_REFRESH_MAX_BACKOFF_MS = ${LIVE_REFRESH_MAX_BACKOFF_MS};
  const LIVE_RECOVERY_COOLDOWN_MS = ${LIVE_RECOVERY_COOLDOWN_MS};
  ${calculateLiveRefreshDelay.toString()}
  const COUNTDOWN_TICK_MS = 1000;
  const LONG_RESUME_MS = 120000;
  const MAX_API_PAGES = 5;
  const MAX_MOTION_CHANGES = 6;
  const NWT_RESOURCE_SCOPE_ID = "__new_taipei_resource_map__";
  const FALLBACK_MAP_CENTER = [23.75,121.0];
  const NEW_CASE_FOCUS_TTL_MS = 180000;
  const ACTIVITY_WINDOW_MS = 3600000;
  const USER_CAMERA_GRACE_MS = 8000;
  const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
  const statusMeta = {
    DISPATCHED:["已出動","status-dispatched"],ARRIVED_SCENE:["已到達","status-arrived"],
    TRANSPORTING:["送醫中","status-transporting"],LEFT_HOSPITAL:["已離院","status-left"],
    RETURNING:["返隊中","status-returning"],RETURNED:["已返隊","status-returned"],
    UNKNOWN:["未知狀態","status-unknown"]
  };
  const eventMeta = {
    CASE_CREATED:["新案件","new"],STATUS_CHANGED:["狀態更新","status"],UNITS_CHANGED:["派遣更新","units"],
    MAP_POSITION_UPDATED:["定位更新","position"],CASE_REAPPEARED:["案件重新出現","reappeared"],CASE_NOT_LISTED:["離開即時列表","removed"]
  };
  const eventLabels = {
    CASE_CREATED:"首次觀察到案件",STATUS_CHANGED:"狀態更新",UNITS_CHANGED:"派遣分隊更新",
    LOCATION_CHANGED:"地點更新",CASE_NOT_LISTED:"離開即時列表",CASE_REAPPEARED:"重新出現在即時列表"
  };
  const dateTimeFormatter = new Intl.DateTimeFormat("zh-TW",{timeZone:"Asia/Taipei",month:"2-digit",day:"2-digit",hour:"2-digit",minute:"2-digit",hourCycle:"h23"});
  const timeFormatter = new Intl.DateTimeFormat("zh-TW",{timeZone:"Asia/Taipei",hour:"2-digit",minute:"2-digit",second:"2-digit",hourCycle:"h23"});
  const state = {
    cases:[],initialized:false,removedIds:new Set(),changes:new Map(),selectedId:null,hoveredId:null,quickStatus:"",
    geographyFilter:null,geographyHover:null,refreshing:false,hiddenAt:null,refreshFeedbackTimer:null,map:null,markerLayer:null,
    markers:new Map(),metricInitialized:false,autoRefreshTimer:null,nextRefreshAt:null,refreshMessage:null,sourceMeta:null,
    scopeSourceId:"",mapResourceFocus:false,scopeEpoch:0,pendingRefreshKinds:new Set(),pendingRefreshManual:false,pendingRefreshSilent:false,lastRecoveryRefreshAt:null,refreshPlans:Object.fromEntries(Object.entries(REFRESH_CADENCES_MS).map(([kind,intervalMs]) => [kind,{intervalMs,dueAt:0,failures:0}])),scopeCounts:new Map(),scopeCountsReady:false,staleLiveSources:new Set(),positions:new Map(),activityEvents:[],activityTimer:null,mapActivityTimer:null,mapMotion:null,liveExpiryTimer:null,
    resourceLayer:null,resourceRouteLayer:null,resourceMarkers:new Map(),resourceSnapshot:null,resourceEndpointEnabled:null,resourceLastAttemptAt:0,resourceFreshnessTimer:null,selectedResourceTaskId:null,selectedResourceHospitalId:null
  };

  async function getJson(url,edgeCache) {
    const options = edgeCache ? {headers:{Accept:"application/json"}} : {cache:"no-store",headers:{Accept:"application/json"}};
    options.signal = AbortSignal.timeout(15000);
    const response = await fetch(url,options);
    const body = await response.json();
    if (!response.ok) {
      const error = new Error(body?.error?.message || "資料讀取失敗");
      if (response.status === 409 && body?.error?.code === "SNAPSHOT_CHANGED") error.code = "SNAPSHOT_CHANGED";
      throw error;
    }
    return body;
  }
  async function getHealth() {
    const response = await fetch("/api/v1/health/compact",{headers:{Accept:"application/json"},signal:AbortSignal.timeout(15000)});
    const body = await response.json();
    if (!body || typeof body.status !== "string") throw new Error("系統狀態讀取失敗");
    return body;
  }
  async function getNwtResources() {
    const response = await fetch("/api/resources/new-taipei",{headers:{Accept:"application/json"},signal:AbortSignal.timeout(15000)});
    if (response.status === 404) return {enabled:false};
    if (!response.ok) throw new Error("新北救護資源暫時無法驗證");
    let body;
    try { body = await response.json(); } catch (_) { throw new Error("新北救護資源回應無法驗證"); }
    if (!body || !body.data) throw new Error("新北救護資源暫時無法驗證");
    return {enabled:true,snapshot:body.data};
  }
  function sameUnits(left,right) {
    const a = left || []; const b = right || [];
    return a.length === b.length && a.every((value,index) => value === b[index]);
  }
  function detectCaseChanges(previous,current,removedIds,silent) {
    const before = new Map(previous.map((item) => [item.id,item]));
    const after = new Map(current.map((item) => [item.id,item]));
    const removed = new Set(removedIds); const changes = [];
    current.forEach((item) => {
      const old = before.get(item.id);
      if (!old) {
        if (!silent) changes.push({caseId:item.id,type:removed.has(item.id) ? "CASE_REAPPEARED" : "CASE_CREATED"});
        removed.delete(item.id); return;
      }
      if (!silent && (old.normalized_status !== item.normalized_status || (old.raw_status || "") !== (item.raw_status || ""))) changes.push({caseId:item.id,type:"STATUS_CHANGED"});
      if (!silent && !sameUnits(old.dispatch_units,item.dispatch_units)) changes.push({caseId:item.id,type:"UNITS_CHANGED"});
    });
    previous.forEach((item) => {
      if (!after.has(item.id)) { removed.add(item.id); if (!silent) changes.push({caseId:item.id,type:"CASE_NOT_LISTED"}); }
    });
    return {changes,removedIds:removed};
  }
  function selectMotionChanges(changes,current) {
    if (changes.length <= MAX_MOTION_CHANGES) return changes;
    const createdIds = new Set(changes.filter((change) => change.type === "CASE_CREATED").map((change) => change.caseId));
    const newestCreated = current.find((item) => createdIds.has(item.id));
    return newestCreated ? [{caseId:newestCreated.id,type:"CASE_CREATED"}] : [];
  }
  function changeMap(changes) {
    const mapped = new Map();
    changes.forEach((change) => { const list = mapped.get(change.caseId) || []; list.push(change.type); mapped.set(change.caseId,list); });
    return mapped;
  }
  function statusFor(item) { return statusMeta[item.normalized_status] || statusMeta.UNKNOWN; }
  function statusColorVariable(item) { return "var(--" + statusFor(item)[1] + ")"; }
  function acceptedTime(item) { return dateTimeFormatter.format(new Date(item.accepted_at)); }
  function relativeTime(value) {
    const seconds = Math.max(0,Math.floor((Date.now() - new Date(value).getTime()) / 1000));
    if (seconds < 60) return "剛剛";
    const minutes = Math.floor(seconds / 60); if (minutes < 60) return minutes + " 分鐘前";
    const hours = Math.floor(minutes / 60); if (hours < 24) return hours + " 小時前";
    return Math.floor(hours / 24) + " 天前";
  }
  function safeCoordinates(item) {
    const value = item.coordinates;
    return value && Number.isFinite(value.latitude) && Number.isFinite(value.longitude) ? value : null;
  }
  function sortedCases(cases) { return cases.slice().sort((a,b) => b.accepted_at.localeCompare(a.accepted_at) || b.id.localeCompare(a.id)); }
  function includesKeyword(value,keywords) { return keywords.some((keyword) => value.includes(keyword)); }
  function caseIconKind(item) {
    const type = (item.case_type || "").toLocaleLowerCase("zh-TW"); const caseClass = (item.case_class || "").toLocaleLowerCase("zh-TW");
    if (includesKeyword(type,["車禍","交通事故","撞車","碰撞"])) return "vehicle";
    if (includesKeyword(type,["火災","火警","火燒"]) || includesKeyword(caseClass,["火災","火警"])) return "fire";
    if (includesKeyword(type,["災害搶救","救助","救援","山域","溺水"]) || includesKeyword(caseClass,["災害搶救","救助","救援"])) return "rescue";
    if (includesKeyword(type,["捕蜂","捉蛇","動物","蜂窩"]) || includesKeyword(caseClass,["捕蜂","捉蛇","動物"])) return "animal";
    if (includesKeyword(type,["急病","救護"]) || includesKeyword(caseClass,["緊急救護","救護"])) return "medical";
    return "generic";
  }
  function caseIcon(item) {
    const svg = document.createElementNS("http://www.w3.org/2000/svg","svg");
    svg.setAttribute("viewBox","0 0 24 24"); svg.setAttribute("width","17"); svg.setAttribute("height","17"); svg.setAttribute("fill","none"); svg.setAttribute("stroke","currentColor"); svg.setAttribute("stroke-width","2.2"); svg.setAttribute("stroke-linecap","round"); svg.setAttribute("stroke-linejoin","round"); svg.setAttribute("aria-hidden","true");
    const path = document.createElementNS("http://www.w3.org/2000/svg","path");
    const paths = {
      medical:"M12 5v14M5 12h14",vehicle:"M5 16h14l-1.5-6H6.5L5 16Zm2 0a1.5 1.5 0 1 0 0 3 1.5 1.5 0 0 0 0-3Zm10 0a1.5 1.5 0 1 0 0 3 1.5 1.5 0 0 0 0-3ZM8 10l1.5-3h5L16 10",
      fire:"M12 21c3.1 0 5-2.1 5-5.1 0-2.7-1.7-4.3-3.5-6.6.1 1.9-1 3-2.2 3.9.1-2.4-1.2-4.6-3.1-6.2.2 3-2.2 4.8-2.2 8.3C6 18.6 8.2 21 12 21Z",
      rescue:"M12 3 5 6v5c0 4.5 2.8 7.8 7 10 4.2-2.2 7-5.5 7-10V6l-7-3Zm0 5v7m-3.5-3.5h7",animal:"M12 4 21 20H3L12 4Zm0 6v4m0 3h.01",generic:"M12 4a8 8 0 1 0 0 16 8 8 0 0 0 0-16Zm0 5v4m0 3h.01"
    };
    path.setAttribute("d",paths[caseIconKind(item)]); svg.append(path); return svg;
  }

  function currentFilterValues() {
    return {keyword:byId("keywordFilter").value.trim().normalize("NFKC").replaceAll("台","臺").toLocaleLowerCase("zh-TW"),caseClass:byId("classFilter").value,district:byId("districtFilter").value,type:byId("typeFilter").value,unit:byId("unitFilter").value,status:byId("statusFilter").value || state.quickStatus};
  }
  ${LIVE_SCOPE_JS}
  function matchesFilters(item,ignoreGeography) {
    const filter = currentFilterValues();
    if (filter.status === "TEST" ? !item.is_test : filter.status && item.normalized_status !== filter.status) return false;
    if (filter.caseClass && item.case_class !== filter.caseClass) return false;
    if (filter.district && districtLabel(item) !== filter.district) return false;
    if (filter.type && item.case_type !== filter.type) return false;
    if (filter.unit && !(item.dispatch_units || []).includes(filter.unit)) return false;
    if (state.geographyFilter && !ignoreGeography) {
      const value = state.scopeSourceId ? districtLabel(item) : item.municipality;
      if (value !== state.geographyFilter) return false;
    }
    if (!filter.keyword) return true;
    return [item.case_class,item.case_type,item.district,item.location,item.raw_status,item.municipality].concat(item.dispatch_units || []).filter(Boolean).join(" ").normalize("NFKC").replaceAll("台","臺").toLocaleLowerCase("zh-TW").includes(filter.keyword);
  }
  function filteredCases() { return state.cases.filter((item) => matchesFilters(item)); }
  function activeMapCases() { return filteredCases().filter((item) => item.listing_state === "ACTIVE" || item.record_kind === "LIVE_UNRESOLVED"); }
  async function loadAllActiveCases(sourceId) {
    const epoch = state.scopeEpoch;
    try { return await readActivePages(sourceId, epoch); }
    catch (error) {
      if (error.code !== "SNAPSHOT_CHANGED" || epoch !== state.scopeEpoch) throw error;
      // Discard partial pages. Retry the complete list at most once.
      return readActivePages(sourceId, epoch);
    }
  }
  async function readActivePages(sourceId, epoch) {
    const cases = []; let cursor = null;
    for (let page = 0; page < MAX_API_PAGES; page += 1) {
      const params = new URLSearchParams({listing_state:"ACTIVE",limit:"100"});
      if (sourceId) params.set("source_id",sourceId);
      if (cursor) params.set("cursor",cursor);
      const result = await getJson("/api/v1/cases?" + params.toString());
      if (!Array.isArray(result?.data) || result.data.length > 100 ||
          (result.next_cursor !== null && (typeof result.next_cursor !== "string" || !result.next_cursor))) {
        throw new Error("案件分頁格式異常，已停止不完整更新");
      }
      cases.push(...result.data); cursor = result.next_cursor;
      if (!cursor || epoch !== state.scopeEpoch) return sortedCases(cases);
    }
    const last = state.lastCompleteScopeEpoch === epoch ? "目前顯示 " + timeFormatter.format(state.lastCompleteAt) + " 的完整清單。" : "暫無完整清單。";
    throw new Error("即時案件超過 500 筆，已停止不完整更新。" + last + (sourceId ? "請稍後再試。" : "請選擇單一縣市縮小範圍。"));
  }
  function populateSelect(id,placeholder,values) {
    const select = byId(id); const selected = select.value; const option = document.createElement("option"); option.value = ""; option.textContent = placeholder;
    const fragment = document.createDocumentFragment(); fragment.append(option);
    Array.from(new Set(values.filter(Boolean))).sort((a,b) => a.localeCompare(b,"zh-TW")).forEach((value) => { const item = document.createElement("option"); item.value = value; item.textContent = value; fragment.append(item); });
    select.replaceChildren(fragment); if (Array.from(select.options).some((item) => item.value === selected)) select.value = selected;
  }
  function updateFilterOptions() {
    populateSelect("classFilter","全部案類",state.cases.map((item) => item.case_class)); populateSelect("districtFilter","全部行政區",state.cases.map(districtLabel));
    populateSelect("typeFilter","全部案別",state.cases.map((item) => item.case_type)); populateSelect("unitFilter","全部分隊",state.cases.flatMap((item) => item.dispatch_units || []));
  }
  function scopeSources() {
    const sources = state.sourceMeta && Array.isArray(state.sourceMeta.registered_sources) ? state.sourceMeta.registered_sources : [];
    return sources.filter((source) => source.enabled).sort((left,right) => {
      const leftCenter = left.map && Array.isArray(left.map.center) ? Number(left.map.center[0]) : Number.NEGATIVE_INFINITY;
      const rightCenter = right.map && Array.isArray(right.map.center) ? Number(right.map.center[0]) : Number.NEGATIVE_INFINITY;
      return rightCenter - leftCenter || left.municipality.localeCompare(right.municipality,"zh-TW");
    });
  }
  function scopeMenuEntries() {
    const entries = [{id:"",municipality:"全台公開來源",kind:"cases"}].concat(scopeSources().map((source) => ({...source,kind:"cases"})));
    if (state.resourceEndpointEnabled === true) {
      const nwt = state.sourceMeta && Array.isArray(state.sourceMeta.registered_sources) ? state.sourceMeta.registered_sources.find((source) => source.id === "new-taipei-fire") : null;
      entries.push({id:NWT_RESOURCE_SCOPE_ID,municipality:"新北市",kind:"resource",map:nwt && nwt.map});
    }
    return [entries[0]].concat(entries.slice(1).sort((left,right) => {
      const leftCenter = left.map && Array.isArray(left.map.center) ? Number(left.map.center[0]) : Number.NEGATIVE_INFINITY;
      const rightCenter = right.map && Array.isArray(right.map.center) ? Number(right.map.center[0]) : Number.NEGATIVE_INFINITY;
      return rightCenter - leftCenter || left.municipality.localeCompare(right.municipality,"zh-TW");
    }));
  }
  function selectedScopeId() { return state.mapResourceFocus ? NWT_RESOURCE_SCOPE_ID : state.scopeSourceId; }
  function scopeSource() { return scopeSources().find((source) => source.id === state.scopeSourceId) || null; }
  function mapConfigForScope() {
    const selected = scopeSource(); if (selected) return selected.map;
    const enabled = state.sourceMeta && Array.isArray(state.sourceMeta.enabled_sources) ? state.sourceMeta.enabled_sources : [];
    const sources = state.sourceMeta && Array.isArray(state.sourceMeta.registered_sources) ? state.sourceMeta.registered_sources : [];
    if (enabled.length === 1) { const onlySource = sources.find((source) => source.id === enabled[0]); if (onlySource && onlySource.map) return onlySource.map; }
    return state.sourceMeta && state.sourceMeta.map;
  }
  function updateScopeCounts(cases) {
    if (!state.scopeSourceId) { state.scopeCountsReady = true; state.staleLiveSources.clear(); }
    else state.staleLiveSources.delete(state.scopeSourceId);
    cases.forEach((item) => { if (item.snapshot_freshness === "STALE") state.staleLiveSources.add(item.source_id); });
    if (!state.scopeSourceId) { state.scopeCounts = new Map(); cases.forEach((item) => state.scopeCounts.set(item.source_id,(state.scopeCounts.get(item.source_id) || 0) + 1)); }
    else state.scopeCounts.set(state.scopeSourceId,cases.length);
  }
  function scopeCount(sourceId) {
    if (!sourceId) return Array.from(state.scopeCounts.values()).reduce((sum,count) => sum + count,0) || (!state.scopeSourceId ? state.cases.length : 0);
    return state.scopeCounts.get(sourceId) || (state.scopeSourceId === sourceId ? state.cases.length : 0);
  }
  function updateScopeButton() {
    const selected = scopeSource();
    if (state.mapResourceFocus) {
      byId("scopeButtonLabel").textContent = "新北市";
      const taskCount = nwtResourceTaskCount(state.resourceSnapshot);
      byId("scopeButtonCount").textContent = taskCount === null ? "資料待驗證" : taskCount + " 筆救護任務";
      return;
    }
    const label = selected ? selected.municipality : "全台公開來源";
    byId("scopeButtonLabel").textContent = label; byId("scopeButtonCount").textContent = scopeCountText(state.scopeSourceId);
  }
  function renderScopeOptions(query) {
    const target = byId("scopeOptions");
    const focusedId = target.contains(document.activeElement) ? document.activeElement.dataset.sourceId : undefined;
    const normalize = (text) => text.normalize("NFKC").replaceAll("台","臺").trim().toLocaleLowerCase("zh-TW");
    const normalized = normalize(query || "");
    target.replaceChildren();
    const entries = scopeMenuEntries().filter((source) => !normalized || normalize(source.municipality).includes(normalized));
    entries.forEach((source) => {
      const option = document.createElement("button"); option.type = "button"; option.className = "scope-option"; option.dataset.sourceId = source.id; option.setAttribute("role","option"); option.setAttribute("aria-selected",String(source.id === selectedScopeId())); option.tabIndex = source.id === selectedScopeId() ? 0 : -1;
      const label = document.createElement("span"); label.textContent = source.municipality;
      const count = document.createElement("strong");
      if (source.kind === "resource") { const taskCount = nwtResourceTaskCount(state.resourceSnapshot); count.textContent = taskCount === null ? "資料待驗證" : taskCount + " 筆救護任務"; }
      else count.textContent = scopeCountText(source.id);
      option.append(label,count);
      option.addEventListener("click",() => chooseScope(source.id)); target.append(option);
    });
    const options = Array.from(target.children);
    if (options.length && !options.some(option => option.tabIndex === 0)) options[0].tabIndex = 0;
    if (focusedId !== undefined) (options.find(option => option.dataset.sourceId === focusedId) || byId("scopeSearch")).focus({preventScroll:true});
    if (!entries.length) { const empty = document.createElement("p"); empty.className = "empty-copy"; empty.textContent = "找不到符合的公開縣市"; target.append(empty); }
  }
  function populateScopeSelector() {
    const select = byId("scopeSelector"); const selected = state.scopeSourceId; const fragment = document.createDocumentFragment();
    scopeMenuEntries().forEach((source) => { const option = document.createElement("option"); option.value = source.id; option.textContent = source.municipality; fragment.append(option); });
    select.replaceChildren(fragment); select.value = state.mapResourceFocus ? NWT_RESOURCE_SCOPE_ID : scopeSources().some((source) => source.id === selected) ? selected : "";
    updateScopeButton(); renderScopeOptions(byId("scopeSearch").value);
  }
  function openScopeMenu() {
    const popover = byId("scopePopover"); popover.hidden = false; byId("scopeBackdrop").hidden = false; byId("scopeButton").setAttribute("aria-expanded","true");
    popover.setAttribute("aria-modal",String(window.matchMedia("(max-width:700px)").matches)); renderScopeOptions(""); byId("scopeSearch").value = ""; byId("scopeSearch").focus();
  }
  function closeScopeMenu(returnFocus) {
    byId("scopePopover").hidden = true; byId("scopeBackdrop").hidden = true; byId("scopeButton").setAttribute("aria-expanded","false"); if (returnFocus) byId("scopeButton").focus();
  }
  function resetScopePresentation() {
    state.quickStatus = "";
    byId("filterForm").reset();
    updateFilterOptions();
    clearTimeout(state.liveExpiryTimer);
    updateScopeButton();
    renderQuickFilters();
    for (const id of ["todayTotal","currentDispatch","topUnit","topDistrict","topDistrictCount","topUnitCount"]) byId(id).textContent = "—";
    byId("todayLabel").textContent = state.scopeSourceId ? "今日案件" : "今日公開案件";
    updateSummaryVisibility();
  }
  function updateSummaryVisibility() {
    const tracked = !state.mapResourceFocus && scopeSource()?.identity_mode !== "LIVE_UNRESOLVED";
    byId("currentDispatch").closest(".stat-grid").hidden = !tracked;
    return tracked;
  }
  const narrowLayout = window.matchMedia("(max-width:850px)");
  let feedReturnTarget = null;
  function setMobileView(showMap, origin = null) {
    if (!byId("mapViewButton")) return;
    const active = showMap && narrowLayout.matches;
    const target = feedReturnTarget;
    if (!active) feedReturnTarget = null;
    else if (origin) feedReturnTarget = origin;
    document.body.classList.toggle("map-mode",active);
    byId("feedViewButton").setAttribute("aria-pressed",String(!active));
    byId("mapViewButton").setAttribute("aria-pressed",String(active));
    if (active) {
      state.map?.invalidateSize({animate:false});
      byId("mapPanel").scrollIntoView({block:"start"});
      if (origin) byId("mapViewButton").focus({preventScroll:true});
    } else if (target && narrowLayout.matches) {
      const focus = target.isConnected ? target : byId("feedViewButton");
      focus.focus({preventScroll:true});
      focus.scrollIntoView({block:"center"});
    }
  }
  function returnAfterPopup() {
    if (!feedReturnTarget) return;
    requestAnimationFrame(() => {
      // Leaflet keeps a closed popup in the DOM while its exit animation runs.
      if (!feedReturnTarget || state.selectedResourceTaskId || state.selectedId) return;
      let popupOpen = false;
      state.map?.eachLayer((layer) => { if (layer instanceof window.L.Popup) popupOpen = true; });
      if (!popupOpen) setMobileView(false);
    });
  }
  function chooseScope(sourceId) {
    feedReturnTarget = null;
    if (narrowLayout.matches) setMobileView(false);
    if (sourceId === NWT_RESOURCE_SCOPE_ID) {
      if (state.resourceEndpointEnabled !== true) { closeScopeMenu(true); return; }
      state.mapResourceFocus = true; state.scopeSourceId = ""; state.scopeEpoch += 1; state.cases = []; state.removedIds = new Set(); state.positions = new Map(); state.initialized = false; state.selectedId = null; state.hoveredId = null; state.geographyFilter = null; state.activityEvents = []; byId("scopeSelector").value = NWT_RESOURCE_SCOPE_ID; resetScopePresentation(); clearNwtResourceRoute();
      if (byId("caseDialog").open) byId("caseDialog").close(); if (state.mapMotion) state.mapMotion.resetForScope(mapConfigForScope());
      state.markers.forEach((record) => { if (record.removeTimer) clearTimeout(record.removeTimer); if (record.glideFrame) cancelAnimationFrame(record.glideFrame); }); if (state.markerLayer) state.markerLayer.clearLayers(); state.markers.clear(); clearTimeout(state.mapActivityTimer); byId("mapActivity").querySelector("span").textContent = "監看中"; byId("mapActivity").classList.remove("has-event"); byId("clearGeography").hidden = true; renderActivity(); renderGeography(); renderFeed([]);
      const points = Array.from(state.resourceMarkers.values()).map((record) => record.marker.getLatLng());
      if (points.length && state.map) state.map.fitBounds(points,{padding:[34,34],maxZoom:11,animate:!reducedMotion.matches});
      closeScopeMenu(true); updateScopeButton(); renderScopeOptions(byId("scopeSearch").value); refreshNow(false,true,["cases","stats","health"]); return;
    }
    if (sourceId === state.scopeSourceId && !state.mapResourceFocus) { closeScopeMenu(true); return; }
    state.mapResourceFocus = false;
    state.scopeEpoch += 1; state.scopeSourceId = sourceId; byId("scopeSelector").value = sourceId; state.cases = []; state.removedIds = new Set(); state.positions = new Map(); state.initialized = false; state.selectedId = null; state.hoveredId = null; state.geographyFilter = null; state.activityEvents = [];
    resetScopePresentation(); closeScopeMenu(true); if (byId("caseDialog").open) byId("caseDialog").close(); clearNwtResourceRoute(); if (state.mapMotion) state.mapMotion.resetForScope(mapConfigForScope()); state.markers.forEach((record) => { if (record.removeTimer) clearTimeout(record.removeTimer); if (record.glideFrame) cancelAnimationFrame(record.glideFrame); }); if (state.markerLayer) state.markerLayer.clearLayers(); state.markers.clear(); clearTimeout(state.mapActivityTimer); byId("mapActivity").querySelector("span").textContent = "監看中"; byId("mapActivity").classList.remove("has-event"); byId("clearGeography").hidden = true; renderActivity(); renderGeography(); renderFeed([]); refreshNow(false,true,["cases","stats","health"]);
  }

  function renderQuickFilters() {
    const target = byId("quickFilters"); const counts = new Map(); state.cases.forEach((item) => counts.set(item.normalized_status,(counts.get(item.normalized_status) || 0) + 1));
    const tests = state.cases.filter(item => item.is_test).length;
    if (!tests && state.quickStatus === "TEST") state.quickStatus = "";
    const entries = [["","全部",state.cases.length]].concat(Object.keys(statusMeta).filter((key) => counts.has(key)).map((key) => [key,statusMeta[key][0],counts.get(key)])); const fragment = document.createDocumentFragment();
    if (tests) entries.splice(1,0,["TEST","測試案件",tests]);
    entries.forEach(([value,label,count]) => { const button = document.createElement("button"); button.type = "button"; button.className = "filter-chip"; button.setAttribute("aria-pressed",String(state.quickStatus === value)); button.dataset.status = value;
      if (value) { const dot = document.createElement("span"); dot.className = "filter-status-dot " + (value === "TEST" ? "test-dot" : statusMeta[value][1]); dot.setAttribute("aria-hidden","true"); button.append(dot); }
      const text = document.createElement("span"); text.textContent = label + " " + count; button.append(text); button.addEventListener("click",() => { state.quickStatus = value; byId("statusFilter").value = ""; renderQuickFilters(); renderFilteredView(); }); fragment.append(button); });
    target.replaceChildren(fragment);
  }
  let sourceFreshness = new Map();
  function statusUnconfirmed(item) {
    return item.record_kind !== "LIVE_UNRESOLVED" && sourceFreshness.get(item.source_id) !== "fresh";
  }
  function displayStatus(item) {
    return statusUnconfirmed(item) ? "狀態待確認" : (item.raw_status || statusFor(item)[0]);
  }
  function makeStatusBadge(item) {
    const meta = statusUnconfirmed(item) ? statusMeta.UNKNOWN : statusFor(item); const badge = document.createElement("span"); badge.className = "status-badge " + meta[1]; const dot = document.createElement("span"); dot.className = "status-dot"; dot.setAttribute("aria-hidden","true"); badge.append(dot,document.createTextNode(displayStatus(item))); return badge;
  }
  function makeTag(text,className) { const tag = document.createElement("span"); tag.className = className; tag.textContent = text; return tag; }
  function createCaseItem(item) {
    const row = document.createElement("article"); row.className = "case-item"; row.dataset.caseId = item.id; row.setAttribute("role","listitem"); row.tabIndex = item.record_kind === "LIVE_UNRESOLVED" && !safeCoordinates(item) ? -1 : 0;
    const time = document.createElement("div"); time.className = "case-time"; const timeIcon = document.createElement("div"); timeIcon.className = "case-time-icon"; timeIcon.setAttribute("aria-hidden","true"); time.append(timeIcon,document.createElement("strong"),document.createElement("span"));
    const summary = document.createElement("div"); summary.className = "case-summary"; const title = document.createElement("div"); title.className = "case-title";
    title.append(document.createElement("strong"),document.createElement("span"));
    const location = document.createElement("div"); location.className = "case-location"; summary.append(title,location);
    const units = document.createElement("div"); units.className = "case-units"; const status = document.createElement("div"); status.className = "case-status"; const actions = document.createElement("div"); actions.className = "case-actions";
    const detail = document.createElement("button"); detail.type = "button"; detail.className = "detail-button"; detail.textContent = "詳情"; detail.setAttribute("aria-label","查看案件詳情"); detail.hidden = item.record_kind === "LIVE_UNRESOLVED"; detail.addEventListener("click",(event) => { event.stopPropagation(); selectCase(item.id,{scroll:false,popup:true}); void openCaseDetails(item.id); }); actions.append(detail);
    const mapSelectable = item.record_kind !== "LIVE_UNRESOLVED" || Boolean(safeCoordinates(item));
    row.append(time,summary,units,status,actions); row.addEventListener("mouseenter",() => { if (mapSelectable) setHovered(item.id); }); row.addEventListener("mouseleave",() => setHovered(null)); row.addEventListener("focus",() => { if (mapSelectable) setHovered(item.id); }); row.addEventListener("blur",(event) => { if (!row.contains(event.relatedTarget)) setHovered(null); });
    row.addEventListener("click",() => { if (mapSelectable) selectCase(item.id,{scroll:false,popup:true,revealMap:true}); }); row.addEventListener("keydown",(event) => { if (event.target === row && mapSelectable && (event.key === "Enter" || event.key === " ")) { event.preventDefault(); selectCase(item.id,{scroll:false,popup:true,revealMap:true}); } }); return row;
  }
  function updateCaseItem(row,item,types) {
    row.setAttribute("aria-label",(item.district || "未提供行政區") + " " + (item.case_class || "未分類案類") + " " + (item.case_type || "未分類案別") + " " + displayStatus(item) + (item.record_kind === "LIVE_UNRESOLVED" && item.coordinates ? "；行政區代表點，非案件發生位置；無永久案件歷程" : ""));
    row.classList.toggle("is-selected",state.selectedId === item.id); row.classList.toggle("is-hovered",state.hoveredId === item.id); row.classList.remove("is-entering","is-reappeared","is-status-changed","is-units-changed","is-leaving");
    const time = row.querySelector(".case-time"); time.querySelector(".case-time-icon").replaceChildren(caseIcon(item)); time.querySelector("strong").textContent = acceptedTime(item); time.querySelector("span").textContent = relativeTime(item.accepted_at);
    const title = row.querySelector(".case-title"); title.querySelector("strong").textContent = (item.district || "未提供") + " · " + (item.case_class || "未分類案類") + "／" + (item.case_type || "未分類案別"); const tagSlot = title.querySelector("span:last-child"); tagSlot.replaceChildren();
    if (item.is_test) tagSlot.append(makeTag("測試案件","test-case-tag"));
    if (!state.scopeSourceId && item.municipality) tagSlot.append(makeTag(item.municipality,"municipality-badge"));
    if (item.record_kind === "LIVE_UNRESOLVED") tagSlot.append(makeTag(item.snapshot_freshness === "STALE" ? "官方即時資料 · 可能過期" : "官方即時資料",item.snapshot_freshness === "STALE" ? "source-stale-badge" : "motion-label"));
    if (statusUnconfirmed(item)) tagSlot.append(makeTag(freshnessLabel(sourceFreshness.get(item.source_id)),"source-stale-badge"));
    if (types.includes("CASE_CREATED")) { const badge = makeTag("NEW","new-badge"); tagSlot.append(badge); setTimeout(() => badge.remove(),4500); }
    if (types.includes("CASE_REAPPEARED")) tagSlot.append(makeTag("↺ 重新出現","motion-label"));
    row.querySelector(".case-location").textContent = item.location || "未提供地點"; row.querySelector(".case-units").textContent = (item.dispatch_units || []).join(" + ") || "未提供派遣分隊";
    const status = row.querySelector(".case-status"); status.replaceChildren(makeStatusBadge(item)); if (types.includes("STATUS_CHANGED")) status.append(makeTag("✓ 已更新","motion-label"));
    if (types.includes("CASE_CREATED")) row.classList.add("is-entering"); if (types.includes("CASE_REAPPEARED")) row.classList.add("is-reappeared"); if (types.includes("STATUS_CHANGED")) row.classList.add("is-status-changed"); if (types.includes("UNITS_CHANGED")) row.classList.add("is-units-changed");
    if (types.includes("STATUS_CHANGED")) setTimeout(() => row.classList.remove("is-status-changed"),1000); if (types.includes("UNITS_CHANGED")) setTimeout(() => row.classList.remove("is-units-changed"),1400); if (types.includes("CASE_CREATED") || types.includes("CASE_REAPPEARED")) setTimeout(() => row.classList.remove("is-entering","is-reappeared"),3800);
  }
  function renderFeed(changes) {
    if (state.mapResourceFocus) { renderNwtTaskFeed(); return; }
    byId("caseFeedTitle").textContent = "即時案件";
    byId("caseFeedDescription").textContent = "各消防局最近一次成功取得的案件清單";
    byId("quickFilters").hidden = false; byId("filterForm").hidden = false; byId("caseHistoryLink").hidden = false;
    const scopedSource = state.sourceMeta && Array.isArray(state.sourceMeta.registered_sources)
      ? state.sourceMeta.registered_sources.find((source) => source.id === state.scopeSourceId) : null;
    const liveScope = scopedSource && scopedSource.identity_mode === "LIVE_UNRESOLVED";
    byId("caseHistoryLink").href = state.scopeSourceId ? "/history?source_id=" + encodeURIComponent(state.scopeSourceId) : "/history";
    byId("caseHistoryLink").textContent = liveScope ? "查看官方清單紀錄 →" : "查看今日全部案件 →";
    byId("feedColumnLabels").replaceChildren(...["受理","案類／案件／地點","派遣","狀態"].map((text) => { const label = document.createElement("span"); label.textContent = text; return label; }));
    const feed = byId("caseFeed"); feed.setAttribute("aria-busy","false"); const positions = new Map(Array.from(feed.querySelectorAll(".case-item")).map((node) => [node.dataset.caseId,node.getBoundingClientRect()])); const changesById = changeMap(changes); state.changes = changesById;
    changes.filter((change) => change.type === "CASE_NOT_LISTED").forEach((change) => { const row = feed.querySelector('[data-case-id="' + CSS.escape(change.caseId) + '"]'); if (!row) return; row.classList.add("is-leaving"); const tagSlot = row.querySelector(".case-title span:last-child"); tagSlot.replaceChildren(makeTag("離開即時列表","motion-label")); setTimeout(() => row.remove(),reducedMotion.matches ? 80 : 700); });
    const visible = filteredCases(); const visibleIds = new Set(visible.map((item) => item.id)); feed.querySelectorAll(".case-item:not(.is-leaving)").forEach((node) => { if (!visibleIds.has(node.dataset.caseId)) node.remove(); }); const fragment = document.createDocumentFragment();
    visible.forEach((item) => { let row = feed.querySelector('[data-case-id="' + CSS.escape(item.id) + '"]'); if (!row || row.classList.contains("is-leaving")) row = createCaseItem(item); updateCaseItem(row,item,changesById.get(item.id) || []); fragment.append(row); });
    feed.querySelectorAll(".case-skeleton,.feed-empty").forEach((node) => node.remove()); feed.append(fragment); if (!visible.length) { const empty = document.createElement("p"); empty.className = "empty-copy feed-empty"; empty.textContent = state.mapResourceFocus ? "目前沒有可驗證的新北正式案件來源；地圖上的救護資源不代表事故案件。" : "沒有符合條件的即時案件"; feed.append(empty); }
    if (!reducedMotion.matches) feed.querySelectorAll(".case-item").forEach((node) => { const old = positions.get(node.dataset.caseId); if (!old) return; const next = node.getBoundingClientRect(); const dx = old.left - next.left; const dy = old.top - next.top; if (dx || dy) node.animate([{transform:"translate(" + dx + "px," + dy + "px)"},{transform:"none"}],{duration:300,easing:"cubic-bezier(.2,.8,.2,1)"}); });
    const liveCount = visible.filter((item) => item.record_kind === "LIVE_UNRESOLVED").length; byId("caseCount").textContent = visible.length === state.cases.length ? state.cases.length + " 筆" : visible.length + " / " + state.cases.length + " 筆"; byId("feedMessage").textContent = state.mapResourceFocus ? "僅列出新北正式案件；救護資源地圖不會加入案件列表。" : liveCount ? "官方即時資料；部分來源尚無可靠案件歷程（" + liveCount + " 筆）。" : "受理時間為官方資料；相對時間表示受理至今。";
  }

  function renderNwtTaskFeed() {
    const feed = byId("caseFeed"); const snapshot = state.resourceSnapshot;
    byId("caseFeedTitle").textContent = "新北救護任務";
    byId("caseFeedDescription").textContent = state.map ? "官方觀測任務清單；點選項目可查看地圖路徑（非正式案件紀錄）" : "官方觀測任務清單 · 地圖暫時無法使用";
    byId("quickFilters").hidden = true; byId("filterForm").hidden = true; byId("caseHistoryLink").hidden = true;
    byId("feedColumnLabels").replaceChildren(...["最後觀測","送醫目的地","車輛","地圖"].map((text) => { const label = document.createElement("span"); label.textContent = text; return label; }));
    const previousIndex = Array.from(feed.children).indexOf(document.activeElement?.closest(".nwt-task-case-item"));
    const sameVersion = feed.dataset.observedAt === snapshot?.observed_at;
    feed.dataset.observedAt = snapshot?.observed_at || "";
    feed.setAttribute("aria-busy","false"); feed.replaceChildren();
    const observed = snapshot && snapshot.observed_at ? dateTimeFormatter.format(new Date(snapshot.observed_at)) : "未提供";
    const entries = [];
    if (snapshot && Array.isArray(snapshot.hospitals)) snapshot.hospitals.forEach((hospital) => {
      if (!hospital || !Array.isArray(hospital.tasks)) return;
      hospital.tasks.forEach((task,index) => entries.push({hospital,task,index}));
    });
    entries.forEach(({hospital,task,index}) => {
      const row = document.createElement("article"); row.className = "case-item nwt-task-case-item"; row.setAttribute("role","listitem");
      row.dataset.resourceHospitalId = hospital.hospital_id; row.dataset.resourceTaskId = task.task_id;
      row.setAttribute("aria-label",nwtTaskLabel(task,index) + "，送醫目的地 " + (hospital.hospital_name || "官方未提供") + "；非正式案件紀錄");
      const time = document.createElement("div"); time.className = "case-time"; const timeLabel = document.createElement("strong"); timeLabel.textContent = "觀測"; const timeValue = document.createElement("span"); timeValue.textContent = observed; time.append(timeLabel,timeValue);
      const summary = document.createElement("div"); summary.className = "case-summary"; const title = document.createElement("div"); title.className = "case-title"; const destination = document.createElement("strong"); destination.textContent = hospital.hospital_name || "官方未提供送醫目的地"; title.append(destination,makeTag("救護任務","nwt-task-badge")); const location = document.createElement("div"); location.className = "case-location"; location.textContent = "送醫目的地，非案件發生位置"; summary.append(title,location);
      const vehicle = document.createElement("div"); vehicle.className = "case-units"; vehicle.textContent = task.vehicle_name || "官方未提供車輛";
      const action = document.createElement("button"); action.type = "button"; action.className = "case-status nwt-task-action"; action.disabled = !state.map; action.textContent = !state.map ? "地圖未載入" : task.route?.length >= 2 ? "點選查看路徑" : "點選查看任務";
      action.setAttribute("aria-label",action.textContent + "，" + row.getAttribute("aria-label")); row.append(time,summary,vehicle,action);
      const select = () => { if (state.resourceSnapshot !== snapshot) return; if (!state.map) return; if (narrowLayout.matches) setMobileView(true,action); selectNwtResourceTask(hospital,task); updateNwtTaskFeedSelection(); };
      row.addEventListener("click",select);
      feed.append(row);
    });
    if (!entries.length) { const empty = document.createElement("p"); empty.className = "empty-copy feed-empty"; empty.textContent = "目前沒有可顯示的新北救護任務"; feed.append(empty); }
    byId("mapCount").textContent = snapshot ? snapshot.hospitals.length + " 所送醫目的地" : "資料待驗證";
    if (previousIndex >= 0) {
      const target = sameVersion && entries.length ? feed.children[Math.min(previousIndex,entries.length-1)].querySelector("button") : byId("caseFeedTitle");
      if (!sameVersion || !entries.length) target.tabIndex = -1;
      target.focus({preventScroll:true});
    }
    byId("caseCount").textContent = entries.length + " 筆任務";
    byId("feedMessage").textContent = !snapshot ? "資料已過期，等待下一次更新。" : snapshot.stale ? "資料可能過期，請留意最後觀測時間。" : "僅顯示官方提供的路徑，送醫目的地不代表案發地點。";
    updateNwtTaskFeedSelection();
  }

  function updateNwtTaskFeedSelection() {
    byId("caseFeed").querySelectorAll(".nwt-task-case-item").forEach((row) => {
      const selected = row.dataset.resourceHospitalId === state.selectedResourceHospitalId && row.dataset.resourceTaskId === state.selectedResourceTaskId;
      row.classList.toggle("is-selected",selected);
      row.setAttribute("aria-current", String(selected)); row.querySelector("button").setAttribute("aria-pressed",String(selected));
    });
  }

  class MapMotionController {
    constructor(map) { this.map = map; this.scopeBaseline = null; this.scopeBaselineFromCases = false; this.userView = null; this.focusRestore = null; this.focusId = null; this.autoRestore = null; this.queue = []; this.recentCreated = []; this.timer = null; this.userTimer = null; this.token = 0; this.userActiveUntil = 0; }
    view() { const center = this.map.getCenter(); return {center:[center.lat,center.lng],zoom:this.map.getZoom()}; }
    runCamera(action) { action(); }
    cancelAuto(clearQueue) { this.token += 1; if (this.timer !== null) clearTimeout(this.timer); this.timer = null; this.autoRestore = null; if (clearQueue) this.queue = []; this.map.stop(); }
    userInteracted() { this.cancelAuto(true); this.userActiveUntil = Date.now() + USER_CAMERA_GRACE_MS; if (this.userTimer !== null) clearTimeout(this.userTimer); this.userTimer = setTimeout(() => { this.userTimer = null; this.userView = this.view(); this.processQueue(); },USER_CAMERA_GRACE_MS + 50); }
    resetForScope(config) { this.cancelAuto(true); if (this.userTimer !== null) clearTimeout(this.userTimer); this.userTimer = null; this.userActiveUntil = 0; this.recentCreated = []; this.focusId = null; this.focusRestore = null; this.userView = null; this.scopeBaselineFromCases = false; state.selectedId = null; if (config && Array.isArray(config.center)) { this.scopeBaseline = {center:config.center.slice(),zoom:Number(config.zoom) || 7}; this.runCamera(() => this.map.setView(this.scopeBaseline.center,this.scopeBaseline.zoom,{animate:false})); } else this.scopeBaseline = null; }
    establishScopeBaseline(bounds,config) {
      if (!bounds.length) { if (config && Array.isArray(config.center)) this.resetForScope(config); return; }
      this.cancelAuto(true); this.runCamera(() => this.map.fitBounds(bounds,{padding:[32,32],maxZoom:14,animate:false})); this.scopeBaseline = this.view(); this.scopeBaselineFromCases = true; this.userView = null;
    }
    focusCase(caseId,record,item,openPopup) {
      if (!record) return; const restore = this.autoRestore || this.view(); this.cancelAuto(true); if (!this.focusId) this.focusRestore = restore; this.focusId = caseId; state.selectedId = caseId; applyMarkerEmphasis();
      const targetZoom = item.coordinate_precision === "DISTRICT" ? Math.max(12,Math.min(13,this.map.getMaxZoom())) : Math.max(15,Math.min(16,this.map.getMaxZoom())); const position = record.marker.getLatLng();
      this.runCamera(() => reducedMotion.matches ? this.map.setView(position,targetZoom,{animate:false}) : this.map.flyTo(position,targetZoom,{animate:true,duration:.75,easeLinearity:.25}));
      if (openPopup) window.setTimeout(() => { if (this.focusId === caseId) record.marker.openPopup(); },reducedMotion.matches ? 0 : 850);
    }
    clearFocus(restore) {
      if (!this.focusId && !state.selectedId) return; const target = this.focusRestore || this.userView || this.scopeBaseline; this.focusId = null; this.focusRestore = null; state.selectedId = null; document.querySelectorAll(".case-item.is-selected").forEach((row) => row.classList.remove("is-selected")); applyMarkerEmphasis();
      this.map.closePopup(); if (restore && target) this.runCamera(() => reducedMotion.matches ? this.map.setView(target.center,target.zoom,{animate:false}) : this.map.flyTo(target.center,target.zoom,{animate:true,duration:.7,easeLinearity:.25}));
    }
    enqueueCreated(caseIds) {
      if (document.hidden || this.focusId || !caseIds.length) return; const now = Date.now(); this.recentCreated = this.recentCreated.filter((entry) => now - entry.at < 5000); caseIds.forEach((caseId) => { this.recentCreated.push({caseId,at:now}); if (!this.queue.some((entry) => entry.caseId === caseId)) this.queue.push({caseId,expiresAt:now + NEW_CASE_FOCUS_TTL_MS}); });
      if (this.recentCreated.length >= 3 && this.timer !== null) { const restore = this.autoRestore || this.view(); const ids = [...new Set(this.recentCreated.map((entry) => entry.caseId))]; this.cancelAuto(true); this.runBurst(ids,restore); return; }
      this.processQueue();
    }
    processQueue() {
      if (this.timer !== null || this.focusId || Date.now() < this.userActiveUntil || !this.queue.length) return;
      this.queue = this.queue.filter((entry) => entry.expiresAt > Date.now()); if (!this.queue.length) return;
      if (this.queue.length >= 3) { const burst = this.queue.splice(0); this.runBurst(burst.map((entry) => entry.caseId)); return; }
      const entry = this.queue.shift(); const record = state.markers.get(entry.caseId); if (!record) { this.processQueue(); return; }
      const restore = this.view(); this.autoRestore = restore; const zoom = record.item.coordinate_precision === "DISTRICT" ? 12 : 14; const token = ++this.token;
      this.runCamera(() => reducedMotion.matches ? this.map.setView(record.marker.getLatLng(),zoom,{animate:false}) : this.map.flyTo(record.marker.getLatLng(),zoom,{animate:true,duration:.82,easeLinearity:.25}));
      this.timer = setTimeout(() => { if (token !== this.token) return; this.runCamera(() => reducedMotion.matches ? this.map.setView(restore.center,restore.zoom,{animate:false}) : this.map.flyTo(restore.center,restore.zoom,{animate:true,duration:.72,easeLinearity:.25})); this.timer = setTimeout(() => { this.timer = null; this.autoRestore = null; if (token === this.token) this.processQueue(); },reducedMotion.matches ? 30 : 800); },reducedMotion.matches ? 600 : 2050);
    }
    runBurst(caseIds,returnView) {
      const points = caseIds.map((id) => state.markers.get(id)).filter(Boolean).map((record) => record.marker.getLatLng()); if (!points.length) return;
      const restore = returnView || this.view(); this.autoRestore = restore; const token = ++this.token; this.runCamera(() => this.map.fitBounds(points,{padding:[42,42],maxZoom:12,animate:!reducedMotion.matches,duration:.8}));
      this.timer = setTimeout(() => { if (token !== this.token) return; this.runCamera(() => reducedMotion.matches ? this.map.setView(restore.center,restore.zoom,{animate:false}) : this.map.flyTo(restore.center,restore.zoom,{animate:true,duration:.72})); this.timer = setTimeout(() => { this.timer = null; this.autoRestore = null; if (token === this.token) this.processQueue(); },reducedMotion.matches ? 30 : 800); },reducedMotion.matches ? 600 : 1500);
    }
  }

  function setMapMessage(title,detail) { const empty = byId("mapEmpty"); empty.querySelector("strong").textContent = title; empty.querySelector("p").textContent = detail; empty.hidden = false; }
  function initializeMap() {
    if (state.map) return true; if (!window.L) { setMapMessage("地圖元件無法載入","案件列表仍可正常使用，請稍後重新整理地圖。"); return false; }
    const config = mapConfigForScope(); const center = config && Array.isArray(config.center) ? config.center : FALLBACK_MAP_CENTER; const zoom = config && Number.isFinite(config.zoom) ? config.zoom : 7;
    state.map = window.L.map("caseMap",{zoomControl:true,scrollWheelZoom:true,fadeAnimation:!reducedMotion.matches}).setView(center,zoom); const tiles = window.L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png",{maxZoom:19,attribution:"&copy; OpenStreetMap contributors"}); let tileErrors = 0;
    tiles.on("tileerror",() => { tileErrors += 1; if (tileErrors >= 3) byId("mapWarning").hidden = false; }); tiles.on("load",() => { tileErrors = 0; byId("mapWarning").hidden = true; }); tiles.addTo(state.map); state.markerLayer = window.L.layerGroup().addTo(state.map); state.resourceLayer = window.L.layerGroup().addTo(state.map); state.resourceRouteLayer = window.L.layerGroup().addTo(state.map); state.mapMotion = new MapMotionController(state.map); state.mapMotion.scopeBaseline = {center:center.slice(),zoom};
    ["dragstart","zoomstart"].forEach((eventName) => state.map.on(eventName,(event) => { if (event.originalEvent && state.mapMotion) state.mapMotion.userInteracted(); }));
    const mapElement = byId("caseMap"); ["pointerdown","touchstart","wheel"].forEach((eventName) => mapElement.addEventListener(eventName,() => state.mapMotion.userInteracted(),{passive:true})); requestAnimationFrame(() => state.map.invalidateSize()); return true;
  }
  function nwtTaskLabel(task,index) { return "救護送醫 · " + (task.vehicle_name || "官方未提供車輛") + " · 任務 " + (index + 1); }
  function nwtObservedAt(snapshot) { return snapshot && snapshot.observed_at ? dateTimeFormatter.format(new Date(snapshot.observed_at)) : "未提供"; }
  function nwtHospitalIcon(count,selected) {
    const shell = document.createElement("div"); shell.className = "nwt-resource-marker" + (selected ? " is-selected" : "");
    const emoji = document.createElement("span"); emoji.textContent = "🏥"; shell.append(emoji);
    if (count > 1) { const badge = document.createElement("strong"); badge.textContent = String(count); shell.append(badge); }
    return window.L.divIcon({className:"",html:shell,iconSize:[38,42],iconAnchor:[19,38],popupAnchor:[0,-34]});
  }
  function clearNwtResourceRoute(keepHospitalId = null) {
    const selected = state.resourceMarkers.get(state.selectedResourceHospitalId);
    state.selectedResourceTaskId = null; state.selectedResourceHospitalId = null;
    if (selected && selected.hospital.hospital_id !== keepHospitalId && selected.marker.isPopupOpen()) selected.marker.closePopup();
    if (state.resourceRouteLayer) state.resourceRouteLayer.clearLayers();
    if (selected && !keepHospitalId) applyMarkerEmphasis();
    state.resourceMarkers.forEach((record) => { record.marker.setIcon(nwtHospitalIcon(record.hospital.tasks.length,false)); if (state.resourceSnapshot) record.marker.setPopupContent(nwtPopupContent(record.hospital,state.resourceSnapshot,null)); });
    if (state.mapResourceFocus) updateNwtTaskFeedSelection();
  }
  function clearNwtResourcePresentation() {
    const wasResourceFocus = state.mapResourceFocus;
    clearNwtResourceRoute();
    if (state.resourceFreshnessTimer !== null) clearTimeout(state.resourceFreshnessTimer);
    state.resourceFreshnessTimer = null;
    state.resourceMarkers.forEach((record) => { if (state.resourceLayer) state.resourceLayer.removeLayer(record.marker); });
    state.resourceMarkers.clear(); state.resourceSnapshot = null;
    byId("nwtResourceLegend").hidden = true;
    if (state.mapResourceFocus) { state.mapResourceFocus = false; byId("scopeSelector").value = ""; updateScopeButton(); }
    if (state.sourceMeta) populateScopeSelector();
    if (wasResourceFocus) renderFeed([]);
  }
  function setNwtResourceStatus(text,isStale) {
    const status = byId("nwtResourceStatus"); status.hidden = false; status.textContent = text; status.classList.toggle("is-stale",Boolean(isStale));
  }
  function hideNwtResourcePresentation() {
    if (state.mapResourceFocus) chooseScope("");
    clearNwtResourcePresentation();
    const status = byId("nwtResourceStatus"); status.hidden = true; status.textContent = ""; status.classList.remove("is-stale");
  }
  function showNwtResourceExpired() {
    const keepResourceScope = state.mapResourceFocus;
    clearNwtResourcePresentation();
    if (keepResourceScope) {
      state.mapResourceFocus = true;
      byId("scopeSelector").value = NWT_RESOURCE_SCOPE_ID;
      updateScopeButton();
      renderNwtTaskFeed();
    }
    setNwtResourceStatus("新北資源 · 資料已過期，已隱藏",true);
  }
  function nwtPopupDetail(label,value) { const row = document.createElement("div"); row.className = "case-popup-detail"; const name = document.createElement("span"); name.textContent = label; const content = document.createElement("strong"); content.textContent = value; row.append(name,content); return row; }
  function nwtPopupContent(hospital,snapshot,selectedTaskId) {
    const popup = document.createElement("section"); popup.className = "case-popup nwt-resource-popup";
    const heading = document.createElement("div"); heading.className = "case-popup-heading"; const icon = document.createElement("span"); icon.className = "nwt-popup-icon"; icon.textContent = "🏥"; const title = document.createElement("div"); const name = document.createElement("strong"); name.textContent = hospital.hospital_name || "官方未提供目的地名稱"; const note = document.createElement("p"); note.className = "nwt-resource-note"; note.textContent = "救護送醫目的地，非案件發生位置"; title.append(name,note); heading.append(icon,title); popup.append(heading);
    const details = document.createElement("div"); details.className = "case-popup-details"; details.append(nwtPopupDetail("資源類型","救護送醫"),nwtPopupDetail("目前觀測",hospital.tasks.length + " 筆救護任務"),nwtPopupDetail("最後觀測",nwtObservedAt(snapshot)),nwtPopupDetail("資料來源","新北市災訊 E 點通公開地圖")); const selectedTask = hospital.tasks.find((task) => task.task_id === selectedTaskId); if (selectedTask) details.append(nwtPopupDetail("救護車",selectedTask.vehicle_name || "官方未提供"),nwtPopupDetail("圖徵識別（非案件編號）",selectedTask.feature_id),nwtPopupDetail("車輛起點",selectedTask.vehicle_start ? "已在地圖標示" : "官方未提供")); if (selectedTask && !(selectedTask.route?.length >= 2)) details.append(nwtPopupDetail("路徑","官方未提供路徑")); popup.append(details);
    const tasks = document.createElement("div"); tasks.className = "nwt-task-list"; const taskTitle = document.createElement("strong"); taskTitle.textContent = "選擇任務以顯示官方路徑"; tasks.append(taskTitle);
    hospital.tasks.forEach((task,index) => { const button = document.createElement("button"); button.type = "button"; button.className = "nwt-task-button"; button.textContent = nwtTaskLabel(task,index); button.setAttribute("aria-label",nwtTaskLabel(task,index) + (task.route?.length >= 2 ? "，顯示官方任務路徑" : "，官方未提供路徑")); button.addEventListener("click",(event) => { event.stopPropagation(); selectNwtResourceTask(hospital,task); }); tasks.append(button); }); popup.append(tasks); return popup;
  }
  function selectNwtResourceTask(hospital,task) {
    enforceNwtResourceFreshness();
    if (!state.resourceSnapshot || !state.map || !state.resourceRouteLayer) return; clearNwtResourceRoute(hospital.hospital_id); state.selectedResourceTaskId = task.task_id; state.selectedResourceHospitalId = hospital.hospital_id;
    applyMarkerEmphasis();
    const record = state.resourceMarkers.get(hospital.hospital_id); if (record) { record.marker.setIcon(nwtHospitalIcon(hospital.tasks.length,true)); record.marker.setPopupContent(nwtPopupContent(hospital,state.resourceSnapshot,task.task_id)); record.marker.openPopup(); }
    const route = (task.route || []).map(point => [point.latitude,point.longitude]);
    const points = route.slice();
    if (task.vehicle_start) points.push([task.vehicle_start.latitude,task.vehicle_start.longitude]);
    points.push([hospital.destination.latitude,hospital.destination.longitude]);
    if (route.length >= 2) window.L.polyline(route,{color:"#126277",weight:4,opacity:.84,lineJoin:"round"}).addTo(state.resourceRouteLayer);
    if (task.vehicle_start) window.L.circleMarker([task.vehicle_start.latitude,task.vehicle_start.longitude],{radius:7,color:"#0b3b46",weight:2,fillColor:"#fff",fillOpacity:1}).bindTooltip("車輛起點").addTo(state.resourceRouteLayer);
    window.L.circleMarker([hospital.destination.latitude,hospital.destination.longitude],{radius:7,color:"#126277",weight:2,fillColor:"#fff",fillOpacity:1}).bindTooltip("送醫目的地").addTo(state.resourceRouteLayer);
    const popupHeight = record?.marker.getPopup()?.getElement()?.offsetHeight || 0;
    const top = Math.min(popupHeight + 36, state.map.getSize().y - 90);
    state.map.fitBounds(points,{paddingTopLeft:[34,Math.max(34,top)],paddingBottomRight:[42,68],maxZoom:14,animate:false});
    record?.marker.getPopup()?.update();

    updateNwtTaskFeedSelection();
  }
  function syncNwtResources(snapshot) {
    if (!snapshot || !Array.isArray(snapshot.hospitals)) { showNwtResourceProblem(); return; }
    state.resourceEndpointEnabled = true;
    const freshness = nwtResourceFreshness(snapshot.observed_at,snapshot.stale);
    if (freshness === "expired") { showNwtResourceExpired(); populateScopeSelector(); return; }
    // A task key is snapshot-scoped; never carry a selected route across a new observation.
    if (state.resourceSnapshot && state.resourceSnapshot.observed_at !== snapshot.observed_at) clearNwtResourceRoute();
    state.resourceSnapshot = {...snapshot,stale:freshness === "stale"}; scheduleNwtResourceFreshness(); const wanted = new Set(); const hospitals = Array.isArray(snapshot.hospitals) ? snapshot.hospitals : []; let selectedTaskPresent = !state.selectedResourceTaskId;
    if (!initializeMap()) {
      setNwtResourceStatus("新北資源 · 地圖暫時無法使用",true);
      populateScopeSelector();
      if (state.mapResourceFocus) renderNwtTaskFeed();
      return;
    }
    hospitals.forEach((hospital) => { if (!hospital || !hospital.hospital_id || !hospital.destination || !Array.isArray(hospital.tasks) || !hospital.tasks.length) return; wanted.add(hospital.hospital_id); const position = [hospital.destination.latitude,hospital.destination.longitude]; const existing = state.resourceMarkers.get(hospital.hospital_id); const label = "新北救護送醫目的地：" + (hospital.hospital_name || "未提供名稱") + "，" + hospital.tasks.length + " 筆任務";
      if (state.selectedResourceHospitalId === hospital.hospital_id && hospital.tasks.some((task) => task.task_id === state.selectedResourceTaskId)) selectedTaskPresent = true;
      if (existing) { existing.hospital = hospital; existing.marker.setLatLng(position); existing.marker.setIcon(nwtHospitalIcon(hospital.tasks.length,state.selectedResourceHospitalId === hospital.hospital_id)); existing.marker.setPopupContent(nwtPopupContent(hospital,snapshot,state.selectedResourceTaskId)); existing.marker.options.title = label; existing.marker.options.alt = label; }
      else { const marker = window.L.marker(position,{icon:nwtHospitalIcon(hospital.tasks.length,false),keyboard:true,title:label,alt:label}); const record = {marker,hospital}; marker.bindPopup(nwtPopupContent(hospital,snapshot,null),{className:"nwt-popup",maxWidth:280,autoPanPadding:[12,12]}); marker.on("popupclose",() => { if (state.selectedResourceHospitalId === hospital.hospital_id) clearNwtResourceRoute(); returnAfterPopup(); }); marker.on("click",() => { if (state.mapMotion) state.mapMotion.clearFocus(false); clearNwtResourceRoute(); }); marker.addTo(state.resourceLayer); state.resourceMarkers.set(hospital.hospital_id,record); }
    });
    if (!selectedTaskPresent) clearNwtResourceRoute();
    state.resourceMarkers.forEach((record,id) => { if (wanted.has(id)) return; if (state.selectedResourceHospitalId === id) clearNwtResourceRoute(); state.resourceLayer.removeLayer(record.marker); state.resourceMarkers.delete(id); });
    if (!wanted.size) { setNwtResourceStatus("新北資源 · 目前無救護任務",freshness === "stale"); byId("nwtResourceLegend").hidden = true; if (state.mapResourceFocus) renderNwtTaskFeed(); populateScopeSelector(); return; }
    setNwtResourceStatus(freshness === "stale" ? "新北資源 · 資料可能過期" : "🏥 新北 · " + wanted.size + " 所目的地",freshness === "stale"); byId("nwtResourceLegend").hidden = false; byId("mapEmpty").hidden = true; populateScopeSelector();
    if (state.mapResourceFocus) renderNwtTaskFeed();
  }
  function showNwtResourceProblem() { if (state.mapResourceFocus) chooseScope(""); clearNwtResourcePresentation(); setNwtResourceStatus("新北資源 · 暫時無法驗證，已隱藏",true); }
  function scheduleNwtResourceFreshness() {
    if (state.resourceFreshnessTimer !== null) clearTimeout(state.resourceFreshnessTimer);
    if (!state.resourceSnapshot) { state.resourceFreshnessTimer = null; return; }
    const delay = nwtFreshnessDelay(state.resourceSnapshot.observed_at,state.resourceSnapshot.stale);
    state.resourceFreshnessTimer = setTimeout(() => { state.resourceFreshnessTimer = null; enforceNwtResourceFreshness(); },delay);
  }
  function enforceNwtResourceFreshness() {
    if (!state.resourceSnapshot) return;
    const freshness = nwtResourceFreshness(state.resourceSnapshot.observed_at,state.resourceSnapshot.stale);
    if (freshness === "expired") { showNwtResourceExpired(); return; }
    if (freshness === "stale" && !state.resourceSnapshot.stale) { state.resourceSnapshot.stale = true; if (state.mapResourceFocus) renderNwtTaskFeed(); setNwtResourceStatus("新北資源 · 資料可能過期",true); }
    scheduleNwtResourceFreshness();
  }
  function markerIcon(item,types) {
    const shell = document.createElement("div"); shell.className = "case-marker-shell"; shell.style.setProperty("--status-color",statusColorVariable(item)); if (item.coordinate_precision === "DISTRICT") shell.classList.add("is-approximate"); if (item.record_kind === "LIVE_UNRESOLVED") shell.classList.add("is-live-unresolved");
    if (state.selectedId === item.id) shell.classList.add("is-selected"); if (state.hoveredId === item.id) shell.classList.add("is-hovered"); if (types.includes("CASE_CREATED")) shell.classList.add("is-new"); if (types.includes("STATUS_CHANGED")) shell.classList.add("is-status-changed"); if (types.includes("UNITS_CHANGED")) shell.classList.add("is-units-changed"); if (types.includes("CASE_REAPPEARED")) shell.classList.add("is-reappeared"); if (types.includes("MAP_POSITION_UPDATED")) shell.classList.add("is-position-updated");
    const marker = document.createElement("div"); marker.className = "case-marker"; marker.append(caseIcon(item)); shell.append(marker); return window.L.divIcon({className:"",html:shell,iconSize:[34,40],iconAnchor:[17,38],popupAnchor:[0,-36]});
  }
  function updateMarkerVisual(record,item,types) {
    const element = record.marker.getElement(); const shell = element && element.querySelector(".case-marker-shell");
    if (!shell) { record.marker.setIcon(markerIcon(item,types)); return; }
    shell.style.setProperty("--status-color",statusColorVariable(item)); shell.classList.toggle("is-approximate",item.coordinate_precision === "DISTRICT"); shell.classList.toggle("is-live-unresolved",item.record_kind === "LIVE_UNRESOLVED");
    ["is-new","is-status-changed","is-units-changed","is-reappeared","is-position-updated"].forEach((className) => shell.classList.remove(className)); void shell.offsetWidth;
    if (types.includes("CASE_CREATED")) shell.classList.add("is-new"); if (types.includes("STATUS_CHANGED")) shell.classList.add("is-status-changed"); if (types.includes("UNITS_CHANGED")) shell.classList.add("is-units-changed"); if (types.includes("CASE_REAPPEARED")) shell.classList.add("is-reappeared"); if (types.includes("MAP_POSITION_UPDATED")) shell.classList.add("is-position-updated");
    const marker = shell.querySelector(".case-marker"); if (marker) marker.replaceChildren(caseIcon(item));
  }
  function popupDetail(label,value) { if (!value) return null; const row = document.createElement("div"); row.className = "case-popup-detail"; const name = document.createElement("span"); name.textContent = label; const content = document.createElement("strong"); content.textContent = value; row.append(name,content); return row; }
  function popupContent(item) {
    const popup = document.createElement("div"); popup.className = "case-popup"; const heading = document.createElement("div"); heading.className = "case-popup-heading"; const icon = document.createElement("span"); icon.className = "case-popup-icon"; icon.style.setProperty("--status-color",statusColorVariable(item)); icon.append(caseIcon(item));
    const summary = document.createElement("div"); const type = document.createElement("strong"); type.textContent = (item.case_class || "未分類案類") + " · " + (item.case_type || "未分類案別"); summary.append(type,makeStatusBadge(item)); heading.append(icon,summary);
    const location = document.createElement("p"); location.className = "case-popup-location"; location.textContent = item.location || "未提供地點"; popup.append(heading,location); const area = [item.municipality,item.district].filter(Boolean).join(" · "); if (area) { const district = document.createElement("p"); district.className = "case-popup-area"; district.textContent = area; popup.append(district); }
    const details = document.createElement("div"); details.className = "case-popup-details"; [popupDetail("派遣",(item.dispatch_units || []).join("、")),popupDetail("受理",acceptedTime(item)),popupDetail("定位",item.record_kind === "LIVE_UNRESOLVED" ? item.map_location_note : item.coordinate_precision === "DISTRICT" ? "行政區約略位置" : (item.location_precision === "ROAD" ? "道路級定位" : "較精確定位"))].filter(Boolean).forEach((row) => details.append(row)); if (details.childElementCount) popup.append(details); if (item.record_kind === "LIVE_UNRESOLVED") popup.append(makeTag("官方即時觀測；無可靠的永久案件歷程。","case-popup-area")); return popup;
  }
  function applyMarkerEmphasis() {
    const focusActive = Boolean(state.selectedId || state.selectedResourceTaskId); const mapElement = byId("caseMap"); const stage = mapElement.closest(".map-stage"); const sizeChanged = stage && stage.classList.contains("has-case-focus") !== focusActive; mapElement.classList.toggle("has-case-focus",focusActive); if (stage) stage.classList.toggle("has-case-focus",focusActive); if (sizeChanged && state.map) state.map.invalidateSize({pan:false});
    state.markers.forEach((record,id) => { const shell = record.marker.getElement() && record.marker.getElement().querySelector(".case-marker-shell"); if (!shell) return; const hoveredByGeography = state.geographyHover && (state.scopeSourceId ? districtLabel(record.item) : record.item.municipality) === state.geographyHover; shell.classList.toggle("is-selected",state.selectedId === id); shell.classList.toggle("is-hovered",state.hoveredId === id || hoveredByGeography); shell.classList.toggle("is-dimmed",focusActive && state.selectedId !== id); record.marker.setZIndexOffset(state.selectedId === id ? 1000 : state.hoveredId === id || hoveredByGeography ? 500 : 0); });
  }
  function animateMarkerPosition(record,next,done) {
    if (record.glideFrame) cancelAnimationFrame(record.glideFrame); const from = record.marker.getLatLng(); if (reducedMotion.matches) { record.marker.setLatLng(next); done(); return; } const started = performance.now(); const duration = 650;
    const step = (now) => { const progress = Math.min(1,(now - started) / duration); const eased = 1 - Math.pow(1 - progress,3); record.marker.setLatLng([from.lat + (next[0] - from.lat) * eased,from.lng + (next[1] - from.lng) * eased]); if (progress < 1) record.glideFrame = requestAnimationFrame(step); else { record.glideFrame = null; done(); } }; record.glideFrame = requestAnimationFrame(step);
  }
  function syncMarkers(changes,fromRefresh) {
    if (!initializeMap()) return; const changesById = changeMap(changes); const mappable = activeMapCases(); const wanted = new Set(); let approximateCount = 0; const positionEvents = [];
    mappable.forEach((item) => {
      const coordinates = safeCoordinates(item); if (!coordinates) return; wanted.add(item.id); if (item.coordinate_precision === "DISTRICT") approximateCount += 1; const types = (changesById.get(item.id) || []).slice(); const existing = state.markers.get(item.id); const label = (item.district || "未提供行政區") + " " + (item.case_class || "未分類案類") + " " + (item.case_type || "未分類案別") + " " + displayStatus(item) + (item.record_kind === "LIVE_UNRESOLVED" ? "；行政區代表點，非案件發生位置" : "");
      if (!existing && state.initialized && fromRefresh && state.positions.has(item.id) && state.positions.get(item.id) === null) { types.push("MAP_POSITION_UPDATED"); positionEvents.push({caseId:item.id,type:"MAP_POSITION_UPDATED"}); }
      if (existing) {
        if (existing.removeTimer) { clearTimeout(existing.removeTimer); existing.removeTimer = null; const shell = existing.marker.getElement() && existing.marker.getElement().querySelector(".case-marker-shell"); if (shell) shell.classList.remove("is-leaving"); }
        const positionChanged = existing.latitude !== coordinates.latitude || existing.longitude !== coordinates.longitude || existing.coordinatePrecision !== item.coordinate_precision; if (positionChanged && state.initialized && fromRefresh) { types.push("MAP_POSITION_UPDATED"); positionEvents.push({caseId:item.id,type:"MAP_POSITION_UPDATED"}); }
        const finish = () => { existing.item = item; existing.latitude = coordinates.latitude; existing.longitude = coordinates.longitude; existing.coordinatePrecision = item.coordinate_precision; updateMarkerVisual(existing,item,types); existing.marker.setPopupContent(popupContent(item)); const element = existing.marker.getElement(); if (element) element.setAttribute("aria-label",label); applyMarkerEmphasis(); };
        existing.marker.options.title = label; existing.marker.options.alt = label; if (positionChanged && fromRefresh) animateMarkerPosition(existing,[coordinates.latitude,coordinates.longitude],finish); else { existing.marker.setLatLng([coordinates.latitude,coordinates.longitude]); finish(); }
      } else {
        const marker = window.L.marker([coordinates.latitude,coordinates.longitude],{icon:markerIcon(item,types),keyboard:true,title:label,alt:label}); const record = {marker,item,latitude:coordinates.latitude,longitude:coordinates.longitude,coordinatePrecision:item.coordinate_precision,removeTimer:null,glideFrame:null}; marker.bindPopup(popupContent(item)); marker.on("mouseover",() => setHovered(item.id)); marker.on("mouseout",() => setHovered(null)); marker.on("click",() => selectCase(item.id,{scroll:true,popup:true})); marker.on("popupclose",() => { if (state.selectedId === item.id && state.mapMotion) state.mapMotion.clearFocus(true); returnAfterPopup(); }); marker.addTo(state.markerLayer); state.markers.set(item.id,record);
      }
    });
    state.markers.forEach((record,id) => {
      if (wanted.has(id)) return; const leaving = (changesById.get(id) || []).includes("CASE_NOT_LISTED"); const remove = () => { if (record.glideFrame) cancelAnimationFrame(record.glideFrame); state.markerLayer.removeLayer(record.marker); if (state.markers.get(id) === record) state.markers.delete(id); };
      if (leaving && fromRefresh && !reducedMotion.matches) { const shell = record.marker.getElement() && record.marker.getElement().querySelector(".case-marker-shell"); if (shell) shell.classList.add("is-leaving"); record.removeTimer = setTimeout(remove,720); } else remove();
    });
    if (fromRefresh) { const nextPositions = new Map(); state.cases.forEach((item) => { const coordinates = safeCoordinates(item); nextPositions.set(item.id,coordinates ? [coordinates.latitude,coordinates.longitude,item.coordinate_precision] : null); }); state.positions = nextPositions; }
    const liveWithoutDistrict = mappable.filter((item) => item.record_kind === "LIVE_UNRESOLVED" && !safeCoordinates(item)).length;
    const waitingCount = Math.max(0,mappable.length - wanted.size - liveWithoutDistrict); byId("mapCount").textContent = wanted.size + " / " + mappable.length + " 已定位" + (approximateCount ? " · " + approximateCount + " 約略" : "") + (waitingCount ? " · " + waitingCount + " 定位中" : "") + (liveWithoutDistrict ? " · " + liveWithoutDistrict + " 無可用行政區定位" : "");
    if (state.mapResourceFocus) byId("mapCount").textContent = state.resourceSnapshot ? state.resourceMarkers.size + " 所送醫目的地" : "資料待驗證";
    if (!wanted.size && !state.resourceMarkers.size) { const onlyUnlocatedLive = mappable.length > 0 && liveWithoutDistrict === mappable.length; setMapMessage(onlyUnlocatedLive ? "目前無可用行政區定位" : mappable.length ? "等待背景定位" : "目前沒有符合條件的進行中案件",onlyUnlocatedLive ? "官方資料未提供可安全定位的行政區；即時資料仍可在列表查看。" : mappable.length ? "背景排程會持續處理地址；案件資料仍可在列表查看。" : "調整篩選條件即可重新顯示案件。"); }
    else { byId("mapEmpty").hidden = true; state.map.invalidateSize(); }
    if (fromRefresh && state.mapMotion && !state.mapMotion.scopeBaselineFromCases && !state.mapMotion.userView && !state.mapMotion.focusId && Date.now() >= state.mapMotion.userActiveUntil) {
      const scopeBounds = activeMapCases().map(safeCoordinates).filter(Boolean).map((coordinates) => [coordinates.latitude,coordinates.longitude]);
      if (scopeBounds.length) state.mapMotion.establishScopeBaseline(scopeBounds,mapConfigForScope());
    }
    if (positionEvents.length) recordActivity(positionEvents,new Map(),new Map(state.cases.map((item) => [item.id,item]))); applyMarkerEmphasis();
  }
  function setHovered(id) { state.hoveredId = id; document.querySelectorAll(".case-item").forEach((row) => row.classList.toggle("is-hovered",row.dataset.caseId === id)); applyMarkerEmphasis(); }
  function selectCase(id,options) {
    const item = state.cases.find((entry) => entry.id === id); if (!item) return; clearNwtResourceRoute(); const record = state.markers.get(id); const stackedLayout = narrowLayout.matches;
    if (record && options.revealMap && stackedLayout) setMobileView(true,document.querySelector('[data-case-id="' + CSS.escape(id) + '"]'));
    state.selectedId = id; document.querySelectorAll(".case-item").forEach((row) => row.classList.toggle("is-selected",row.dataset.caseId === id)); if (record && state.mapMotion) state.mapMotion.focusCase(id,record,item,options.popup); else applyMarkerEmphasis();

    if (options.scroll && !stackedLayout) { let row = document.querySelector('[data-case-id="' + CSS.escape(id) + '"]'); if (!row) { state.quickStatus = ""; state.geographyFilter = null; byId("statusFilter").value = ""; byId("keywordFilter").value = ""; renderQuickFilters(); renderFilteredView(); row = document.querySelector('[data-case-id="' + CSS.escape(id) + '"]'); } if (row) row.scrollIntoView({behavior:reducedMotion.matches ? "auto" : "smooth",block:"nearest"}); }
  }

  function activityItem(change,before,after) {
    const item = after || before; if (!item) return null; let detail = (item.case_class || "未分類") + (item.case_type ? " · " + item.case_type : "");
    if (change.type === "STATUS_CHANGED" && before && after) detail = statusFor(before)[0] + " → " + statusFor(after)[0];
    if (change.type === "UNITS_CHANGED") detail = (after.dispatch_units || []).join("、") || "派遣內容已更新";
    if (change.type === "MAP_POSITION_UPDATED") detail = item.coordinate_precision === "DISTRICT" ? "位置已更新" : "已取得道路級位置";
    return {id:change.type + "-" + change.caseId + "-" + Date.now() + "-" + Math.random().toString(16).slice(2),caseId:change.caseId,type:change.type,sourceId:item.source_id,municipality:item.municipality || "公開來源",detail,filterItem:item,occurredAt:Date.now()};
  }
  function recordActivity(changes,beforeById,afterById) {
    changes.forEach((change) => { const event = activityItem(change,beforeById.get(change.caseId),afterById.get(change.caseId)); if (event) state.activityEvents.unshift(event); }); state.activityEvents = state.activityEvents.filter((event) => Date.now() - event.occurredAt <= ACTIVITY_WINDOW_MS).slice(0,80); renderActivity();
    const latest = scopedActivity()[0]; if (latest) flashMapActivity(latest);
  }
  function scopedActivity() { return state.activityEvents.filter((event) => (!state.scopeSourceId || event.sourceId === state.scopeSourceId) && matchesFilters(event.filterItem)); }
  function flashMapActivity(event) { const target = byId("mapActivity"); const meta = eventMeta[event.type] || ["資料更新",""]; target.querySelector("span").textContent = event.municipality + meta[0]; target.classList.add("has-event"); clearTimeout(state.mapActivityTimer); state.mapActivityTimer = setTimeout(() => { target.querySelector("span").textContent = "監看中"; target.classList.remove("has-event"); },2800); }
  function renderActivity() {
    const events = scopedActivity(); const hud = byId("mapEventHud"); const list = byId("mapEventList"); list.replaceChildren(); events.slice(0,3).forEach((event,index) => { const meta = eventMeta[event.type] || ["資料更新","generic"]; const actionable = state.cases.some((item) => item.id === event.caseId); const entry = document.createElement(actionable ? "button" : "div"); if (actionable) entry.type = "button"; entry.className = "map-event-item event-" + meta[1] + (actionable ? "" : " is-informational"); entry.style.setProperty("--event-opacity",String(Math.max(.45,1 - index * .28))); const title = document.createElement("strong"); title.textContent = meta[0]; const detail = document.createElement("span"); detail.textContent = event.municipality + " · " + event.detail; const time = document.createElement("small"); time.textContent = relativeTime(new Date(event.occurredAt).toISOString()); entry.append(title,detail,time); if (actionable) entry.addEventListener("click",() => selectCase(event.caseId,{scroll:true,popup:true})); list.append(entry); }); hud.classList.toggle("is-idle",events.length === 0);
    renderLiveActivity(events);
  }
  function renderLiveActivity(events) {
    const target = byId("liveActivity"); target.replaceChildren(); const order = ["CASE_CREATED","STATUS_CHANGED","UNITS_CHANGED","MAP_POSITION_UPDATED","CASE_REAPPEARED","CASE_NOT_LISTED"]; const counts = new Map(order.map((type) => [type,0])); events.forEach((event) => counts.set(event.type,(counts.get(event.type) || 0) + 1)); byId("activityTotal").textContent = events.length + " 次變化";
    const list = document.createElement("div"); list.className = "activity-counts"; order.forEach((type) => { const meta = eventMeta[type]; const row = document.createElement("div"); const label = document.createElement("span"); label.textContent = meta[0]; const value = document.createElement("strong"); value.textContent = String(counts.get(type) || 0); row.append(label,value); list.append(row); });
    const trend = document.createElement("div"); trend.className = "activity-trend"; trend.setAttribute("aria-label","最近 60 分鐘頁面活動趨勢"); const now = Date.now(); const buckets = Array.from({length:5},() => 0); events.forEach((event) => { const age = now - event.occurredAt; const bucket = Math.min(4,Math.floor(age / (ACTIVITY_WINDOW_MS / 5))); buckets[4 - bucket] += 1; }); const max = Math.max(1,...buckets); buckets.forEach((count,index) => { const column = document.createElement("span"); column.style.setProperty("--activity-height",Math.max(8,(count / max) * 100) + "%"); column.title = String((index - 4) * 12) + " 分鐘：" + count + " 次"; trend.append(column); }); target.append(list,trend);
  }
  function renderGeography() {
    const target = byId("geographyChart"); target.replaceChildren(); byId("geographyTitle").textContent = state.scopeSourceId ? "即時行政區分布" : "即時各縣市分布"; const counts = new Map(); state.cases.filter((item) => matchesFilters(item,true)).forEach((item) => { const label = state.scopeSourceId ? districtLabel(item) : item.municipality || "未提供"; counts.set(label,(counts.get(label) || 0) + 1); }); const entries = Array.from(counts.entries()).sort((a,b) => b[1] - a[1]).slice(0,10); const max = Math.max(1,...entries.map((entry) => entry[1]));
    entries.forEach(([label,count]) => { const button = document.createElement("button"); button.type = "button"; button.className = "bar-row interactive-bar"; button.setAttribute("aria-pressed",String(state.geographyFilter === label)); const name = document.createElement("span"); name.textContent = label; const bar = document.createElement("span"); bar.className = "bar-meter"; bar.style.setProperty("--bar-size",(count / max) * 100 + "%"); const value = document.createElement("strong"); value.className = "bar-value"; value.textContent = count + " 件"; button.append(name,bar,value); button.addEventListener("mouseenter",() => { state.geographyHover = label; applyMarkerEmphasis(); }); button.addEventListener("mouseleave",() => { state.geographyHover = null; applyMarkerEmphasis(); }); button.addEventListener("focus",() => { state.geographyHover = label; applyMarkerEmphasis(); }); button.addEventListener("blur",() => { state.geographyHover = null; applyMarkerEmphasis(); }); button.addEventListener("click",() => { state.geographyFilter = state.geographyFilter === label ? null : label; byId("clearGeography").hidden = !state.geographyFilter; renderFilteredView(); }); target.append(button); });
    if (!entries.length) { const empty = document.createElement("p"); empty.className = "empty-copy"; empty.textContent = "目前尚無即時案件"; target.append(empty); }
  }
  function renderFilteredView() { if (state.selectedId && !filteredCases().some((item) => item.id === state.selectedId) && state.mapMotion) state.mapMotion.clearFocus(true); renderFeed([]); syncMarkers([],false); renderGeography(); renderActivity(); }

  function addDetailField(parent,label,value) { const row = document.createElement("div"); const name = document.createElement("span"); const content = document.createElement("strong"); name.textContent = label; content.textContent = value || "—"; row.append(name,content); parent.append(row); }
  function parseEventValue(value) {
    if (value && typeof value === "object") return value;
    if (typeof value !== "string" || !value.trim()) return null;
    try { return JSON.parse(value); } catch (_) { return value; }
  }
  function eventObject(value) {
    const parsed = parseEventValue(value); return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : null;
  }
  function eventString(value) { return typeof value === "string" && value.trim() ? value.trim() : ""; }
  function eventArray(value) {
    const parsed = parseEventValue(value);
    if (typeof parsed === "string") {
      const text = parsed.trim(); if (!text || text === "資料無法判讀") return null;
      return text.split("、").map((item) => item.trim()).filter(Boolean);
    }
    if (!Array.isArray(parsed)) return null;
    const values = parsed.filter((item) => typeof item === "string" && item.trim()).map((item) => item.trim());
    return values.length === parsed.length ? values : null;
  }
  function statusDisplay(value) {
    const parsed = eventObject(value) || (typeof value === "object" && value !== null ? value : null);
    if (parsed) {
      const normalized = eventString(parsed.normalized || parsed.normalized_status || parsed.code);
      const raw = eventString(parsed.raw || parsed.raw_status || parsed.label || parsed.name);
      if (raw) return raw;
      if (normalized && statusMeta[normalized]) return statusMeta[normalized][0];
      return "";
    }
    const text = eventString(value); if (!text || /[<>]/u.test(text)) return "";
    const projected = /^(.+?)（[A-Z][A-Z_]*）$/u.exec(text); if (projected) return projected[1];
    return statusMeta[text] ? statusMeta[text][0] : text;
  }
  function eventText(parent,tag,className,value) { const node = document.createElement(tag); node.className = className; node.textContent = value; parent.append(node); return node; }
  function eventChange(parent,label,value) { if (!value) return; const row = document.createElement("div"); row.className = "timeline-change"; eventText(row,"span","timeline-change-label",label); eventText(row,"strong","timeline-change-value",value); parent.append(row); }
  function semanticEventDisplay(event) {
    const display = event && event.display && typeof event.display === "object" && !Array.isArray(event.display) ? event.display : null;
    if (!display) return null;
    const title = eventString(display.title || display.label || display.heading);
    const detail = eventString(display.detail || display.summary || display.description);
    const oldText = eventString(display.old || display.previous || display.before || display.from || display.old_value);
    const newText = eventString(display.new || display.next || display.after || display.to || display.new_value);
    const added = eventArray(display.added || display.additions);
    const removed = eventArray(display.removed || display.removals);
    const reordered = display.reordered === true || display.order_changed === true;
    return { title,detail,oldText,newText,added,removed,reordered };
  }
  function timelineEventPresentation(event) {
    const type = eventString(event && (event.event_type || event.type));
    const semantic = semanticEventDisplay(event);
    let title = semantic && semantic.title;
    let detail = semantic && semantic.detail;
    const changes = [];
    if (type === "STATUS_CHANGED") {
      title = title || "狀態更新";
      const oldStatus = semantic && semantic.oldText || statusDisplay(event.old_value);
      const newStatus = semantic && semantic.newText || statusDisplay(event.new_value);
      if (!detail && oldStatus && newStatus) detail = oldStatus + " → " + newStatus;
      if (!detail && (oldStatus || newStatus)) detail = (oldStatus || "未提供") + " → " + (newStatus || "未提供");
      if (!detail) detail = "狀態資料已更新";
    } else if (type === "UNITS_CHANGED") {
      title = title || "派遣分隊更新";
      const oldUnits = eventArray(event.old_value); const newUnits = eventArray(event.new_value);
      const added = semantic && semantic.added || (oldUnits && newUnits ? newUnits.filter((unit) => !oldUnits.includes(unit)) : null);
      const removed = semantic && semantic.removed || (oldUnits && newUnits ? oldUnits.filter((unit) => !newUnits.includes(unit)) : null);
      const reordered = semantic && semantic.reordered || Boolean(oldUnits && newUnits && !added.length && !removed.length && oldUnits.some((unit,index) => newUnits[index] !== unit));
      if (added && added.length) changes.push(["新增",added.join("、")]);
      if (removed && removed.length) changes.push(["移除",removed.join("、")]);
      if (reordered) changes.push(["順序","派遣分隊順序調整（內容相同）"]);
      if (!detail && !changes.length && (!oldUnits || !newUnits)) detail = "派遣分隊資料已更新";
      if (!detail && !changes.length) detail = "派遣分隊內容未變，僅觀察到資料更新";
    } else if (type === "LOCATION_CHANGED") {
      title = title || "地點資訊更新";
      const oldLocation = semantic && semantic.oldText || eventString(event.old_value);
      const newLocation = semantic && semantic.newText || eventString(event.new_value);
      if (!detail && oldLocation && newLocation && oldLocation !== newLocation) detail = oldLocation + " → " + newLocation;
      if (!detail) detail = "官方地點資料有更新，但公開精度下無法顯示具體差異。";
    } else if (type === "CASE_CREATED") {
      title = title || "首次觀察到案件";
      detail = detail || "系統首次在官方公開列表中觀察到此案件。";
    } else if (type === "CASE_NOT_LISTED") {
      title = title || "案件已離開官方即時列表";
      detail = detail || "系統連續觀察後，確認此案件已不在目前的官方列表；這不代表案件已結案。";
    } else if (type === "CASE_REAPPEARED") {
      title = title || "案件重新出現在官方即時列表";
      detail = detail || "同一個既有識別鍵再次出現；這不代表消防局重新派遣。";
    } else if (type === "IDENTITY_AMBIGUITY") {
      title = title || "案件身分辨識需留意";
      detail = detail || "系統觀察到可能相似的公開案件，未自動合併或改綁。";
    } else {
      title = title || "案件資料更新";
      detail = detail || "這筆變化的欄位內容無法安全解讀，僅保留事件時間。";
    }
    if (semantic && semantic.oldText && semantic.newText && type !== "STATUS_CHANGED") detail = detail || semantic.oldText + " → " + semantic.newText;
    if (semantic && semantic.added && semantic.added.length && !changes.some((change) => change[0] === "新增")) changes.push(["新增",semantic.added.join("、")]);
    if (semantic && semantic.removed && semantic.removed.length && !changes.some((change) => change[0] === "移除")) changes.push(["移除",semantic.removed.join("、")]);
    if (semantic && semantic.reordered && !changes.some((change) => change[0] === "順序")) changes.push(["順序","派遣分隊順序調整（內容相同）"]);
    return {title,detail,changes};
  }
  function renderTimelineEvent(event,index) {
    const row = document.createElement("li"); row.className = "timeline-event"; row.dataset.eventIndex = String(index);
    const time = document.createElement("time"); const observedAt = event && typeof event.observed_at === "string" ? event.observed_at : "";
    if (observedAt) { time.dateTime = observedAt; const date = new Date(observedAt); time.textContent = Number.isNaN(date.getTime()) ? "時間未提供" : dateTimeFormatter.format(date); } else time.textContent = "時間未提供";
    const body = document.createElement("div"); body.className = "timeline-event-body"; const presentation = timelineEventPresentation(event || {});
    eventText(body,"strong","timeline-event-title",presentation.title); if (presentation.detail) eventText(body,"p","timeline-event-detail",presentation.detail);
    if (presentation.changes.length) { const changes = document.createElement("div"); changes.className = "timeline-change-list"; presentation.changes.forEach((change) => eventChange(changes,change[0],change[1])); body.append(changes); }
    row.append(time,body); return row;
  }
  let detailRequest = 0;
  async function openCaseDetails(id) {
    const request = ++detailRequest;
    byId("detailTitle").textContent = "案件詳情";
    const dialog = byId("caseDialog"); const content = byId("detailContent"); content.replaceChildren(makeTag("正在讀取案件詳情…","empty-copy")); if (typeof dialog.showModal === "function" && !dialog.open) dialog.showModal(); else dialog.setAttribute("open","");
    try { const [caseResult,eventResult] = await Promise.all([getJson("/api/v1/cases/" + encodeURIComponent(id)),getJson("/api/v1/cases/" + encodeURIComponent(id) + "/events")]); if (request !== detailRequest || !dialog.open) return; const item = caseResult.data; byId("detailTitle").textContent = (item.case_class || "未分類案類") + "／" + (item.case_type || "未分類案別") + " · " + (item.district || "未提供"); const summary = document.createElement("section"); summary.className = "detail-summary"; addDetailField(summary,"受理時間",acceptedTime(item) + "（" + relativeTime(item.accepted_at) + "）"); addDetailField(summary,"案類",item.case_class || "未分類"); addDetailField(summary,"案別",item.case_type || "未分類"); addDetailField(summary,"地點",item.location || "未提供"); addDetailField(summary,"派遣分隊",(item.dispatch_units || []).join("、") || "未提供"); addDetailField(summary,statusUnconfirmed(item) ? "最後觀測狀態（待確認）" : "目前觀察狀態",item.raw_status || statusFor(item)[0]); const note = document.createElement("p"); note.className = "timeline-note"; note.textContent = "以下時間是系統第一次觀察到變化的時間，不是消防局內部精確事件發生時間。相同分鐘的不同變化仍會分開列出。"; const timeline = document.createElement("ol"); timeline.className = "timeline"; const events = eventResult && Array.isArray(eventResult.data) ? eventResult.data : []; events.forEach((event,index) => timeline.append(renderTimelineEvent(event,index))); if (!events.length) { const empty = document.createElement("li"); empty.className = "timeline-empty"; empty.textContent = "目前沒有可顯示的案件事件。"; timeline.append(empty); } content.replaceChildren(summary,note,timeline); if (eventResult && eventResult.meta && eventResult.meta.has_more) { const limit = Number(eventResult.meta.event_history_limit) || events.length; const limited = document.createElement("p"); limited.className = "timeline-note"; limited.textContent = "為維持頁面效能，目前僅顯示最早的 " + limit + " 筆歷程。"; content.append(limited); } }
    catch (error) { if (request !== detailRequest || !dialog.open) return; content.replaceChildren(makeTag(error instanceof Error ? error.message : "案件詳情讀取失敗","empty-copy")); }
  }
  function updateMetric(id,value) { const target = byId(id); const next = String(value); if (target.textContent === next) return; const animate = state.metricInitialized && !reducedMotion.matches; target.textContent = next; if (animate) { target.classList.remove("metric-updated"); requestAnimationFrame(() => target.classList.add("metric-updated")); setTimeout(() => target.classList.remove("metric-updated"),300); } }
  function applySummary(data) {
    if (!updateSummaryVisibility()) return;
    updateMetric("todayTotal",data.today_total); if (state.initialized) updateMetric("currentDispatch",state.cases.length); const nationwide = !state.scopeSourceId; byId("todayLabel").textContent = nationwide ? "今日公開案件" : "今日案件"; byId("topUnitLabel").textContent = nationwide ? "目前有資料縣市" : "出勤最多分隊"; byId("topDistrictLabel").textContent = nationwide ? "今日案件最多縣市" : "今日案件最多行政區";
    if (nationwide) { const jurisdictions = Object.entries(data.by_jurisdiction || {}).sort((a,b) => Number(b[1]) - Number(a[1])); updateMetric("topUnit",jurisdictions.length); byId("topUnitCount").textContent = "今日有公開案件"; const leader = jurisdictions.length ? scopeSources().find((source) => (source.jurisdiction_code || source.jurisdiction) === jurisdictions[0][0]) : null; updateMetric("topDistrict",leader ? leader.municipality : jurisdictions.length ? jurisdictions[0][0] : "—"); byId("topDistrictCount").textContent = jurisdictions.length ? jurisdictions[0][1] + " 件" : "今日尚無資料"; }
    else { updateMetric("topUnit",data.top_dispatch_unit ? data.top_dispatch_unit.name : "—"); byId("topUnitCount").textContent = data.top_dispatch_unit ? data.top_dispatch_unit.count + " 次派遣" : "今日尚無資料"; updateMetric("topDistrict",data.top_district ? data.top_district.name : "—"); byId("topDistrictCount").textContent = data.top_district ? data.top_district.count + " 件" : "今日尚無資料"; }
    state.metricInitialized = true;
  }
  function applyHealth(data) {
    const copy = {source_certificate_expired:"來源網站憑證已過期",collector_fetch_failed:"收集器抓取失敗",source_freshness_delayed:"資料延遲",no_recent_successful_observation:"來源逾時",no_recent_successful_crawl:"資料逾時",latest_crawl_failed:"最新資料抓取失敗",crawler_run_stalled:"後台同步中斷",crawl_in_progress:"資料更新中",telegram_failed_outbox:"通知傳送失敗",telegram_pending_backlog:"通知佇列壅塞"};
    const sources = data.sources || {}; const healthSources = Object.values(sources); const degraded = healthSources.filter((source) => source.status !== "healthy");
    renderHealthHeader(data); const stateLink = byId("systemState");
    const degradedNames = degraded.map((source) => { const reasons = Array.isArray(source.reasons) ? source.reasons : []; return source.municipality + " · " + (copy[reasons.includes("source_certificate_expired") ? "source_certificate_expired" : reasons.includes("collector_fetch_failed") ? "collector_fetch_failed" : reasons[0]] || "資料需留意"); }); stateLink.title = degradedNames.join("；");
    const scopedHealth = state.scopeSourceId ? sources[state.scopeSourceId] : null; const lastSuccessfulFetch = state.scopeSourceId && !state.mapResourceFocus ? scopedHealth?.lastSuccessfulFetch : (data.source && data.source.lastSuccessfulFetch) || healthSources.map((source) => source.lastSuccessfulFetch).filter(Boolean).sort().at(-1); const freshness = dashboardFreshness(scopedHealth);
    const text = state.scopeSourceId && freshness !== "fresh"
      ? (scopedHealth?.reasons?.includes("source_certificate_expired") ? copy.source_certificate_expired : freshnessLabel(freshness)) + (lastSuccessfulFetch ? " · 最後成功 " + dateTimeFormatter.format(new Date(lastSuccessfulFetch)) : " · 等待同步")
      : lastSuccessfulFetch ? "資料同步 " + timeFormatter.format(new Date(lastSuccessfulFetch)) : "尚無成功同步"; byId("headerLastUpdated").textContent = text; byId("operationsLastUpdated").textContent = text; document.querySelector(".live-dot").classList.toggle("degraded",data.status !== "healthy");
  }
  function applyCases(next,silent) {
    // Resource view receives the nationwide feed. Count before narrowing the displayed list.
    updateScopeCounts(next);
    if (state.mapResourceFocus) next = next.filter((item) => item.municipality === "新北市");
    const beforeCases = state.cases.filter((item) => item.record_kind !== "LIVE_UNRESOLVED"); const trackedNext = next.filter((item) => item.record_kind !== "LIVE_UNRESOLVED"); const baselineOnly = !state.initialized || silent; const diff = detectCaseChanges(beforeCases,trackedNext,state.removedIds,baselineOnly); const cameraChanges = baselineOnly ? [] : selectMotionChanges(diff.changes,trackedNext); const boundedMotion = cameraChanges.length !== diff.changes.length; state.removedIds = diff.removedIds; state.cases = next; if (state.selectedId && !next.some((item) => item.id === state.selectedId) && state.mapMotion) state.mapMotion.clearFocus(false); scheduleLiveSnapshotExpiry(); updateMetric("currentDispatch",next.length); updateFilterOptions(); renderQuickFilters(); renderFeed(diff.changes); syncMarkers(diff.changes,true); renderGeography(); populateScopeSelector();
    if (!baselineOnly && diff.changes.length) { const before = new Map(beforeCases.map((item) => [item.id,item])); const after = new Map(next.map((item) => [item.id,item])); recordActivity(diff.changes,before,after); const created = cameraChanges.filter((change) => change.type === "CASE_CREATED").map((change) => change.caseId); if (state.mapMotion) state.mapMotion.enqueueCreated(created); }
    state.initialized = true; if (boundedMotion) byId("feedMessage").textContent = cameraChanges.length ? "資料變化較多，已聚焦最新觀察到的新案件" : "資料變化較多，已直接同步最新案件";
  }
  function showError(message) { const banner = byId("errorBanner"); banner.textContent = message; banner.hidden = false; }
  function scheduleLiveSnapshotExpiry() {
    if (state.liveExpiryTimer !== null) clearTimeout(state.liveExpiryTimer);
    state.liveExpiryTimer = null;
    const liveRows = state.cases.filter((item) => item.record_kind === "LIVE_UNRESOLVED" && Number.isFinite(Date.parse(item.observed_at)));
    if (!liveRows.length) return;
    const now = Date.now(); const nextAt = Math.min(...liveRows.map((item) => {
      const observed = Date.parse(item.observed_at); return observed + (now - observed < 5 * 60_000 ? 5 * 60_000 : 15 * 60_000);
    }));
    state.liveExpiryTimer = setTimeout(() => {
      const checkedAt = Date.now();
      state.cases = state.cases.flatMap((item) => {
        if (item.record_kind !== "LIVE_UNRESOLVED") return [item];
        const age = checkedAt - Date.parse(item.observed_at);
        if (!Number.isFinite(age) || age >= 15 * 60_000) return [];
        if (age >= 5 * 60_000) item.snapshot_freshness = "STALE";
        return [item];
      });
      if (state.selectedId && !state.cases.some((item) => item.id === state.selectedId) && state.mapMotion) state.mapMotion.clearFocus(false);
      updateScopeCounts(state.cases); updateMetric("currentDispatch",state.cases.length); populateScopeSelector(); updateFilterOptions(); renderQuickFilters(); renderGeography(); renderFeed([]); syncMarkers([],false); scheduleLiveSnapshotExpiry();
    },Math.max(0,nextAt - now));
  }
  function pulseLiveIndicator() { const target = byId("liveIndicator"); target.classList.remove("sync-ok"); requestAnimationFrame(() => target.classList.add("sync-ok")); setTimeout(() => target.classList.remove("sync-ok"),400); }
  function updateRefreshCountdown() {
    const target = byId("lastUpdated"); if (state.refreshing) { target.textContent = state.refreshMessage || "同步中…"; return; } if (state.refreshMessage) { target.textContent = state.refreshMessage; return; } if (!Number.isFinite(state.nextRefreshAt)) { target.textContent = "準備自動同步"; return; } const seconds = Math.max(0,Math.ceil((state.nextRefreshAt - Date.now()) / 1000)); const text = "下次同步 " + String(Math.floor(seconds / 60)).padStart(2,"0") + ":" + String(seconds % 60).padStart(2,"0"); target.textContent = text; if (!state.refreshing) byId("operationsLastUpdated").textContent = text;
  }
  function setRefreshPresentation(active,message) { const button = byId("refreshButton"); button.disabled = active; button.classList.toggle("is-refreshing",active); button.setAttribute("aria-busy",String(active)); byId("refreshButtonLabel").textContent = active ? "同步中…" : "立即同步"; clearTimeout(state.refreshFeedbackTimer); state.refreshFeedbackTimer = null; state.refreshMessage = message || null; if (message) { const target = byId("lastUpdated"); const feedback = byId("refreshFeedback"); feedback.textContent = message; byId("operationsLastUpdated").textContent = message; target.classList.remove("updated"); if (!active) requestAnimationFrame(() => target.classList.add("updated")); } updateRefreshCountdown(); if (!active && message) state.refreshFeedbackTimer = setTimeout(() => { state.refreshMessage = null; byId("lastUpdated").classList.remove("updated"); updateRefreshCountdown(); },2200); }
  function dueRefreshKinds(now = Date.now()) { return REFRESH_KINDS.filter((kind) => state.refreshPlans[kind].dueAt <= now); }
  function recordRefreshResult(kind,succeeded,now = Date.now(),randomValue = Math.random()) {
    const plan = state.refreshPlans[kind]; plan.failures = succeeded ? 0 : plan.failures + 1;
    plan.dueAt = now + calculateLiveRefreshDelay(plan.intervalMs,plan.failures,randomValue);
  }
  function applySourceFreshness(sources) {
    const next = new Map(Object.entries(sources || {}).map(([id,source]) => [id,dashboardFreshness(source)]));
    const changed = next.size !== sourceFreshness.size || [...next].some(([id,value]) => sourceFreshness.get(id) !== value);
    sourceFreshness = next;
    if (changed) {
      populateScopeSelector();
      if (state.initialized && !state.mapResourceFocus) renderFilteredView();
    }
  }
  async function refreshAll(manual,silent,requestedKinds) {
    if (state.refreshing) return;
    state.refreshing = true;
    const started = Date.now();
    const scopeEpoch = state.scopeEpoch;
    const sourceId = state.scopeSourceId;
    const requested = new Set(requestedKinds);
    let failed = false;
    let summary = null;
    if (manual) { clearTimeout(state.refreshFeedbackTimer); setRefreshPresentation(true,"正在讀取最新資料…"); }
    else updateRefreshCountdown();

    // Commit each result when ready. The scheduler still allows only one batch in flight.
    async function receive(kind,request) {
      const scoped = kind === "cases" || kind === "stats";
      try {
        const result = await request;
        if (kind === "cases") {
          if (scopeEpoch !== state.scopeEpoch) return;
          applyCases(result,silent);
          state.lastCompleteAt = Date.now();
          state.lastCompleteScopeEpoch = scopeEpoch;
          byId("errorBanner").hidden = true;
          pulseLiveIndicator();
          if (silent && !state.mapResourceFocus) byId("feedMessage").textContent = "已同步最新案件";
        } else if (kind === "stats") {
          if (scopeEpoch !== state.scopeEpoch) return;
          summary = result.data;
          applySummary(summary);
        } else if (kind === "health") {
          applySourceFreshness(result.sources);
          applyHealth(result);
        } else if (kind === "meta") {
          state.sourceMeta = result.data;
          populateScopeSelector();
          updateSummaryVisibility();
          // Resolve leader labels when stats arrived before municipality metadata.
          if (summary && scopeEpoch === state.scopeEpoch) applySummary(summary);
        } else if (kind === "nwt") {
          const resource = result;
          if (!resource.enabled) { state.resourceEndpointEnabled = false; hideNwtResourcePresentation(); }
          else if (!state.resourceSnapshot || !(Date.parse(resource.snapshot.observed_at) < Date.parse(state.resourceSnapshot.observed_at))) {
            syncNwtResources(resource.snapshot);
          }
        }
        if (kind !== "meta") recordRefreshResult(kind,true);
      } catch (error) {
        if (scoped && scopeEpoch !== state.scopeEpoch) return;
        failed = true;
        if (kind !== "meta") recordRefreshResult(kind,false);
        if (kind === "cases") showError(error instanceof Error ? error.message : "即時案件讀取失敗");
        if (kind === "health") {
          applySourceFreshness(null);
          byId("headerLastUpdated").textContent = byId("operationsLastUpdated").textContent = "同步時間未知";
          byId("systemState").textContent = "狀態無法取得";
          document.querySelector(".live-dot").classList.add("degraded");
        }
        if (kind === "nwt") showNwtResourceProblem();
      }
    }
    try {
      const tasks = [];
      enforceNwtResourceFreshness();
      if (requested.has("cases")) tasks.push(receive("cases",loadAllActiveCases(sourceId)));
      if (requested.has("stats")) {
        if (updateSummaryVisibility()) {
          const params = new URLSearchParams();
          if (sourceId) params.set("source_id",sourceId);
          const summaryUrl = "/api/v1/stats/summary" + (params.size ? "?" + params.toString() : "");
          tasks.push(receive("stats",getJson(summaryUrl,true)));
        } else state.refreshPlans.stats.dueAt = Date.now() + state.refreshPlans.stats.intervalMs;
      }
      if (requested.has("health")) tasks.push(receive("health",getHealth()));
      if (!state.sourceMeta) tasks.push(receive("meta",getJson("/api/v1/meta",true)));
      if (requested.has("nwt")) {
        if (shouldPollNwtResources(state.resourceLastAttemptAt)) {
          state.resourceLastAttemptAt = Date.now();
          tasks.push(receive("nwt",getNwtResources()));
        } else {
          state.refreshPlans.nwt.dueAt = Math.max(state.refreshPlans.nwt.dueAt,state.resourceLastAttemptAt + NWT_RESOURCE_POLL_INTERVAL_MS);
        }
      }
      const outcomes = await Promise.allSettled(tasks);
      if (outcomes.some((item) => item.status === "rejected")) throw new Error("畫面更新失敗，系統將在下一輪重試");
    } catch (error) {
      failed = true;
      requested.forEach((kind) => recordRefreshResult(kind,false));
      showError(error instanceof Error ? error.message : "畫面更新失敗，系統將在下一輪重試");
    } finally {
      try {
        if (manual) {
          const delay = Math.max(0,450 - (Date.now() - started));
          if (delay) await new Promise((resolve) => setTimeout(resolve,delay));
          setRefreshPresentation(false,scopeEpoch !== state.scopeEpoch ? "正在切換範圍" : failed ? "部分資料同步失敗" : "已同步最新案件");
        }
      } finally { state.refreshing = false; updateRefreshCountdown(); }
    }
  }
  function scheduleAutoRefresh() {
    if (state.autoRefreshTimer !== null) clearTimeout(state.autoRefreshTimer); state.autoRefreshTimer = null;
    state.nextRefreshAt = Math.min(...REFRESH_KINDS.map((kind) => state.refreshPlans[kind].dueAt)); updateRefreshCountdown();
    if (document.hidden) return;
    const delay = Math.max(0,state.nextRefreshAt - Date.now()); state.autoRefreshTimer = setTimeout(() => { state.autoRefreshTimer = null; state.nextRefreshAt = null; if (!document.hidden) refreshNow(false,false); },delay);
  }
  function refreshNow(manual,silent,requestedKinds) {
    if (state.autoRefreshTimer !== null) clearTimeout(state.autoRefreshTimer); state.autoRefreshTimer = null; state.nextRefreshAt = null; updateRefreshCountdown();
    const requested = requestedKinds ? requestedKinds.slice() : manual ? REFRESH_KINDS.slice() : dueRefreshKinds(); if (!requested.length) { scheduleAutoRefresh(); return; }
    if (state.refreshing) { requested.forEach((kind) => state.pendingRefreshKinds.add(kind)); state.pendingRefreshManual = state.pendingRefreshManual || manual; state.pendingRefreshSilent = state.pendingRefreshSilent || silent; return; }
    void refreshAll(manual,silent,requested).finally(() => {
      if (state.pendingRefreshKinds.size) { const pending = Array.from(state.pendingRefreshKinds); const pendingManual = state.pendingRefreshManual; const pendingSilent = state.pendingRefreshSilent; state.pendingRefreshKinds.clear(); state.pendingRefreshManual = false; state.pendingRefreshSilent = false; refreshNow(pendingManual,pendingSilent,pending); }
      else scheduleAutoRefresh();
    });
  }
  function refreshAfterRecovery(silent) {
    if (document.hidden) return; const now = Date.now(); if (Number.isFinite(state.lastRecoveryRefreshAt) && now - state.lastRecoveryRefreshAt < LIVE_RECOVERY_COOLDOWN_MS) { if (!state.refreshing) scheduleAutoRefresh(); return; } state.lastRecoveryRefreshAt = now;
    refreshNow(false,silent,Array.from(new Set(["cases","health",...dueRefreshKinds(now)])));
  }
  function closeFilters(returnFocus) { const details = byId("advancedFilters"); details.open = false; byId("filterBackdrop").hidden = true; if (returnFocus) details.querySelector("summary").focus(); }

  byId("filterForm").addEventListener("submit",(event) => event.preventDefault()); byId("keywordFilter").addEventListener("input",renderFilteredView);
  ["classFilter","districtFilter","typeFilter","unitFilter","statusFilter"].forEach((id) => byId(id).addEventListener("change",() => { if (id === "statusFilter" && byId(id).value) { state.quickStatus = ""; renderQuickFilters(); } renderFilteredView(); }));
  byId("resetButton").addEventListener("click",() => { byId("filterForm").reset(); state.quickStatus = ""; state.geographyFilter = null; byId("clearGeography").hidden = true; renderQuickFilters(); renderFilteredView(); }); byId("applyFilters").addEventListener("click",() => closeFilters(true)); byId("closeFilters").addEventListener("click",() => closeFilters(true)); byId("filterBackdrop").addEventListener("click",() => closeFilters(true));
  byId("advancedFilters").addEventListener("toggle",() => { byId("filterBackdrop").hidden = !byId("advancedFilters").open; if (byId("advancedFilters").open && window.matchMedia("(max-width:700px)").matches) setTimeout(() => byId("classFilter").focus(),0); });
  byId("clearGeography").addEventListener("click",() => { state.geographyFilter = null; byId("clearGeography").hidden = true; renderFilteredView(); }); byId("refreshButton").addEventListener("click",() => refreshNow(true,false));
  byId("mapLegendToggle").addEventListener("click",() => { const legend = byId("mapLegend"); const open = legend.classList.toggle("is-open"); byId("mapLegendToggle").setAttribute("aria-expanded",String(open)); });
  byId("feedViewButton")?.addEventListener("click",() => {
    setMobileView(false);
    if (state.selectedResourceTaskId) clearNwtResourceRoute();
    state.map?.closePopup();
  });
  byId("mapViewButton")?.addEventListener("click",() => setMobileView(true));
  document.querySelector(".skip-link")?.addEventListener("click",() => {
    feedReturnTarget = null; setMobileView(false); byId("caseFeed").tabIndex = -1;
  });
  narrowLayout.addEventListener("change",() => {
    setMobileView(false);
    requestAnimationFrame(() => state.map?.invalidateSize({animate:false}));
  });
  byId("scopeButton").addEventListener("click",() => byId("scopePopover").hidden ? openScopeMenu() : closeScopeMenu(true)); byId("scopeClose").addEventListener("click",() => closeScopeMenu(true)); byId("scopeBackdrop").addEventListener("click",() => closeScopeMenu(true)); byId("scopeSearch").addEventListener("input",() => renderScopeOptions(byId("scopeSearch").value));
  byId("scopePopover").addEventListener("keydown",(event) => {
    if (!["ArrowDown","ArrowUp","Home","End","Enter"].includes(event.key)) return;
    const options = Array.from(byId("scopeOptions").querySelectorAll(".scope-option")); if (!options.length) return;
    if (event.key === "Enter" && document.activeElement.classList.contains("scope-option")) { event.preventDefault(); document.activeElement.click(); return; }
    if (event.key === "Enter") {
      if (event.target === byId("scopeSearch") && options.length === 1) { event.preventDefault(); options[0].click(); }
      return;
    }
    if (event.target === byId("scopeSearch") && (event.key === "Home" || event.key === "End")) return;
    event.preventDefault(); const current = options.indexOf(document.activeElement); const next = event.key === "Home" ? 0 : event.key === "End" ? options.length - 1 : event.key === "ArrowDown" ? (current + 1) % options.length : (current < 0 ? options.length - 1 : (current - 1 + options.length) % options.length);
    options.forEach((option) => { option.tabIndex = -1; }); options[next].tabIndex = 0; options[next].focus();
  });
  document.addEventListener("pointerdown",(event) => { if (!byId("scopePopover").hidden && !byId("scopePopover").contains(event.target) && !byId("scopeButton").contains(event.target) && !byId("scopeBackdrop").contains(event.target)) closeScopeMenu(false); });
  byId("scopeSelector").addEventListener("change",() => chooseScope(byId("scopeSelector").value));
  byId("closeDialog").addEventListener("click",() => byId("caseDialog").close()); byId("caseDialog").addEventListener("click",(event) => { if (event.target === byId("caseDialog")) byId("caseDialog").close(); }); byId("caseDialog").addEventListener("close",() => { if (state.mapMotion) state.mapMotion.clearFocus(true); });
  function trapFocus(container,event) { const focusable = Array.from(container.querySelectorAll('button:not([disabled]),input:not([disabled]),select:not([disabled]),[tabindex]:not([tabindex="-1"])')).filter((node) => !node.hidden); if (!focusable.length) return; const first = focusable[0]; const last = focusable[focusable.length - 1]; if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); } else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); } }
  document.addEventListener("keydown",(event) => { if (event.key === "Tab") { if (!byId("scopePopover").hidden) trapFocus(byId("scopePopover"),event); else if (byId("advancedFilters").open && window.matchMedia("(max-width:700px)").matches) trapFocus(byId("advancedFilterPanel"),event); return; } if (event.key !== "Escape") return; if (!byId("scopePopover").hidden) { event.preventDefault(); closeScopeMenu(true); } else if (byId("advancedFilters").open) { event.preventDefault(); closeFilters(true); } else if (state.selectedResourceTaskId) { clearNwtResourceRoute(); returnAfterPopup(); } });
  document.addEventListener("visibilitychange",() => { if (document.hidden) { state.hiddenAt = Date.now(); if (state.autoRefreshTimer !== null) clearTimeout(state.autoRefreshTimer); state.autoRefreshTimer = null; return; } enforceNwtResourceFreshness(); const silent = state.hiddenAt !== null && Date.now() - state.hiddenAt >= LONG_RESUME_MS; state.hiddenAt = null; refreshAfterRecovery(silent); }); window.addEventListener("pageshow",() => { enforceNwtResourceFreshness(); }); window.addEventListener("online",() => refreshAfterRecovery(true)); window.addEventListener("resize",() => { if (state.map) state.map.invalidateSize(); });
  setInterval(updateRefreshCountdown,COUNTDOWN_TICK_MS); setInterval(() => { enforceNwtResourceFreshness(); document.querySelectorAll(".case-item").forEach((row) => { const item = state.cases.find((entry) => entry.id === row.dataset.caseId); if (item) row.querySelector(".case-time span").textContent = relativeTime(item.accepted_at); }); renderActivity(); },60000); refreshNow(false,false,REFRESH_KINDS);
})();`;
