const DASHBOARD_ASSET_VERSION = "52";
const HISTORY_ASSET_VERSION = "12";
const ANALYTICS_ASSET_VERSION = "6";
const SYSTEM_HEALTH_ASSET_VERSION = "4";

export const BRAND_SHORT = "TWFET";
export const BRAND_NAME = "Taiwan Fire &amp; EMS Tracker";
export const BRAND_ZH = "全台消防救護即時資訊觀測站";
const BRAND_PLAIN = "Taiwan Fire & EMS Tracker";
const BRAND_META = `${BRAND_SHORT}｜${BRAND_PLAIN}｜${BRAND_ZH}`;

const HEAD = `<meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="color-scheme" content="light">
  <meta name="theme-color" content="#0b3b46">
  <meta name="description" content="${BRAND_META}：彙整各縣市目前公開可取得的消防與救護即時案件資訊">
  <link rel="stylesheet" href="/dashboard.css?v=${DASHBOARD_ASSET_VERSION}">`;

function header(currentPath: string): string {
  const showLiveStatus = currentPath === "/";
  const links = [["/", "即時總覽"], ["/analytics", "進階分析"], ["/history", "歷史統計"], ["/system-health", "系統狀態"]];
  return `<header class="site-header">
    <a class="brand-wrap" href="/" aria-label="${BRAND_META} 首頁">
      <span class="brand-mark" aria-hidden="true">十</span>
      <span><span class="eyebrow">${BRAND_SHORT}</span><strong>${BRAND_NAME}</strong><small class="brand-subtitle">${BRAND_ZH}</small></span>
    </a>
    <nav class="site-nav" aria-label="主要導覽">
      ${links.map(([path, label]) => `<a href="${path}"${path === currentPath ? ' aria-current="page"' : ""}>${label}</a>`).join("")}
    </nav>
    <div class="header-status">
      ${showLiveStatus ? `<span id="liveIndicator" class="live-indicator"><span class="live-dot" aria-hidden="true"></span><strong>LIVE</strong></span>` : `<span class="live-dot" aria-hidden="true"></span>`}
      <span class="header-sync"><a id="systemState" href="/system-health" title="查看完整系統狀態">讀取系統狀態…</a>${showLiveStatus ? `<span aria-hidden="true">·</span><span id="headerLastUpdated">尚未同步</span>` : ""}</span>
    </div>
  </header>`;
}

const FOOTER = `<footer>
    <p>資料來源：各縣市消防局／政府公開即時資訊 · <a href="/api/v1/sources">資料來源與涵蓋狀態</a></p>
    <p>本系統非各縣市消防局官方服務；僅彙整目前公開可取得的資料，不代表完整涵蓋全台所有 119 案件。</p>
  </footer>`;

