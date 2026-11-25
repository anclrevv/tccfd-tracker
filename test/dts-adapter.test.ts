import { describe, expect, it } from "vitest";
import sixColumn from "./fixtures/sources/dts-six-column-normal.html?raw";
import sevenColumn from "./fixtures/sources/dts-seven-column-normal.html?raw";
import numbered from "./fixtures/sources/dts-numbered-normal.html?raw";
import empty from "./fixtures/sources/dts-empty.html?raw";
import unknown from "./fixtures/sources/dts-unknown-status.html?raw";
import invalid from "./fixtures/sources/dts-invalid.html?raw";
import kaohsiung from "./fixtures/sources/dts-kaohsiung-normal.html?raw";
import taitung from "./fixtures/sources/dts-taitung-normal.html?raw";
import { parseDtsHtml } from "../src/sources/families/dts";
import { normalizeObservation } from "../src/crawler/normalize";
import { generateCaseIdentity } from "../src/crawler/identity";
import { sourceDefinition } from "../src/sources/registry";
import { ParserStructureError } from "../src/crawler/parser";

describe("DTS source family", () => {
  it("parses the verified six-column variant without inventing a case type", () => {
    const source = sourceDefinition("hsinchu-city-fire");
    const parsed = parseDtsHtml(sixColumn, source);
    const normalized = normalizeObservation(parsed.observations[0]!, source);
    expect(normalized).toMatchObject({ caseType: null, district: "東區", dispatchUnits: ["金山分隊", "竹光分隊"], normalizedStatus: "DISPATCHED" });
  });

  it("parses the verified seven-column variant with township-aware normalization", () => {
    const source = sourceDefinition("yunlin-fire");
    const parsed = parseDtsHtml(sevenColumn, source);
    expect(normalizeObservation(parsed.observations[0]!, source)).toMatchObject({ caseType: "車禍", district: "莿桐鄉" });
  });

  it("does not treat Tainan's short display number as a stable official id", () => {
    const source = sourceDefinition("tainan-fire");
    const parsed = parseDtsHtml(numbered, source);
    expect(parsed.observations[0]?.sourceCaseId).toBeNull();
    expect(normalizeObservation(parsed.observations[0]!, source).district).toBe("安南區");
  });

  it("accepts only Tainan's observed blank extra column, failing closed if populated", () => {
    const source = sourceDefinition("tainan-fire");
    const variant = numbered.replace("<th>案類</th>", "<th>案類</th><th></th>")
      .replace(/(<td>緊急救護<\/td>)/u, "$1<td></td>");
    expect(variant).not.toBe(numbered);
    expect(parseDtsHtml(variant, source).observations).toEqual(parseDtsHtml(numbered, source).observations);
    expect(() => parseDtsHtml(variant.replace("<td></td>", "<td>unexpected</td>"), source)).toThrow(ParserStructureError);
  });

  it("accepts a structurally valid empty listing", () => {
    expect(parseDtsHtml(empty, sourceDefinition("yilan-fire")).observations).toEqual([]);
  });

  it("preserves an unknown raw status", () => {
    const source = sourceDefinition("yunlin-fire");
    const raw = parseDtsHtml(unknown, source).observations[0]!;
    expect(normalizeObservation(raw, source)).toMatchObject({ rawStatus: "處理中", normalizedStatus: "UNKNOWN" });
  });

  it("preserves Kaohsiung's verified split sequence header as an exact source guard", () => {
    const source = sourceDefinition("kaohsiung-fire");
    expect(parseDtsHtml(kaohsiung, source)).toMatchObject({
      headers: ["序 號", "受理時間", "案類", "案別", "發生地點", "派遣分隊", "執行狀況"],
      observations: [{ caseClassRaw: "緊急救護" }],
    });
  });

  it("parses Taitung's official six-column DTS contract without inventing a case type", async () => {
    const source = sourceDefinition("taitung-fire");
    const parsed = parseDtsHtml(taitung, source);
    const first = normalizeObservation(parsed.observations[0]!, source);
    const mutable = normalizeObservation({ ...parsed.observations[0]!, rawStatus: "返隊中", dispatchUnitsRaw: "其他分隊" }, source);
    expect(parsed.headers).toEqual(["序號", "受理時間", "案類", "發生地點", "派遣分隊", "執行狀況"]);
    expect(first).toMatchObject({ caseType: null, district: "成功鎮", dispatchUnits: ["成功分隊"], normalizedStatus: "DISPATCHED" });
    expect(await generateCaseIdentity(first, source.id)).toEqual(await generateCaseIdentity(mutable, source.id));
    expect(await generateCaseIdentity(first, source.id)).not.toEqual(await generateCaseIdentity(first, "hsinchu-city-fire"));
  });

  it("parses Penghu's six-column listing without assigning an official case ID", () => {
    const source = sourceDefinition("penghu-fire");
    const parsed = parseDtsHtml(sixColumn, source);
    expect(parsed.headers).toEqual(["序號", "受理時間", "案類", "發生地點", "派遣分隊", "執行狀況"]);
    expect(parsed.observations).toHaveLength(1);
    expect(parsed.observations[0]).toMatchObject({ caseTypeRaw: "", sourceCaseId: null });
    expect(() => parseDtsHtml(sixColumn.replace("發生地點", "不明欄位"), source)).toThrow(ParserStructureError);
    expect(() => parseDtsHtml(sixColumn.replace(/<td>[^<]*<\/td>/u, ""), source)).toThrow(ParserStructureError);
  });

  it("accepts Penghu's exact seven-column form while rejecting schema drift", () => {
    const source = sourceDefinition("penghu-fire");
    const parsed = parseDtsHtml(sevenColumn, source);
    expect(parsed.headers).toEqual(["序號", "受理時間", "案類", "案別", "發生地點", "派遣分隊", "執行狀況"]);
    expect(parsed.observations[0]).toMatchObject({ caseTypeRaw: "車禍", sourceCaseId: null });
    expect(() => parseDtsHtml(sevenColumn.replace("案別", "其他欄位"), source)).toThrow(ParserStructureError);
  });

  it("does not accept an unverified Penghu empty listing", () => {
    expect(() => parseDtsHtml(empty.replace("<th>案別</th>", ""), sourceDefinition("penghu-fire"))).toThrow(/empty listing is not yet verified/u);
  });

  it("fails closed when required headers change", () => {
    expect(() => parseDtsHtml(invalid, sourceDefinition("kaohsiung-fire"))).toThrow(ParserStructureError);
  });
});
