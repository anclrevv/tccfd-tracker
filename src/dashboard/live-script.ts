export const LIVE_DASHBOARD_JS = `(() => {
  "use strict";
  const byId = (id) => document.getElementById(id);
  const POLL_INTERVAL_MS = 60000;
  const COUNTDOWN_TICK_MS = 1000;
  const LONG_RESUME_MS = 120000;
  const MAX_API_PAGES = 5;
  const MAX_MOTION_CHANGES = 6;
  const FALLBACK_MAP_CENTER = [23.75, 121.0];
  const NEW_CASE_FOCUS_ZOOM = 14;
  const NEW_CASE_FOCUS_HOLD_MS = 1800;
  const NEW_CASE_FOCUS_TTL_MS = 180000;
  const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
  const statusMeta = {
    DISPATCHED: ["已出動", "status-dispatched"], ARRIVED_SCENE: ["已到達", "status-arrived"],
    TRANSPORTING: ["送醫中", "status-transporting"], LEFT_HOSPITAL: ["已離院", "status-left"],
    RETURNING: ["返隊中", "status-returning"], RETURNED: ["已返隊", "status-returned"],
    UNKNOWN: ["未知狀態", "status-unknown"]
  };
  const eventLabels = {
    CASE_CREATED:"首次觀察到案件",STATUS_CHANGED:"狀態更新",UNITS_CHANGED:"派遣分隊更新",
    LOCATION_CHANGED:"地點更新",CASE_NOT_LISTED:"離開即時列表",CASE_REAPPEARED:"重新出現在即時列表"
  };
  const dateTimeFormatter = new Intl.DateTimeFormat("zh-TW", { timeZone:"Asia/Taipei",month:"2-digit",day:"2-digit",hour:"2-digit",minute:"2-digit",hourCycle:"h23" });
  const timeFormatter = new Intl.DateTimeFormat("zh-TW", { timeZone:"Asia/Taipei",hour:"2-digit",minute:"2-digit",second:"2-digit",hourCycle:"h23" });
  const state = {
    cases: [], initialized: false, removedIds: new Set(), changes: new Map(),
    selectedId: null, hoveredId: null, quickStatus: "", refreshing: false,
    hiddenAt: null, refreshFeedbackTimer: null, map: null, markerLayer: null,
    markers: new Map(), mapBaselineSet: false, metricInitialized: false,
    mapTourTimer: null, mapTourToken: 0, pendingNewCaseFocus: null,
    autoRefreshTimer: null, nextRefreshAt: null, refreshMessage: null,
    sourceMeta: null, scopeSourceId: ""
  };

  async function getJson(url) {
    const response = await fetch(url, { cache:"no-store", headers:{ Accept:"application/json" } });
    const body = await response.json();
    if (!response.ok) throw new Error(body && body.error ? body.error.message : "資料讀取失敗");
    return body;
  }
  async function getHealth() {
    const response = await fetch("/health",{ cache:"no-store",headers:{ Accept:"application/json" } });
    const body = await response.json();
    if (!body || typeof body.status !== "string") throw new Error("系統狀態讀取失敗");
    return body;
  }

  function sameUnits(left, right) {
    const a = left || []; const b = right || [];
    return a.length === b.length && a.every((value, index) => value === b[index]);
  }

  // This browser-safe detector mirrors src/dashboard/case-diff.ts and remains isolated from rendering.
  function detectCaseChanges(previous, current, removedIds, silent) {
    const before = new Map(previous.map((item) => [item.id, item]));
    const after = new Map(current.map((item) => [item.id, item]));
    const removed = new Set(removedIds); const changes = [];
    current.forEach((item) => {
      const old = before.get(item.id);
      if (!old) {
        if (!silent) changes.push({ caseId:item.id, type:removed.has(item.id) ? "CASE_REAPPEARED" : "CASE_CREATED" });
        removed.delete(item.id); return;
      }
      if (!silent && (old.normalized_status !== item.normalized_status || (old.raw_status || "") !== (item.raw_status || ""))) {
        changes.push({ caseId:item.id, type:"STATUS_CHANGED" });
      }
      if (!silent && !sameUnits(old.dispatch_units, item.dispatch_units)) changes.push({ caseId:item.id, type:"UNITS_CHANGED" });
    });
    previous.forEach((item) => {
      if (!after.has(item.id)) { removed.add(item.id); if (!silent) changes.push({ caseId:item.id, type:"CASE_NOT_LISTED" }); }
    });
    return { changes, removedIds:removed };
  }

  // Keep one meaningful new-case motion during a busy catch-up poll instead of
  // dropping every animation. This mirrors selectMotionChanges in case-diff.ts.
  function selectMotionChanges(changes, current) {
    if (changes.length <= MAX_MOTION_CHANGES) return changes;
    const createdIds = new Set(changes.filter((change) => change.type === "CASE_CREATED").map((change) => change.caseId));
    const newestCreated = current.find((item) => createdIds.has(item.id));
    return newestCreated ? [{ caseId:newestCreated.id, type:"CASE_CREATED" }] : [];
  }

  function changeMap(changes) {
    const mapped = new Map();
    changes.forEach((change) => {
      const list = mapped.get(change.caseId) || []; list.push(change.type); mapped.set(change.caseId, list);
    });
    return mapped;
  }

  function statusFor(item) { return statusMeta[item.normalized_status] || statusMeta.UNKNOWN; }
  function statusColorVariable(item) { return "var(--" + statusFor(item)[1] + ")"; }
  function acceptedTime(item) { return dateTimeFormatter.format(new Date(item.accepted_at)); }
  function relativeTime(value) {
    const seconds = Math.max(0, Math.floor((Date.now() - new Date(value).getTime()) / 1000));
    if (seconds < 60) return "剛剛";
    const minutes = Math.floor(seconds / 60); if (minutes < 60) return minutes + " 分鐘前";
    const hours = Math.floor(minutes / 60); if (hours < 24) return hours + " 小時前";
    return Math.floor(hours / 24) + " 天前";
  }
  function safeCoordinates(item) {
    const value = item.coordinates;
    return value && Number.isFinite(value.latitude) && Number.isFinite(value.longitude) ? value : null;
  }
  function sortedCases(cases) {
    return cases.slice().sort((a,b) => b.accepted_at.localeCompare(a.accepted_at) || b.id.localeCompare(a.id));
  }
  function activeMapCases() {
    return state.cases.filter((item) => item.listing_state === "ACTIVE" && item.normalized_status !== "RETURNED");
  }

  async function loadAllActiveCases() {
    const cases = []; let cursor = null;
    for (let page = 0; page < MAX_API_PAGES; page += 1) {
      const params = new URLSearchParams({ listing_state:"ACTIVE", limit:"100" });
      if (state.scopeSourceId) params.set("source_id",state.scopeSourceId);
      if (cursor) params.set("cursor", cursor);
      const result = await getJson("/api/v1/cases?" + params.toString());
      cases.push(...result.data); cursor = result.next_cursor;
      if (!cursor) return sortedCases(cases);
    }
    throw new Error("即時案件超過安全分頁上限，已停止不完整更新");
  }

  function matchesFilters(item) {
    const keyword = byId("keywordFilter").value.trim().toLocaleLowerCase("zh-TW");
    const caseClass = byId("classFilter").value; const district = byId("districtFilter").value; const type = byId("typeFilter").value;
    const unit = byId("unitFilter").value; const status = byId("statusFilter").value || state.quickStatus;
    if (status && item.normalized_status !== status) return false;
    if (caseClass && item.case_class !== caseClass) return false;
    if (district && item.district !== district) return false;
    if (type && item.case_type !== type) return false;
    if (unit && !(item.dispatch_units || []).includes(unit)) return false;
    if (!keyword) return true;
    return [item.case_class,item.case_type,item.district,item.location,item.raw_status].concat(item.dispatch_units || [])
      .filter(Boolean).join(" ").toLocaleLowerCase("zh-TW").includes(keyword);
  }
  function filteredCases() { return state.cases.filter(matchesFilters); }

  function populateSelect(id, placeholder, values) {
    const select = byId(id); const selected = select.value;
    const option = document.createElement("option"); option.value = ""; option.textContent = placeholder;
    const fragment = document.createDocumentFragment(); fragment.append(option);
    Array.from(new Set(values.filter(Boolean))).sort((a,b) => a.localeCompare(b,"zh-TW")).forEach((value) => {
      const item = document.createElement("option"); item.value = value; item.textContent = value; fragment.append(item);
    });
    select.replaceChildren(fragment); if (Array.from(select.options).some((item) => item.value === selected)) select.value = selected;
  }
  function updateFilterOptions() {
    populateSelect("classFilter","全部案類",state.cases.map((item) => item.case_class));
    populateSelect("districtFilter","全部行政區",state.cases.map((item) => item.district));
    populateSelect("typeFilter","全部案別",state.cases.map((item) => item.case_type));
    populateSelect("unitFilter","全部分隊",state.cases.flatMap((item) => item.dispatch_units || []));
  }
  function scopeSource() {
    const sources = state.sourceMeta && state.sourceMeta.registered_sources;
    return Array.isArray(sources) ? sources.find((source) => source.id === state.scopeSourceId) : null;
  }
  function mapConfigForScope() {
    const selected = scopeSource();
    if (selected) return selected.map;
    const enabled = state.sourceMeta && Array.isArray(state.sourceMeta.enabled_sources) ? state.sourceMeta.enabled_sources : [];
    const sources = state.sourceMeta && Array.isArray(state.sourceMeta.registered_sources) ? state.sourceMeta.registered_sources : [];
    // Stage A has one enabled jurisdiction. Keep the nationwide selector, but
    // avoid presenting a needlessly zoomed-out Taiwan map before Stage B.
    if (enabled.length === 1) {
      const onlySource = sources.find((source) => source.id === enabled[0]);
      if (onlySource && onlySource.map) return onlySource.map;
    }
    return state.sourceMeta && state.sourceMeta.map;
  }
  function populateScopeSelector() {
    const select = byId("scopeSelector"); const selected = state.scopeSourceId;
    const all = document.createElement("option"); all.value = ""; all.textContent = "全台公開來源";
    const fragment = document.createDocumentFragment(); fragment.append(all);
    const sources = state.sourceMeta && Array.isArray(state.sourceMeta.registered_sources) ? state.sourceMeta.registered_sources : [];
    sources.filter((source) => source.enabled).forEach((source) => {
      const option = document.createElement("option"); option.value = source.id; option.textContent = source.municipality; fragment.append(option);
    });
    select.replaceChildren(fragment);
    select.value = sources.some((source) => source.id === selected && source.enabled) ? selected : "";
  }
  function renderQuickFilters() {
    const target = byId("quickFilters"); const counts = new Map();
    state.cases.forEach((item) => counts.set(item.normalized_status,(counts.get(item.normalized_status) || 0) + 1));
    const entries = [["","全部",state.cases.length]].concat(Object.keys(statusMeta).filter((key) => counts.has(key)).map((key) => [key,statusMeta[key][0],counts.get(key)]));
    const fragment = document.createDocumentFragment();
    entries.forEach(([value,label,count]) => {
      const button = document.createElement("button"); button.type = "button"; button.className = "filter-chip";
      button.setAttribute("aria-pressed",String(state.quickStatus === value)); button.dataset.status = value;
      if (value) {
        const dot = document.createElement("span"); dot.className = "filter-status-dot " + statusMeta[value][1]; dot.setAttribute("aria-hidden","true"); button.append(dot);
      }
      const text = document.createElement("span"); text.textContent = label + " " + count; button.append(text);
      button.addEventListener("click",() => { state.quickStatus = value; byId("statusFilter").value = ""; renderQuickFilters(); renderFeed([]); });
      fragment.append(button);
    });
    target.replaceChildren(fragment);
  }

  function makeStatusBadge(item) {
    const meta = statusFor(item); const badge = document.createElement("span");
    badge.className = "status-badge " + meta[1];
    const dot = document.createElement("span"); dot.className = "status-dot"; dot.setAttribute("aria-hidden","true");
    badge.append(dot,document.createTextNode(item.raw_status || meta[0])); return badge;
  }
  function makeTag(text, className) { const tag = document.createElement("span"); tag.className = className; tag.textContent = text; return tag; }

  function createCaseItem(item) {
    const row = document.createElement("article"); row.className = "case-item"; row.dataset.caseId = item.id;
    row.setAttribute("role","listitem"); row.tabIndex = 0; row.setAttribute("aria-label",(item.district || "未提供行政區") + " " + (item.case_class || "未分類案類") + " " + (item.case_type || "未分類案別") + " " + (item.raw_status || statusFor(item)[0]));
    const time = document.createElement("div"); time.className = "case-time"; time.append(document.createElement("strong"),document.createElement("span"));
    const summary = document.createElement("div"); summary.className = "case-summary";
    const title = document.createElement("div"); title.className = "case-title"; title.append(document.createElement("strong"),document.createElement("span"));
    const location = document.createElement("div"); location.className = "case-location"; summary.append(title,location);
    const units = document.createElement("div"); units.className = "case-units";
    const status = document.createElement("div"); status.className = "case-status";
    const actions = document.createElement("div"); actions.className = "case-actions";
    const detail = document.createElement("button"); detail.type = "button"; detail.className = "detail-button"; detail.textContent = "詳情"; detail.setAttribute("aria-label","查看案件詳情");
    detail.addEventListener("click",(event) => { event.stopPropagation(); void openCaseDetails(item.id); }); actions.append(detail);
    row.append(time,summary,units,status,actions);
    row.addEventListener("mouseenter",() => setHovered(item.id)); row.addEventListener("mouseleave",() => setHovered(null));
    row.addEventListener("focus",() => setHovered(item.id)); row.addEventListener("blur",(event) => { if (!row.contains(event.relatedTarget)) setHovered(null); });
    row.addEventListener("click",() => selectCase(item.id,{ pan:true, scroll:false, popup:true }));
    row.addEventListener("keydown",(event) => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); selectCase(item.id,{ pan:true, scroll:false, popup:true }); } });
    return row;
  }

  function updateCaseItem(row, item, types) {
    row.setAttribute("aria-label",(item.district || "未提供行政區") + " " + (item.case_class || "未分類案類") + " " + (item.case_type || "未分類案別") + " " + (item.raw_status || statusFor(item)[0]));
    row.classList.toggle("is-selected",state.selectedId === item.id); row.classList.toggle("is-hovered",state.hoveredId === item.id);
    row.classList.remove("is-entering","is-reappeared","is-status-changed","is-units-changed","is-leaving");
    const time = row.querySelector(".case-time"); time.querySelector("strong").textContent = acceptedTime(item); time.querySelector("span").textContent = relativeTime(item.accepted_at);
    const title = row.querySelector(".case-title"); title.querySelector("strong").textContent = (item.district || "未提供") + " · " + (item.case_class || "未分類案類") + "／" + (item.case_type || "未分類案別");
    const tagSlot = title.querySelector("span"); tagSlot.replaceChildren();
    if (!state.scopeSourceId && item.municipality) tagSlot.append(makeTag(item.municipality,"municipality-badge"));
    if (types.includes("CASE_CREATED")) {
      const badge = makeTag("NEW","new-badge"); tagSlot.append(badge); setTimeout(() => badge.remove(),4500);
    }
    if (types.includes("CASE_REAPPEARED")) tagSlot.append(makeTag("↺ 重新出現","motion-label"));
    row.querySelector(".case-location").textContent = item.location || "未提供地點";
    row.querySelector(".case-units").textContent = (item.dispatch_units || []).join(" + ") || "未提供派遣分隊";
    const status = row.querySelector(".case-status"); status.replaceChildren(makeStatusBadge(item));
    if (types.includes("STATUS_CHANGED")) status.append(makeTag("✓ 已更新","motion-label"));
    if (types.includes("CASE_CREATED")) row.classList.add("is-entering");
    if (types.includes("CASE_REAPPEARED")) row.classList.add("is-reappeared");
    if (types.includes("STATUS_CHANGED")) row.classList.add("is-status-changed");
    if (types.includes("UNITS_CHANGED")) row.classList.add("is-units-changed");
    if (types.includes("STATUS_CHANGED")) setTimeout(() => row.classList.remove("is-status-changed"),1000);
    if (types.includes("UNITS_CHANGED")) setTimeout(() => row.classList.remove("is-units-changed"),1400);
    if (types.includes("CASE_CREATED") || types.includes("CASE_REAPPEARED")) setTimeout(() => row.classList.remove("is-entering","is-reappeared"),3000);
  }

  function renderFeed(changes) {
    const feed = byId("caseFeed"); feed.setAttribute("aria-busy","false");
    const positions = new Map(Array.from(feed.querySelectorAll(".case-item")).map((node) => [node.dataset.caseId,node.getBoundingClientRect()]));
    const changesById = changeMap(changes); state.changes = changesById;
    changes.filter((change) => change.type === "CASE_NOT_LISTED").forEach((change) => {
      const row = feed.querySelector('[data-case-id="' + CSS.escape(change.caseId) + '"]');
      if (!row) return; row.classList.add("is-leaving");
      const tagSlot = row.querySelector(".case-title span"); tagSlot.replaceChildren(makeTag("離開即時列表","motion-label"));
      setTimeout(() => row.remove(),reducedMotion.matches ? 80 : 700);
    });
    const visible = filteredCases(); const visibleIds = new Set(visible.map((item) => item.id));
    feed.querySelectorAll(".case-item:not(.is-leaving)").forEach((node) => { if (!visibleIds.has(node.dataset.caseId)) node.remove(); });
    const fragment = document.createDocumentFragment();
    visible.forEach((item) => {
      let row = feed.querySelector('[data-case-id="' + CSS.escape(item.id) + '"]');
      if (!row || row.classList.contains("is-leaving")) row = createCaseItem(item);
      updateCaseItem(row,item,changesById.get(item.id) || []); fragment.append(row);
    });
    feed.querySelectorAll(".case-skeleton,.feed-empty").forEach((node) => node.remove()); feed.append(fragment);
    if (!visible.length) { const empty = document.createElement("p"); empty.className = "empty-copy feed-empty"; empty.textContent = "沒有符合條件的即時案件"; feed.append(empty); }
    if (!reducedMotion.matches) {
      feed.querySelectorAll(".case-item").forEach((node) => { const old = positions.get(node.dataset.caseId); if (!old) return; const next = node.getBoundingClientRect(); const dx = old.left - next.left; const dy = old.top - next.top; if (dx || dy) node.animate([{ transform:"translate(" + dx + "px," + dy + "px)" },{ transform:"none" }],{ duration:300,easing:"cubic-bezier(.2,.8,.2,1)" }); });
    }
    byId("caseCount").textContent = visible.length === state.cases.length ? state.cases.length + " 筆" : visible.length + " / " + state.cases.length + " 筆";
    byId("feedMessage").textContent = "受理時間為官方資料；相對時間表示受理至今。";
  }

  function setMapMessage(title, detail) {
    const empty = byId("mapEmpty"); empty.querySelector("strong").textContent = title; empty.querySelector("p").textContent = detail; empty.hidden = false;
  }
  function initializeMap() {
    if (state.map) return true;
    if (!window.L) { setMapMessage("地圖元件無法載入","案件列表仍可正常使用，請稍後重新整理地圖。"); return false; }
    const mapConfig = mapConfigForScope(); const center = mapConfig && Array.isArray(mapConfig.center) ? mapConfig.center : FALLBACK_MAP_CENTER;
    const zoom = mapConfig && Number.isFinite(mapConfig.zoom) ? mapConfig.zoom : 7;
    state.map = window.L.map("caseMap",{ zoomControl:true,scrollWheelZoom:true }).setView(center,zoom);
    const tiles = window.L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png",{ maxZoom:19,attribution:"&copy; OpenStreetMap contributors" });
    let tileErrors = 0; tiles.on("tileerror",() => { tileErrors += 1; if (tileErrors >= 3) byId("mapWarning").hidden = false; });
    tiles.on("load",() => { tileErrors = 0; byId("mapWarning").hidden = true; }); tiles.addTo(state.map);
    state.markerLayer = window.L.layerGroup().addTo(state.map);
    const cancelTour = () => cancelMapTour(); const mapElement = byId("caseMap");
    mapElement.addEventListener("pointerdown",cancelTour,{ passive:true }); mapElement.addEventListener("wheel",cancelTour,{ passive:true });
    requestAnimationFrame(() => state.map.invalidateSize()); return true;
  }
  function includesKeyword(value, keywords) { return keywords.some((keyword) => value.includes(keyword)); }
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
    const svg = document.createElementNS("http://www.w3.org/2000/svg","svg"); svg.setAttribute("viewBox","0 0 24 24"); svg.setAttribute("width","17"); svg.setAttribute("height","17"); svg.setAttribute("fill","none"); svg.setAttribute("stroke","currentColor"); svg.setAttribute("stroke-width","2.2"); svg.setAttribute("stroke-linecap","round"); svg.setAttribute("stroke-linejoin","round"); svg.setAttribute("aria-hidden","true");
    const path = document.createElementNS("http://www.w3.org/2000/svg","path"); const kind = caseIconKind(item);
    const paths = {
      medical:"M12 5v14M5 12h14",
      vehicle:"M5 16h14l-1.5-6H6.5L5 16Zm2 0a1.5 1.5 0 1 0 0 3 1.5 1.5 0 0 0 0-3Zm10 0a1.5 1.5 0 1 0 0 3 1.5 1.5 0 0 0 0-3ZM8 10l1.5-3h5L16 10",
      fire:"M12 21c3.1 0 5-2.1 5-5.1 0-2.7-1.7-4.3-3.5-6.6.1 1.9-1 3-2.2 3.9.1-2.4-1.2-4.6-3.1-6.2.2 3-2.2 4.8-2.2 8.3C6 18.6 8.2 21 12 21Z",
      rescue:"M12 3 5 6v5c0 4.5 2.8 7.8 7 10 4.2-2.2 7-5.5 7-10V6l-7-3Zm0 5v7m-3.5-3.5h7",
      animal:"M12 4 21 20H3L12 4Zm0 6v4m0 3h.01",
      generic:"M12 4a8 8 0 1 0 0 16 8 8 0 0 0 0-16Zm0 5v4m0 3h.01"
    };
    path.setAttribute("d",paths[kind]); svg.append(path); return svg;
  }
  function markerIcon(item, types) {
    const shell = document.createElement("div"); shell.className = "case-marker-shell"; shell.style.setProperty("--status-color",statusColorVariable(item));
    if (item.coordinate_precision === "DISTRICT") shell.classList.add("is-approximate");
    if (state.selectedId === item.id) shell.classList.add("is-selected"); if (state.hoveredId === item.id) shell.classList.add("is-hovered");
    if (types.includes("CASE_CREATED")) shell.classList.add("is-new");
    const marker = document.createElement("div"); marker.className = "case-marker"; marker.append(caseIcon(item)); shell.append(marker);
    return window.L.divIcon({ className:"",html:shell,iconSize:[34,40],iconAnchor:[17,38],popupAnchor:[0,-36] });
  }
  function popupDetail(label, value) {
    if (!value) return null;
    const row = document.createElement("div"); row.className = "case-popup-detail";
    const name = document.createElement("span"); name.textContent = label;
    const content = document.createElement("strong"); content.textContent = value; row.append(name,content); return row;
  }
  function popupContent(item) {
    const popup = document.createElement("div"); popup.className = "case-popup";
    const heading = document.createElement("div"); heading.className = "case-popup-heading";
    const icon = document.createElement("span"); icon.className = "case-popup-icon"; icon.style.setProperty("--status-color",statusColorVariable(item)); icon.append(caseIcon(item));
    const summary = document.createElement("div"); const type = document.createElement("strong"); type.textContent = (item.case_class || "未分類案類") + " · " + (item.case_type || "未分類案別");
    summary.append(type,makeStatusBadge(item)); heading.append(icon,summary);
    const location = document.createElement("p"); location.className = "case-popup-location"; location.textContent = item.location || "未提供地點"; popup.append(heading,location);
    const area = [item.municipality,item.district].filter(Boolean).join(" · "); if (area) { const district = document.createElement("p"); district.className = "case-popup-area"; district.textContent = area; popup.append(district); }
    const details = document.createElement("div"); details.className = "case-popup-details";
    const unit = popupDetail("派遣",(item.dispatch_units || []).join("、")); const accepted = popupDetail("受理",acceptedTime(item)); const precision = popupDetail("定位",item.coordinate_precision === "DISTRICT" ? "行政區約略位置" : (item.location_precision === "ROAD" ? "道路級定位" : "較精確定位"));
    [unit,accepted,precision].filter(Boolean).forEach((row) => details.append(row)); if (details.childElementCount) popup.append(details);
    return popup;
  }
  function applyMarkerEmphasis() {
    state.markers.forEach((record,id) => {
      const shell = record.marker.getElement() && record.marker.getElement().querySelector(".case-marker-shell");
      if (!shell) return; shell.classList.toggle("is-selected",state.selectedId === id); shell.classList.toggle("is-hovered",state.hoveredId === id);
      record.marker.setZIndexOffset(state.selectedId === id ? 1000 : state.hoveredId === id ? 500 : 0);
    });
  }
  function cancelMapTour() {
    state.mapTourToken += 1;
    if (state.mapTourTimer !== null) clearTimeout(state.mapTourTimer);
    state.mapTourTimer = null; state.pendingNewCaseFocus = null;
    if (state.map) state.map.stop();
  }
  function fitDefaultMapView(bounds, animate) {
    if (!state.map || !bounds.length) return;
    state.map.fitBounds(bounds,{ padding:[30,30],maxZoom:14,animate,duration:animate ? .65 : undefined,easeLinearity:.25 });
  }
  function rememberNewCaseFocus(changes) {
    if (reducedMotion.matches || document.hidden) { state.pendingNewCaseFocus = null; return; }
    const createdIds = new Set(changes.filter((change) => change.type === "CASE_CREATED").map((change) => change.caseId));
    const item = state.cases.find((entry) => createdIds.has(entry.id));
    if (!item || item.listing_state !== "ACTIVE" || item.normalized_status === "RETURNED") return;
    state.pendingNewCaseFocus = { caseId:item.id, expiresAt:Date.now() + NEW_CASE_FOCUS_TTL_MS };
  }
  function pendingFocusCaseId() {
    const pending = state.pendingNewCaseFocus;
    if (!pending) return null;
    if (pending.expiresAt <= Date.now()) { state.pendingNewCaseFocus = null; return null; }
    const item = state.cases.find((entry) => entry.id === pending.caseId);
    if (!item || item.listing_state !== "ACTIVE" || item.normalized_status === "RETURNED") { state.pendingNewCaseFocus = null; return null; }
    return item.id;
  }
  function focusNewCaseAndRestore(bounds) {
    if (!state.map || !state.mapBaselineSet || reducedMotion.matches || document.hidden) return;
    const caseId = pendingFocusCaseId(); if (!caseId) return;
    const item = state.cases.find((entry) => entry.id === caseId); if (!item) return;
    const record = state.markers.get(item.id); if (!record) return;
    state.pendingNewCaseFocus = null;
    if (state.mapTourTimer !== null) clearTimeout(state.mapTourTimer);
    state.map.stop(); const token = state.mapTourToken + 1; state.mapTourToken = token;
    const currentZoom = state.map.getZoom(); const focusZoom = Math.max(currentZoom,Math.min(16,currentZoom + 2),NEW_CASE_FOCUS_ZOOM);
    state.map.flyTo(record.marker.getLatLng(),focusZoom,{ animate:true,duration:.8,easeLinearity:.25 });
    state.mapTourTimer = setTimeout(() => {
      if (token !== state.mapTourToken) return;
      fitDefaultMapView(bounds,true);
      state.mapTourTimer = setTimeout(() => {
        if (token === state.mapTourToken) state.mapTourTimer = null;
      },750);
    },NEW_CASE_FOCUS_HOLD_MS);
  }
  function syncMarkers(changes) {
    if (!initializeMap()) return;
    const changesById = changeMap(changes); const mappable = activeMapCases(); const wanted = new Set(); const bounds = [];
    const pendingCaseId = pendingFocusCaseId(); let approximateCount = 0;
    mappable.forEach((item) => {
      const coordinates = safeCoordinates(item); if (!coordinates) return; wanted.add(item.id); bounds.push([coordinates.latitude,coordinates.longitude]);
      if (item.coordinate_precision === "DISTRICT") approximateCount += 1;
      const types = (changesById.get(item.id) || []).slice(); const existing = state.markers.get(item.id);
      const accessibleLabel = (item.district || "未提供行政區") + " " + (item.case_class || "未分類案類") + " " + (item.case_type || "未分類案別") + " " + (item.raw_status || statusFor(item)[0]);
      if (existing) {
        const positionChanged = existing.latitude !== coordinates.latitude || existing.longitude !== coordinates.longitude || existing.coordinatePrecision !== item.coordinate_precision;
        if (positionChanged && state.initialized) types.push("MAP_POSITION_UPDATED");
        existing.item = item; existing.latitude = coordinates.latitude; existing.longitude = coordinates.longitude; existing.coordinatePrecision = item.coordinate_precision;
        existing.marker.setLatLng([coordinates.latitude,coordinates.longitude]);
        existing.marker.options.title = accessibleLabel; existing.marker.options.alt = accessibleLabel;
        existing.marker.setIcon(markerIcon(item,types));
        existing.marker.setPopupContent(popupContent(item));
        const element = existing.marker.getElement(); if (element) element.setAttribute("aria-label",accessibleLabel);
      } else {
        if (state.initialized && !types.includes("CASE_CREATED")) types.push("MAP_POSITION_AVAILABLE");
        if (pendingCaseId === item.id && !types.includes("CASE_CREATED")) types.push("CASE_CREATED");
        const marker = window.L.marker([coordinates.latitude,coordinates.longitude],{ icon:markerIcon(item,types),keyboard:true,title:accessibleLabel,alt:accessibleLabel });
        const record = { marker,item,latitude:coordinates.latitude,longitude:coordinates.longitude,coordinatePrecision:item.coordinate_precision }; marker.bindPopup(popupContent(item));
        marker.on("mouseover",() => setHovered(item.id)); marker.on("mouseout",() => setHovered(null));
        marker.on("click",() => selectCase(item.id,{ pan:false,scroll:true,popup:true })); marker.addTo(state.markerLayer); state.markers.set(item.id,record);
      }
    });
    state.markers.forEach((record,id) => { if (!wanted.has(id)) { state.markerLayer.removeLayer(record.marker); state.markers.delete(id); } });
    const waitingCount = Math.max(0,mappable.length - state.markers.size);
    byId("mapCount").textContent = state.markers.size + " / " + mappable.length + " 標記" + (approximateCount ? " · " + approximateCount + " 約略" : "") + (waitingCount ? " · " + waitingCount + " 定位中" : "");
    byId("precisionBadge").textContent = approximateCount ? "道路＋行政區" : (state.cases.find((item) => item.location_precision)?.location_precision || "ROAD");
    if (!bounds.length) { setMapMessage(mappable.length ? "等待背景定位" : "目前沒有進行中案件",mappable.length ? "背景排程會持續處理地址；案件資料仍可在列表查看。" : "地圖會在下一次資料更新後自動整理。"); return; }
    byId("mapEmpty").hidden = true; state.map.invalidateSize();
    if (!state.mapBaselineSet) { fitDefaultMapView(bounds,false); state.mapBaselineSet = true; }
    applyMarkerEmphasis(); focusNewCaseAndRestore(bounds);
  }

  function setHovered(id) {
    state.hoveredId = id; document.querySelectorAll(".case-item").forEach((row) => row.classList.toggle("is-hovered",row.dataset.caseId === id)); applyMarkerEmphasis();
  }
  function selectCase(id, options) {
    const item = state.cases.find((entry) => entry.id === id); if (!item) return;
    state.selectedId = id; document.querySelectorAll(".case-item").forEach((row) => row.classList.toggle("is-selected",row.dataset.caseId === id)); applyMarkerEmphasis();
    const record = state.markers.get(id); if (record && state.map) {
      if (options.pan) state.map.panTo(record.marker.getLatLng(),{ animate:!reducedMotion.matches,duration:.35 });
      if (options.popup) record.marker.openPopup();
    }
    if (options.scroll) {
      let row = document.querySelector('[data-case-id="' + CSS.escape(id) + '"]');
      if (!row) { state.quickStatus = ""; byId("statusFilter").value = ""; byId("keywordFilter").value = ""; renderQuickFilters(); renderFeed([]); row = document.querySelector('[data-case-id="' + CSS.escape(id) + '"]'); }
      if (row) row.scrollIntoView({ behavior:reducedMotion.matches ? "auto" : "smooth",block:"nearest" });
    }
  }

  function addDetailField(parent, label, value) {
    const row = document.createElement("div"); const name = document.createElement("span"); const content = document.createElement("strong"); name.textContent = label; content.textContent = value || "—"; row.append(name,content); parent.append(row);
  }
  async function openCaseDetails(id) {
    const dialog = byId("caseDialog"); const content = byId("detailContent"); content.replaceChildren(makeTag("正在讀取案件詳情…","empty-copy"));
    if (typeof dialog.showModal === "function" && !dialog.open) dialog.showModal(); else dialog.setAttribute("open","");
    try {
      const [caseResult,eventResult] = await Promise.all([getJson("/api/v1/cases/" + encodeURIComponent(id)),getJson("/api/v1/cases/" + encodeURIComponent(id) + "/events")]);
      const item = caseResult.data; byId("detailTitle").textContent = (item.case_class || "未分類案類") + "／" + (item.case_type || "未分類案別") + " · " + (item.district || "未提供");
      const summary = document.createElement("section"); summary.className = "detail-summary";
      addDetailField(summary,"受理時間",acceptedTime(item) + "（" + relativeTime(item.accepted_at) + "）"); addDetailField(summary,"案類",item.case_class || "未分類"); addDetailField(summary,"案別",item.case_type || "未分類"); addDetailField(summary,"地點",item.location || "未提供");
      addDetailField(summary,"派遣分隊",(item.dispatch_units || []).join("、") || "未提供"); addDetailField(summary,"目前觀察狀態",item.raw_status || statusFor(item)[0]);
      const note = document.createElement("p"); note.className = "timeline-note"; note.textContent = "以下時間是系統第一次觀察到變化的時間，不是消防局內部精確事件發生時間。";
      const timeline = document.createElement("ol"); timeline.className = "timeline";
      eventResult.data.forEach((event) => { const row = document.createElement("li"); const time = document.createElement("time"); const label = document.createElement("strong"); time.dateTime = event.observed_at; time.textContent = dateTimeFormatter.format(new Date(event.observed_at)); label.textContent = eventLabels[event.event_type] || "案件資料更新"; row.append(time,label); timeline.append(row); });
      content.replaceChildren(summary,note,timeline);
    } catch (error) { content.replaceChildren(makeTag(error instanceof Error ? error.message : "案件詳情讀取失敗","empty-copy")); }
  }

  function renderBars(targetId, values) {
    const target = byId(targetId); const signature = JSON.stringify(values || {}); if (target.dataset.signature === signature) return; target.dataset.signature = signature; target.replaceChildren();
    const entries = Object.entries(values || {}).sort((a,b) => b[1] - a[1]).slice(0,8); const max = entries.reduce((value,entry) => Math.max(value,Number(entry[1])),0);
    if (!entries.length) { const empty = document.createElement("p"); empty.className = "empty-copy"; empty.textContent = "今日尚無可統計資料"; target.append(empty); return; }
    entries.forEach(([label,count]) => { const row = document.createElement("div"); row.className = "bar-row"; const name = document.createElement("span"); name.textContent = label; const bar = document.createElement("progress"); bar.max = max || 1; bar.value = Number(count); bar.setAttribute("aria-label",label + " " + count + " 件"); const value = document.createElement("span"); value.className = "bar-value"; value.textContent = count + " 件"; row.append(name,bar,value); target.append(row); });
  }
  function updateMetric(id, value) {
    const target = byId(id); const next = String(value); if (target.textContent === next) return; const animate = state.metricInitialized && !reducedMotion.matches; target.textContent = next;
    if (animate) { target.classList.remove("metric-updated"); requestAnimationFrame(() => target.classList.add("metric-updated")); setTimeout(() => target.classList.remove("metric-updated"),300); }
  }
  function applySummary(data) {
    updateMetric("todayTotal",data.today_total); updateMetric("currentDispatch",data.current_dispatch);
    const nationwide = !state.scopeSourceId;
    byId("todayLabel").textContent = nationwide ? "今日公開案件" : "今日案件";
    byId("topUnitLabel").textContent = nationwide ? "目前有資料縣市" : "出勤最多分隊";
    byId("topDistrictLabel").textContent = nationwide ? "案件最多縣市" : "案件最多行政區";
    if (nationwide) {
      const jurisdictions = Object.entries(data.by_jurisdiction || {}).sort((a,b) => Number(b[1]) - Number(a[1]));
      updateMetric("topUnit",jurisdictions.length); byId("topUnitCount").textContent = "今日有公開案件";
      updateMetric("topDistrict",jurisdictions.length ? jurisdictions[0][0] : "—"); byId("topDistrictCount").textContent = jurisdictions.length ? jurisdictions[0][1] + " 件" : "今日尚無資料";
    } else {
      updateMetric("topUnit",data.top_dispatch_unit ? data.top_dispatch_unit.name : "—"); byId("topUnitCount").textContent = data.top_dispatch_unit ? data.top_dispatch_unit.count + " 次派遣" : "今日尚無資料";
      updateMetric("topDistrict",data.top_district ? data.top_district.name : "—"); byId("topDistrictCount").textContent = data.top_district ? data.top_district.count + " 件" : "今日尚無資料";
    }
    renderBars("districtChart",data.by_district); renderBars("classChart",data.by_class); state.metricInitialized = true;
  }
  function applyHealth(data) {
    const copy = { no_recent_successful_crawl:"資料逾時",latest_crawl_failed:"最新資料抓取失敗",crawler_run_stalled:"後台同步中斷",crawl_in_progress:"資料更新中",telegram_failed_outbox:"通知傳送失敗",telegram_pending_backlog:"通知佇列壅塞" };
    const priority = ["latest_crawl_failed","crawler_run_stalled","telegram_failed_outbox","telegram_pending_backlog","no_recent_successful_crawl","crawl_in_progress"];
    const reasons = Array.isArray(data.reasons) ? data.reasons : []; const reason = priority.find((item) => reasons.includes(item)) || reasons[0];
    byId("systemState").textContent = data.status === "healthy" ? "系統正常" : (copy[reason] || "系統狀態需注意"); byId("systemState").title = reasons.map((item) => copy[item] || item).join("、");
    const scopedHealth = state.scopeSourceId && data.sources ? data.sources[state.scopeSourceId] : null;
    const healthSources = data.sources ? Object.values(data.sources) : [];
    const lastSuccessfulFetch = (scopedHealth && scopedHealth.lastSuccessfulFetch) || (data.source && data.source.lastSuccessfulFetch) || healthSources.map((source) => source.lastSuccessfulFetch).filter(Boolean).sort().at(-1);
    byId("headerLastUpdated").textContent = lastSuccessfulFetch ? "資料同步 " + timeFormatter.format(new Date(lastSuccessfulFetch)) : "尚無成功同步";
    document.querySelector(".live-dot").classList.toggle("degraded",data.status !== "healthy");
  }
  function applyCases(next, silent) {
    const baselineOnly = !state.initialized || silent;
    const diff = detectCaseChanges(state.cases,next,state.removedIds,baselineOnly);
    const motionChanges = baselineOnly ? [] : selectMotionChanges(diff.changes,next);
    const boundedMotion = motionChanges.length !== diff.changes.length;
    state.removedIds = diff.removedIds; state.cases = next;
    rememberNewCaseFocus(motionChanges);
    updateFilterOptions(); renderQuickFilters(); renderFeed(motionChanges); syncMarkers(motionChanges); state.initialized = true;
    if (boundedMotion) {
      byId("feedMessage").textContent = motionChanges.length
        ? "資料變化較多，已聚焦最新觀察到的新案件"
        : "資料變化較多，已直接同步最新案件";
    }
  }
  function showError(message) { const banner = byId("errorBanner"); banner.textContent = message; banner.hidden = false; }
  function pulseLiveIndicator() { const target = byId("liveIndicator"); target.classList.remove("sync-ok"); requestAnimationFrame(() => target.classList.add("sync-ok")); setTimeout(() => target.classList.remove("sync-ok"),400); }
  function updateRefreshCountdown() {
    const target = byId("lastUpdated");
    if (state.refreshing) { target.textContent = state.refreshMessage || "同步中…"; return; }
    if (state.refreshMessage) { target.textContent = state.refreshMessage; return; }
    if (!Number.isFinite(state.nextRefreshAt)) { target.textContent = "準備自動同步"; return; }
    const seconds = Math.max(0,Math.ceil((state.nextRefreshAt - Date.now()) / 1000));
    const minutesText = String(Math.floor(seconds / 60)).padStart(2,"0");
    const secondsText = String(seconds % 60).padStart(2,"0");
    target.textContent = "下次同步 " + minutesText + ":" + secondsText;
  }
  function setRefreshPresentation(active, message) {
    const button = byId("refreshButton"); button.disabled = active; button.classList.toggle("is-refreshing",active); button.setAttribute("aria-busy",String(active)); byId("refreshButtonLabel").textContent = active ? "同步中…" : "立即同步";
    clearTimeout(state.refreshFeedbackTimer); state.refreshFeedbackTimer = null; state.refreshMessage = message || null;
    if (message) { const target = byId("lastUpdated"); const feedback = byId("refreshFeedback"); feedback.textContent = message; target.classList.remove("updated"); if (!active) requestAnimationFrame(() => target.classList.add("updated")); }
    updateRefreshCountdown();
    if (!active && message) {
      state.refreshFeedbackTimer = setTimeout(() => { state.refreshMessage = null; byId("lastUpdated").classList.remove("updated"); updateRefreshCountdown(); },2200);
    }
  }
  async function refreshAll(manual, silent) {
    if (state.refreshing) return;
    state.refreshing = true;
    const started = Date.now(); let failed = false; let casesUpdated = false;
    if (manual) { clearTimeout(state.refreshFeedbackTimer); setRefreshPresentation(true,"正在讀取最新資料…"); }
    else updateRefreshCountdown();
    try {
      const metadata = state.sourceMeta ? Promise.resolve({ data:state.sourceMeta }) : getJson("/api/v1/meta");
      const summaryParams = new URLSearchParams(); if (state.scopeSourceId) summaryParams.set("source_id",state.scopeSourceId);
      const summaryUrl = "/api/v1/stats/summary" + (summaryParams.size ? "?" + summaryParams.toString() : "");
      const results = await Promise.allSettled([loadAllActiveCases(),getJson(summaryUrl),getHealth(),metadata]);
      if (results[3].status === "fulfilled") { state.sourceMeta = results[3].value.data; populateScopeSelector(); }
      if (results[0].status === "fulfilled") {
        applyCases(results[0].value,silent); casesUpdated = true;
        byId("errorBanner").hidden = true; pulseLiveIndicator();
      } else { failed = true; showError(results[0].reason instanceof Error ? results[0].reason.message : "即時案件讀取失敗"); }
      if (results[1].status === "fulfilled") applySummary(results[1].value.data); else failed = true;
      if (results[2].status === "fulfilled") applyHealth(results[2].value); else { byId("systemState").textContent = "狀態無法取得"; document.querySelector(".live-dot").classList.add("degraded"); }
      if (silent && casesUpdated) byId("feedMessage").textContent = "已同步最新案件";
    } catch (error) {
      failed = true;
      showError(error instanceof Error ? error.message : "畫面更新失敗，系統將在下一輪重試");
    } finally {
      try {
        if (manual) {
          const delay = Math.max(0,450 - (Date.now() - started)); if (delay) await new Promise((resolve) => setTimeout(resolve,delay));
          setRefreshPresentation(false,failed ? "部分資料同步失敗" : "已同步最新案件");
        }
      } finally {
        state.refreshing = false; updateRefreshCountdown();
      }
    }
  }

  function scheduleAutoRefresh() {
    if (state.autoRefreshTimer !== null) clearTimeout(state.autoRefreshTimer);
    state.nextRefreshAt = Date.now() + POLL_INTERVAL_MS; updateRefreshCountdown();
    state.autoRefreshTimer = setTimeout(() => {
      state.autoRefreshTimer = null; state.nextRefreshAt = null;
      if (document.hidden) { scheduleAutoRefresh(); return; }
      void refreshAll(false,false).finally(() => scheduleAutoRefresh());
    },POLL_INTERVAL_MS);
  }
  function refreshNow(manual, silent) {
    if (state.autoRefreshTimer !== null) clearTimeout(state.autoRefreshTimer);
    state.autoRefreshTimer = null; state.nextRefreshAt = null; updateRefreshCountdown();
    void refreshAll(manual,silent).finally(() => scheduleAutoRefresh());
  }

  byId("filterForm").addEventListener("submit",(event) => event.preventDefault());
  byId("keywordFilter").addEventListener("input",() => renderFeed([]));
  ["classFilter","districtFilter","typeFilter","unitFilter","statusFilter"].forEach((id) => byId(id).addEventListener("change",() => { if (id === "statusFilter" && byId(id).value) { state.quickStatus = ""; renderQuickFilters(); } renderFeed([]); }));
  byId("resetButton").addEventListener("click",() => { byId("filterForm").reset(); state.quickStatus = ""; renderQuickFilters(); renderFeed([]); byId("advancedFilters").open = false; });
  byId("refreshButton").addEventListener("click",() => refreshNow(true,false));
  byId("mapLegendToggle").addEventListener("click",() => {
    const legend = byId("mapLegend"); const open = legend.classList.toggle("is-open");
    byId("mapLegendToggle").setAttribute("aria-expanded",String(open));
  });
  byId("scopeSelector").addEventListener("change",() => {
    state.scopeSourceId = byId("scopeSelector").value; state.cases = []; state.removedIds = new Set(); state.initialized = false;
    state.selectedId = null; state.hoveredId = null; state.mapBaselineSet = false; cancelMapTour();
    if (state.markerLayer) state.markerLayer.clearLayers(); state.markers.clear();
    const mapConfig = mapConfigForScope();
    if (state.map && mapConfig) state.map.setView(mapConfig.center,mapConfig.zoom,{ animate:!reducedMotion.matches });
    refreshNow(false,true);
  });
  byId("closeDialog").addEventListener("click",() => byId("caseDialog").close());
  byId("caseDialog").addEventListener("click",(event) => { if (event.target === byId("caseDialog")) byId("caseDialog").close(); });
  document.addEventListener("visibilitychange",() => {
    if (document.hidden) { state.hiddenAt = Date.now(); return; }
    const silent = state.hiddenAt !== null && Date.now() - state.hiddenAt >= LONG_RESUME_MS; state.hiddenAt = null; refreshNow(false,silent);
  });
  window.addEventListener("online",() => refreshNow(false,true));
  window.addEventListener("resize",() => { if (state.map) state.map.invalidateSize(); });
  setInterval(updateRefreshCountdown,COUNTDOWN_TICK_MS);
  setInterval(() => { document.querySelectorAll(".case-item").forEach((row) => { const item = state.cases.find((entry) => entry.id === row.dataset.caseId); if (item) row.querySelector(".case-time span").textContent = relativeTime(item.accepted_at); }); },60000);
  refreshNow(false,false);
})();`;