export const DASHBOARD_HTML = `<!doctype html>
<html lang="zh-Hant-TW">
<head>
  ${HEAD}
  <title>${BRAND_SHORT}｜${BRAND_NAME}｜${BRAND_ZH}</title>
  <link rel="stylesheet" href="https://unpkg.com/leaflet@1.9.4/dist/leaflet.css" integrity="sha256-p4NxAoJBhIIN+hmNHrzRCf9tD/miZyoHS5obTRR9BMY=" crossorigin="anonymous">
  <script src="https://unpkg.com/leaflet@1.9.4/dist/leaflet.js" integrity="sha256-20nQCchB9co0qIjJZRGuk2/Z9VM+kNiyxNV1lvTlZBo=" crossorigin="anonymous" defer></script>
  <script src="/dashboard.js?v=${DASHBOARD_ASSET_VERSION}" defer></script>
</head>
<body class="live-dashboard">
  <a class="skip-link" href="#caseFeed">跳到即時案件</a>
  ${header("/")}
  <main>
    <section class="live-intro operations-header" aria-labelledby="heroTitle">
      <div class="operations-title sr-only"><p class="section-kicker">${BRAND_SHORT} · TAIWAN FIRE &amp; EMS OPERATIONS</p><h1 id="heroTitle">${BRAND_ZH}</h1>
        <p class="hero-copy">彙整各縣市目前公開可取得的消防／救護即時案件，持續呈現位置與來源列表變化。</p></div>
      <div class="operations-controls">
        <div class="scope-navigation">
          <select id="scopeSelector" class="sr-only" tabindex="-1" aria-hidden="true"><option value="">全台公開來源</option></select>
          <button id="scopeButton" class="scope-button" type="button" aria-haspopup="dialog" aria-expanded="false" aria-controls="scopePopover"><span class="scope-button-icon" aria-hidden="true">◎</span><span><strong id="scopeButtonLabel">全台公開來源</strong><small id="scopeButtonCount">讀取即時案件…</small></span><span class="scope-button-chevron" aria-hidden="true">⌄</span></button>
          <div id="scopeBackdrop" class="sheet-backdrop" hidden></div>
          <section id="scopePopover" class="scope-popover" role="dialog" aria-modal="false" aria-labelledby="scopeMenuTitle" hidden>
            <div class="scope-popover-header"><div><p class="section-kicker">DATA SCOPE</p><h2 id="scopeMenuTitle">選擇資料範圍</h2></div><button id="scopeClose" class="dialog-close" type="button" aria-label="關閉資料範圍選單">×</button></div>
            <label class="scope-search"><span class="sr-only">搜尋縣市</span><input id="scopeSearch" type="search" placeholder="搜尋縣市"></label>
            <div id="scopeOptions" class="scope-options" role="listbox" aria-label="公開資料來源"></div>
          </section>
        </div>
        <form id="filterForm" class="case-filter-bar" aria-label="案件篩選">
          <label class="search-field"><span class="sr-only">搜尋案件</span><input id="keywordFilter" type="search" placeholder="搜尋案類、案別、地點或分隊"></label>
          <details id="advancedFilters" class="advanced-filters"><summary aria-controls="advancedFilterPanel">進階篩選</summary><div id="filterBackdrop" class="sheet-backdrop" hidden></div><div id="advancedFilterPanel" class="advanced-filter-grid" role="dialog" aria-label="進階案件篩選">
            <div class="filter-sheet-header"><strong>進階案件篩選</strong><button id="closeFilters" class="dialog-close" type="button" aria-label="關閉進階篩選">×</button></div>
            <label>案類<select id="classFilter"><option value="">全部案類</option></select></label>
            <label>行政區<select id="districtFilter"><option value="">全部行政區</option></select></label>
            <label>案別<select id="typeFilter"><option value="">全部案別</option></select></label>
            <label>分隊<select id="unitFilter"><option value="">全部分隊</option></select></label>
            <label>狀態<select id="statusFilter"><option value="">全部狀態</option><option value="DISPATCHED">已出動</option><option value="ARRIVED_SCENE">已到達</option><option value="TRANSPORTING">送醫中</option><option value="LEFT_HOSPITAL">已離院</option><option value="RETURNING">返隊中</option><option value="RETURNED">已返隊</option><option value="UNKNOWN">未知狀態</option></select></label>
            <div class="filter-sheet-actions"><button id="resetButton" class="button button-quiet" type="button">清除條件</button><button id="applyFilters" class="button button-primary" type="button">套用</button></div>
          </div></details>
        </form>
        <span class="operations-live" aria-label="首頁同步狀態"><span id="operationsLastUpdated">準備同步</span></span>
        <button id="refreshButton" class="button button-secondary refresh-button" type="button" aria-busy="false"><span class="refresh-icon" aria-hidden="true">↻</span><span id="refreshButtonLabel">立即同步</span></button>
        <p id="lastUpdated" class="sr-only">準備自動同步</p>
        <span id="refreshFeedback" class="sr-only" aria-live="polite" aria-atomic="true"></span>
      </div>
    </section>

    <div id="errorBanner" class="error-banner" role="alert" hidden></div>
    <div class="view-switch" role="group" aria-label="瀏覽方式">
      <button id="feedViewButton" type="button" aria-controls="feedPanel" aria-pressed="true">清單</button>
      <button id="mapViewButton" type="button" aria-controls="mapPanel" aria-pressed="false">地圖</button>
    </div>
    <section class="live-workspace" aria-label="即時地圖與案件">
      <article id="mapPanel" class="map-panel" aria-labelledby="mapTitle">
        <div class="panel-heading compact-panel-heading"><div><h2 id="mapTitle">即時地圖 · 列表案件位置</h2></div><div class="map-badges"><span id="mapCount" class="count-pill">0 / 0 已定位</span><span id="nwtResourceStatus" class="sr-only" role="status" aria-live="polite" hidden></span><span id="mapActivity" class="live-activity-pill"><i aria-hidden="true"></i><span>監看中</span></span></div></div>
        <div class="map-stage"><div id="caseMap" class="case-map" role="region" aria-label="進行中案件互動地圖"></div>
          <aside id="mapEventHud" class="map-event-hud is-idle" aria-label="即時地圖動態" aria-live="polite"><div class="map-event-hud-title"><span class="live-dot" aria-hidden="true"></span><strong>地圖動態</strong></div><div id="mapEventList" class="map-event-list"></div></aside>
          <div id="mapEmpty" class="map-empty map-overlay" aria-live="polite"><span aria-hidden="true">⌖</span><strong>正在載入背景定位結果</strong><p>地址定位由背景排程預先處理。</p></div>
          <div id="mapWarning" class="map-warning" role="status" hidden>地圖底圖暫時無法載入，案件標記仍可使用。</div>
          <aside id="mapLegend" class="map-legend" aria-label="地圖圖例"><button id="mapLegendToggle" type="button" aria-expanded="false">ⓘ 圖例</button><div class="map-legend-content"><strong>圖例</strong><span>顏色＝案件狀態</span><div class="map-legend-statuses"><span class="status-dispatched">藍 已出動</span><span class="status-arrived">琥珀 已到達</span><span class="status-transporting">橘 送醫中</span><span class="status-left">紫 已離院</span><span class="status-returning">灰藍 返隊中</span><span class="status-returned">綠 已返隊</span><span class="status-unknown">灰 未知</span></div><p><i class="legend-border legend-border-solid" aria-hidden="true"></i>實線框＝道路／較精確定位</p><p><i class="legend-border legend-border-dashed" aria-hidden="true"></i>虛線框＝行政區約略定位</p><p>圓形＝正式案件；方角虛線＝臺北官方即時觀測的行政區代表點，非案發位置</p><p id="nwtResourceLegend" class="sr-only" hidden>🏥 新北救護送醫目的地（非案件位置）</p><small>圖示代表案件種類</small></div></aside></div>
        <details class="map-note"><summary>ⓘ 定位說明</summary><p>既有案件的地址定位為最佳努力結果，道路無法定位時會改用行政區約略位置。臺北即時觀測使用官方公開地圖的行政區中心，非案發位置，也不代表永久案件身分。新北市🏥圖示為官方救護送醫目的地，非案件發生位置。地圖與定位資料：<a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">© OpenStreetMap contributors</a>、Nominatim。</p></details>
      </article>

      <article id="feedPanel" class="case-panel live-feed-panel" aria-labelledby="caseFeedTitle">
        <div class="panel-heading compact-panel-heading live-feed-heading">
          <div><h2 id="caseFeedTitle">即時案件</h2><p id="caseFeedDescription">目前仍出現在消防局即時災情列表中的案件</p></div>
          <span id="caseCount" class="count-pill">0 筆</span>
        </div>
        <div id="quickFilters" class="quick-filters" aria-label="快速分類與狀態篩選"></div>
        <div id="feedColumnLabels" class="feed-column-labels" aria-hidden="true"><span>受理</span><span>案類／案件／地點</span><span>派遣</span><span>狀態</span></div>
        <div id="caseFeed" class="case-feed" tabindex="-1" role="list" aria-busy="true">
          <div class="case-skeleton" role="status"><span></span><span></span><span></span></div>
          <div class="case-skeleton" aria-hidden="true"><span></span><span></span><span></span></div>
          <div class="case-skeleton" aria-hidden="true"><span></span><span></span><span></span></div>
        </div>
        <div class="panel-footer feed-footer"><span id="feedMessage" aria-live="polite">正在建立即時資料基準…</span><a id="caseHistoryLink" class="history-link" href="/history">查看今日全部案件 →</a></div>
      </article>
    </section>

    <section class="stat-grid" aria-label="今日案件摘要">
      <article class="stat-card stat-accent"><span id="todayLabel">今日公開案件</span><strong id="todayTotal">—</strong><small>Asia/Taipei</small></article>
      <article class="stat-card"><span>清單總筆數 <button class="info-tip" type="button" aria-label="清單筆數說明" title="各來源最近成功清單的總筆數，包含官方觀測及可能逾時的資料，不含新北送醫任務。">i</button></span><strong id="currentDispatch">—</strong><small>含官方觀測與逾時資料</small></article>
      <article class="stat-card"><span id="topUnitLabel">目前有資料縣市</span><strong id="topUnit">—</strong><small id="topUnitCount">公開來源</small></article>
      <article class="stat-card"><span id="topDistrictLabel">案件最多縣市</span><strong id="topDistrict">—</strong><small id="topDistrictCount">今日統計</small></article>
    </section>

    <section class="analytics-grid live-insights" aria-label="即時觀測資訊">
      <article class="chart-panel"><div class="panel-heading"><div><p class="section-kicker">GEOGRAPHY</p><h2 id="geographyTitle">即時各縣市分布</h2></div><button id="clearGeography" class="button button-quiet" type="button" hidden>清除</button></div><div id="geographyChart" class="bar-list interactive-bars"></div></article>
      <article class="chart-panel"><div class="panel-heading"><div><p class="section-kicker">RECENT ACTIVITY</p><h2>本頁最近 60 分鐘</h2><p>從開啟本頁起累積，依目前篩選顯示；不是完整歷史紀錄。</p></div><span id="activityTotal" class="count-pill">0 次變化</span></div><div id="liveActivity" class="activity-insight"></div></article>
    </section>

    <dialog id="caseDialog" class="case-dialog" aria-labelledby="detailTitle" aria-describedby="detailContent">
      <div class="dialog-header"><div><p class="section-kicker">CASE DETAILS</p><h2 id="detailTitle">案件詳情</h2></div><button id="closeDialog" class="dialog-close" type="button" aria-label="關閉案件詳情">×</button></div>
      <div id="detailContent" class="detail-content" aria-live="polite"><p class="empty-copy">正在讀取案件詳情…</p></div>
    </dialog>
  </main>
  ${FOOTER}
</body></html>`;

