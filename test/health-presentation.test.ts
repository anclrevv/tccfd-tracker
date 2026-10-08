import { describe, expect, it } from "vitest";
import { HEALTH_PRESENTATION_JS } from "../src/dashboard/health-presentation";
import { SYSTEM_HEALTH_JS } from "../src/dashboard/health-script";
import { LIVE_DASHBOARD_JS } from "../src/dashboard/live-script";

const { healthPresentation, qualityWarningView } = new Function(HEALTH_PRESENTATION_JS + "return {healthPresentation,qualityWarningView}")();
const base = { status: "healthy", public_status: { healthy_sources: 12, enabled_sources: 12, reasons: [] }, ingestion_status: { healthy_sources: 14, enabled_sources: 14, reasons: [] } };
describe("health presentation without changing backend severity", () => {
  it("shows healthy only when the authoritative overall state is healthy", () => {
    expect(healthPresentation(base)).toMatchObject({ amber: false, title: "來源運作正常" });
  });
  it("distinguishes recent warnings from current collection interruption", () => {
    const data = { ...base, status: "degraded", public_status: { ...base.public_status, reasons: ["parser_failures_recent"] } };
    expect(healthPresentation(data)).toMatchObject({ amber: true, title: "同步正常，仍有警示" });
    expect(healthPresentation(data).text).toContain("近期品質警示");
    expect(healthPresentation({ ...data, public_status: { ...data.public_status, healthy_sources: 11 } }).title).toBe("部分來源同步異常");
  });
  it("does not label current aggregate quality warnings historical", () => {
    const data = { ...base, status: "degraded", public_status: { ...base.public_status, reasons: ["unknown_status_spike"] } };
    expect(healthPresentation(data).text).toContain("資料品質警示");
    expect(qualityWarningView("unknown_status_spike", { quality: { cases: { unknown_statuses: 8, total: 10 } } }).detail).toContain("不是僅近 24 小時");
  });
  it("keeps unknown system reasons distinct from recognized data-quality warnings", () => {
    const data = { ...base, status: "degraded", public_status: { ...base.public_status, reasons: ["unexpected_runtime_warning"] } };
    expect(healthPresentation(data).text).toContain("系統警示");
    expect(healthPresentation(data).text).not.toContain("資料品質警示");
  });
  it("clears the presentation when expired warnings are absent in the next API response", () => {
    expect(healthPresentation({ ...base, status: "degraded" }).amber).toBe(true);
    expect(healthPresentation(base).amber).toBe(false);
  });
  it("does not infer event resolution or invent per-warning timestamps", () => {
    const view = qualityWarningView("identity_ambiguity_recent", { operational_status: "HEALTHY", quality: { events: { IDENTITY_AMBIGUITY: 2 } } });
    expect(view.detail).toContain("2 次");
    expect(view.detail).toContain("不代表品質問題已解決");
    expect(SYSTEM_HEALTH_JS).toContain("API 未提供這項警示的首次／最後發生時間");
    expect(SYSTEM_HEALTH_JS).toContain("renderHealthHeader(health)");
  });
  it("keeps returned listed cases on the map with the same filter dataset", () => {
    const start = LIVE_DASHBOARD_JS.indexOf("  function activeMapCases()");
    const end = LIVE_DASHBOARD_JS.indexOf("  async function loadAllActiveCases", start);
    const cases = [{ id: "returned", listing_state: "ACTIVE", normalized_status: "RETURNED" }, { id: "gone", listing_state: "NOT_LISTED" }];
    const run = new Function("filteredCases", LIVE_DASHBOARD_JS.slice(start, end) + "return activeMapCases();");
    expect(run(() => cases).map((item: { id: string }) => item.id)).toEqual(["returned"]);
  });
});
