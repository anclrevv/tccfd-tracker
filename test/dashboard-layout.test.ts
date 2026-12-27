import { describe, expect, it } from "vitest";
import { DASHBOARD_HTML } from "../src/dashboard/templates.ts";

describe("live overview structure", () => {
  it("links both views to a single workspace and places controls before summary cards", async () => {
    const elements: string[] = [];
    const views = new Map<string, [string | null, string | null]>();
    await new HTMLRewriter()
      .on("main [id]", {
        element(el) { elements.push(el.getAttribute("id")!); },
      })
      .on(".view-switch button", {
        element(el) {
          views.set(el.getAttribute("id")!, [el.getAttribute("aria-controls"), el.getAttribute("aria-pressed")]);
        },
      })
      .transform(new Response(DASHBOARD_HTML)).text();

    expect(views).toEqual(new Map([
      ["feedViewButton", ["feedPanel", "true"]],
      ["mapViewButton", ["mapPanel", "false"]],
    ]));
    expect(new Set(elements).size).toBe(elements.length);
    const ordered = ["scopeButton", "keywordFilter", "refreshButton", "feedViewButton", "mapViewButton",
      "mapPanel", "caseMap", "feedPanel", "caseFeed", "todayTotal", "geographyChart"];
    expect(elements.filter(id => ordered.includes(id))).toEqual(ordered);
  });
});