export const SYSTEM_HEALTH_HTML = "<!doctype html><html lang=\"zh-Hant-TW\"><head>" +
  HEAD +
  "<title>" + BRAND_SHORT + "｜" + BRAND_NAME + "｜" + BRAND_ZH + "｜系統狀態</title><script src=\"/system-health.js?v=" + SYSTEM_HEALTH_ASSET_VERSION + "\" defer></script>" +
  "</head><body><a class=\"skip-link\" href=\"#sourceHealthList\">跳到來源狀態</a>" +
  header("/system-health") +
  "<main><section class=\"hero analytics-hero\" aria-labelledby=\"systemHealthTitle\"><div><p class=\"section-kicker\">" + BRAND_SHORT + " · SYSTEM HEALTH</p><h1 id=\"systemHealthTitle\">來源與系統狀態</h1><p class=\"hero-copy\">僅顯示來源運作與資料品質彙總，不包含 Shadow 案件內容。</p></div></section>" +
  "<section class=\"stat-grid\" aria-label=\"系統狀態摘要\"><article class=\"stat-card stat-accent\"><span>目前狀態</span><strong id=\"healthOverall\">讀取中</strong><small id=\"healthSummary\">正在載入來源健康資料</small></article><article class=\"stat-card\"><span>Collector</span><strong id=\"collectorSummary\">讀取中</strong><small>簽章觀測僅顯示彙總</small></article></section>" +
  "<p id=\"healthExplanation\" class=\"health-explanation\" role=\"status\">正在確認目前同步狀態與品質警示。</p>" +
  "<section class=\"chart-panel source-health-panel\" aria-labelledby=\"sourceHealthTitle\"><div class=\"panel-heading\"><div><p class=\"section-kicker\">SOURCE STATUS</p><h2 id=\"sourceHealthTitle\">各縣市來源與警示原因</h2></div></div><ul id=\"sourceHealthList\" class=\"source-health-list\" aria-live=\"polite\"><li class=\"empty-copy\">正在讀取來源狀態…</li></ul></section></main>" +
  FOOTER +
  "</body></html>";

