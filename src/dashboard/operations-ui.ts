/**
 * Public-safe operations monitoring scaffold.
 *
 * This module only renders the shell for /ops/monitoring. It deliberately has
 * no data loading, persistence, routing, or credentials. The owning route is
 * expected to enforce authorization before rendering or hydrating this view.
 */

export type OperationsMetric = {
  label: string;
  value?: string;
  detail?: string;
  tone?: "neutral" | "good" | "attention";
};

export type OperationsMonitoringOptions = {
  title?: string;
  metrics?: readonly OperationsMetric[];
  /** Optional route marker for a caller that already performed Access auth. */
  apiPath?: string;
  authorizationState?: "required" | "authorized" | "disabled";
};

const DEFAULT_METRICS: readonly OperationsMetric[] = [
  { label: "來源同步", value: "—", detail: "需要授權後載入", tone: "neutral" },
  { label: "資料品質", value: "—", detail: "僅顯示彙總狀態", tone: "neutral" },
  { label: "告警佇列", value: "—", detail: "尚未連接操作資料", tone: "neutral" },
];

function escapeHtml(value: string): string {
  const entities: Record<string, string> = {
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
  };
  return value.replace(/[&<>"']/g, (character) => entities[character] ?? character);
}

function metricCard(metric: OperationsMetric): string {
  const tone = metric.tone ?? "neutral";
  return `<article class="ops-metric ops-metric-${tone}">
    <p>${escapeHtml(metric.label)}</p>
    <strong>${escapeHtml(metric.value ?? "—")}</strong>
    <small>${escapeHtml(metric.detail ?? "等待授權資料")}</small>
  </article>`;
}

/** Render a safe, data-free operations monitoring page shell. */
export function renderOperationsMonitoringPage(options: OperationsMonitoringOptions = {}): string {
  const title = escapeHtml(options.title ?? "Operations Monitoring");
  const metrics = options.metrics?.length ? options.metrics : DEFAULT_METRICS;
  const authState = options.authorizationState ?? "required";
  const authLabel = authState === "authorized" ? "已驗證" : authState === "disabled" ? "未啟用" : "需要授權";
  const readinessLabel = authState === "required" ? "等待驗證" : authLabel;
  const authDetail = authState === "authorized"
    ? "由受保護路由確認"
    : authState === "disabled" ? "功能保持關閉" : "請先完成操作人員身分驗證";
  const apiMarker = options.apiPath ? ` data-ops-api-path="${escapeHtml(options.apiPath)}"` : "";
  return `<!doctype html>
<html lang="zh-Hant-TW">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="description" content="TWFET operations monitoring scaffold; authorization required.">
  <title>${title}｜TWFET</title>
  <link rel="stylesheet" href="/dashboard.css">
</head>
<body class="ops-page">
  <a class="skip-link" href="#opsMain">跳到操作監看內容</a>
  <header class="site-header ops-header">
    <a class="brand-wrap" href="/" aria-label="TWFET Taiwan Fire &amp; EMS Tracker 首頁">
      <span class="brand-mark" aria-hidden="true">十</span>
      <span><span class="eyebrow">TWFET</span><strong>Taiwan Fire &amp; EMS Tracker</strong><small class="brand-subtitle">全台消防救護即時資訊觀測站</small></span>
    </a>
    <span class="ops-header-label">OPERATIONS</span>
  </header>
  <main id="opsMain" class="ops-main" data-ops-auth-state="${authState}"${apiMarker}>
    <section class="ops-hero" aria-labelledby="opsTitle">
      <p class="section-kicker">TWFET · OPERATIONS MONITORING</p>
      <h1 id="opsTitle">${title}</h1>
      <p class="ops-lede">供授權操作人員查看服務運作摘要的介面骨架。此頁不包含案件內容、來源原文或任何敏感資料。</p>
    </section>
    <aside class="ops-auth-notice" role="note" aria-label="授權要求">
      <strong>${authLabel}</strong>
      <span>${authDetail}；資料與操作控制將由受保護的路由提供。</span>
    </aside>
    <section class="ops-metric-grid" aria-label="操作摘要">
      ${metrics.map(metricCard).join("")}
    </section>
    <section class="ops-panel" aria-labelledby="opsReadinessTitle">
      <div class="ops-panel-heading"><div><p class="section-kicker">READINESS</p><h2 id="opsReadinessTitle">監看準備狀態</h2></div><span class="ops-status-pill">未連接</span></div>
      <div class="ops-readiness-list">
        <div><span>授權狀態</span><strong>${readinessLabel}</strong></div>
        <div><span>資料連線</span><strong>由受保護路由提供</strong></div>
        <div><span>公開顯示</span><strong>不顯示敏感內容</strong></div>
      </div>
    </section>
  </main>
  <footer><p>TWFET / Taiwan Fire &amp; EMS Tracker / 全台消防救護即時資訊觀測站</p><p>操作監看功能需要授權；本頁為安全的 UI scaffold。</p></footer>
</body>
</html>`;
}
