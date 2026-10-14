import { describe, expect, it } from "vitest";
import { renderOperationsMonitoringPage } from "../src/dashboard/operations-ui";

describe("operations monitoring UI scaffold", () => {
  it("renders an authorization notice without operational data or API wiring", () => {
    const html = renderOperationsMonitoringPage();
    expect(html).toContain("TWFET");
    expect(html).toContain("Taiwan Fire &amp; EMS Tracker");
    expect(html).toContain("全台消防救護即時資訊觀測站");
    expect(html).toContain("需要授權");
    expect(html).toContain("不包含案件內容、來源原文或任何敏感資料");
    expect(html).not.toContain("fetch(");
    expect(html).not.toContain("/api/");
  });

  it("escapes customized labels and metric values", () => {
    const html = renderOperationsMonitoringPage({
      title: "<script>alert(1)</script>",
      metrics: [{ label: "<unsafe>", value: '"secret"', detail: "safe", tone: "attention" }],
    });
    expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(html).toContain("&lt;unsafe&gt;");
    expect(html).toContain("&quot;secret&quot;");
    expect(html).not.toContain("<script>alert(1)</script>");
  });
});