export const HISTORY_HTML = `<!doctype html>
<html lang="zh-Hant-TW"><head>
  ${HEAD}
  <title>${BRAND_SHORT}｜${BRAND_NAME}｜${BRAND_ZH}｜歷史統計</title>
  <script src="/history.js?v=${HISTORY_ASSET_VERSION}" defer></script>
</head><body>
  <a class="skip-link" href="#historyTable">跳到歷史案件</a>
  ${header("/history")}
  <main>
    <section class="hero history-hero" aria-labelledby="historyTitle">
      <div><p class="section-kicker">${BRAND_SHORT} · DAILY ARCHIVE</p><h1 id="historyTitle">歷史統計</h1><p class="hero-copy">選擇縣市與日期，查找案件、查看歷程或回顧官方清單。</p></div>
      <form id="dateForm" class="date-form"><label>資料範圍<select id="historyScope"><option value="">全台公開來源</option></select></label><label>統計日期<input id="historyDate" type="date" required></label><button class="button button-primary" type="submit" disabled>查詢紀錄</button></form>
    </section>
    <div id="errorBanner" class="error-banner" role="alert" hidden></div>
    <p class="query-feedback" id="historyFeedback" role="status">正在載入可查詢的來源…</p>
    <section id="liveHistoryControls" class="chart-panel" aria-label="官方清單歷史版本" hidden>
      <div class="panel-heading"><div><p class="section-kicker">OBSERVED LIST HISTORY</p><h2 id="liveHistoryTitle">官方清單紀錄</h2><p>每個版本保留當時的完整清單，內容相同的兩列仍分開保留。</p></div></div>
      <label>觀測版本<select id="liveHistoryVersion"></select></label>
      <button id="liveHistoryOlder" class="button button-secondary" type="button" hidden>載入更早版本</button>
      <p id="liveHistoryObserved" role="status"></p>
    </section>
    <section hidden id="trackedHistorySummary" class="stat-grid" aria-label="指定日期案件摘要">
      <article class="stat-card stat-accent"><span>當日案件</span><strong id="historyTotal">—</strong><small id="historyDateLabel">Asia/Taipei</small></article>
      <article class="stat-card"><span>歸檔案件</span><strong id="historyArchived">—</strong><small>目前來源未見</small></article>
      <article class="stat-card"><span>出勤最多分隊</span><strong id="historyTopUnit">—</strong><small id="historyTopUnitCount">當日統計</small></article>
      <article class="stat-card"><span>案件最多行政區</span><strong id="historyTopDistrict">—</strong><small id="historyTopDistrictCount">當日統計</small></article>
    </section>
    <details id="trackedHistoryCharts" hidden>
      <summary>每日分布統計</summary>
      <div class="history-grid">
      <article class="chart-panel"><div class="panel-heading"><div><p class="section-kicker">DISTRICT</p><h2>行政區分布</h2></div></div><div id="historyDistrictChart" class="bar-list"></div></article>
      <article class="chart-panel"><div class="panel-heading"><div><p class="section-kicker">CASE CLASS</p><h2>案類分布</h2></div></div><div id="historyClassChart" class="bar-list"></div></article>
      <article class="chart-panel"><div class="panel-heading"><div><p class="section-kicker">CASE TYPE</p><h2>案別分布</h2></div></div><div id="historyTypeChart" class="bar-list"></div></article>
      <article class="chart-panel"><div class="panel-heading"><div><p class="section-kicker">STATUS</p><h2>觀察到的最新狀態</h2></div></div><div id="historyStatusChart" class="bar-list"></div></article>
      </div>
    </details>
    <section hidden id="historyResults" class="case-panel history-table-panel">
      <div class="panel-heading"><div><p class="section-kicker">FULL DAY</p><h2 id="historyTableTitle">當日案件歸檔</h2></div><span id="historyCaseCount" role="status" class="count-pill">0 筆</span></div>
      <form id="historyFilterForm" class="date-form history-filters" aria-label="搜尋當日案件">
        <label>關鍵字<input id="historyKeyword" type="search" maxlength="100" placeholder="案類、地點、分隊或狀態"></label>
        <label>案件狀態<select id="historyStatus"><option value="">全部狀態</option><option value="DISPATCHED">已出動</option><option value="ARRIVED_SCENE">已到達</option><option value="TRANSPORTING">送醫中</option><option value="LEFT_HOSPITAL">已離院</option><option value="RETURNING">返隊中</option><option value="RETURNED">已返隊</option><option value="UNKNOWN">未知</option></select></label>
        <label>列表狀態<select id="historyListing"><option value="">全部列表狀態</option><option value="ACTIVE">官方列表可見</option><option value="NOT_LISTED">已歸檔</option></select></label>
        <button id="historyApplyFilters" class="button button-primary" type="submit">套用篩選</button>
        <button id="historyClearFilters" class="button button-quiet" type="button">清除篩選</button>
      </form>
      <p class="analysis-note" id="historyFilterNote">依受理時間分批搜尋，摘要及圖表仍為整日統計。</p>
      <div class="table-wrap"><table id="historyTable"><caption class="sr-only">指定日期的案件歸檔</caption><thead><tr><th scope="col">受理時間</th><th scope="col">縣市</th><th scope="col">行政區／案類／案別</th><th scope="col">地點</th><th scope="col">派遣分隊</th><th scope="col">狀態</th><th scope="col">歸檔狀態</th><th scope="col">事件歷程</th></tr></thead><tbody id="historyRows"></tbody></table></div>
      <div class="panel-footer"><span>事件時間為系統觀察時間，不代表消防局內部精確事件時間。</span><div class="pager"><button id="historyPrevious" class="button button-quiet" type="button">上一頁</button><span id="historyPageIndicator">1 / 1</span><button id="historyNext" class="button button-secondary" type="button">下一頁</button></div></div>
    </section>
  </main>
  ${FOOTER}
</body></html>`;

export const ANALYTICS_HTML = `<!doctype html>
<html lang="zh-Hant-TW"><head>
  ${HEAD}
  <title>${BRAND_SHORT}｜${BRAND_NAME}｜${BRAND_ZH}｜進階分析</title>
  <script src="/analytics.js?v=${ANALYTICS_ASSET_VERSION}" defer></script>
</head><body>
  <a class="skip-link" href="#trendChart">跳到分析圖表</a>
  ${header("/analytics")}
  <main>
    <section class="hero analytics-hero" aria-labelledby="analyticsTitle">
      <div><p class="section-kicker">${BRAND_SHORT} · OBSERVED DATA ANALYTICS</p><h1 id="analyticsTitle">消防災情進階分析</h1>
        <p class="hero-copy">僅統計可逐案追蹤的來源。事件時間以系統首次觀察到變化的時間為準。</p></div>
      <form id="analyticsForm" class="date-form analytics-range-form"><label>資料範圍<select id="analyticsScope"><option value="">全台公開來源</option></select></label><label>分析期間<select id="analyticsDays"><option value="7">最近 7 天</option><option value="30" selected>最近 30 天</option><option value="90">最近 90 天</option></select></label><button class="button button-primary" type="submit" disabled>查詢分析</button></form>
    </section>
    <div id="errorBanner" class="error-banner" role="alert" hidden></div>
    <p class="query-feedback" id="analyticsFeedback" role="status">正在載入資料範圍…</p>
    <section hidden id="analyticsSummary" class="stat-grid" aria-label="期間摘要">
      <article class="stat-card stat-accent"><span>期間案件</span><strong id="analyticsTotal">—</strong><small id="analyticsRange">Asia/Taipei</small></article>
      <article class="stat-card"><span>每日平均</span><strong id="analyticsAverage">—</strong><small>案件／日</small></article>
      <article class="stat-card"><span>案件尖峰時段</span><strong id="analyticsPeakHour">—</strong><small id="analyticsPeakHourCount">依受理時間</small></article>
      <article class="stat-card"><span>案件最多行政區</span><strong id="analyticsTopDistrict">—</strong><small id="analyticsTopDistrictCount">期間統計</small></article>
    </section>

    <section hidden id="analyticsCharts" class="analysis-grid" aria-label="案件趨勢分析">
      <article class="chart-panel analysis-wide"><div class="panel-heading"><div><p class="section-kicker">DAILY TREND</p><h2>每日案件趨勢</h2></div><span id="trendCaption" class="count-pill">載入中</span></div><div id="trendChart" class="trend-chart" role="img" aria-label="每日案件數長條圖"></div></article>
      <article class="chart-panel analysis-wide"><div class="panel-heading"><div><p class="section-kicker">TIME OF DAY</p><h2>24 小時受理分布</h2></div></div><div id="hourChart" class="hour-chart" role="img" aria-label="24 小時受理案件分布"></div></article>
      <article class="chart-panel"><div class="panel-heading"><div><p class="section-kicker">WEEKDAY</p><h2>星期分布</h2></div></div><div id="weekdayChart" class="bar-list"></div></article>
      <article class="chart-panel"><div class="panel-heading"><div><p class="section-kicker">CASE CLASS</p><h2>案類分布</h2></div></div><div id="analyticsClassChart" class="bar-list"></div></article>
      <article class="chart-panel"><div class="panel-heading"><div><p class="section-kicker">DISTRICT</p><h2>行政區分布</h2></div></div><div id="analyticsDistrictChart" class="bar-list"></div></article>
      <article class="chart-panel"><div class="panel-heading"><div><p class="section-kicker">CASE TYPE</p><h2>主要案別</h2></div></div><div id="analyticsTypeChart" class="bar-list"></div></article>
      <article class="chart-panel"><div class="panel-heading"><div><p class="section-kicker">DISPATCH UNITS</p><h2>分隊派遣觀察量</h2></div></div><div id="analyticsUnitChart" class="bar-list"></div><p class="analysis-note">僅代表公開列表中觀察到的派遣次數，不等同人力負荷或實際勤務工時。</p></article>
      <article class="chart-panel"><div class="panel-heading"><div><p class="section-kicker">LATEST STATUS</p><h2>案件最新狀態</h2></div></div><div id="analyticsStatusChart" class="bar-list"></div></article>
      <article class="chart-panel"><div class="panel-heading"><div><p class="section-kicker">OBSERVED EVENTS</p><h2>系統觀察事件</h2></div></div><div id="analyticsEventChart" class="bar-list"></div><p class="analysis-note">事件時間是本系統首次觀察到變化的時間。</p></article>
      <article class="chart-panel"><div class="panel-heading"><div><p class="section-kicker">DATA QUALITY</p><h2>資料品質與來源可靠性</h2></div></div><dl id="qualitySummary" class="quality-grid"></dl></article>
    </section>
  </main>
  ${FOOTER}
</body></html>`;

const ARCHIVE_LOGOUT = `<div class="archive-session"><span>已登入歷史資料</span><form method="post" action="/archive/logout"><button class="button button-quiet" type="submit">登出</button></form></div>`;
export const HISTORY_AUTH_HTML = HISTORY_HTML.replace("</header>", `</header>${ARCHIVE_LOGOUT}`);
export const ANALYTICS_AUTH_HTML = ANALYTICS_HTML.replace("</header>", `</header>${ARCHIVE_LOGOUT}`);
