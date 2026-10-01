import { describe, expect, it } from "vitest";
import { parsePingtungHtml } from "../src/sources/adapters/pingtung";
import { normalizeObservation } from "../src/crawler/normalize";
import { sourceDefinition } from "../src/sources/registry";
import normal from "./fixtures/sources/pingtung/normal.html?raw";

describe("Pingtung server-rendered 119 table prototype", () => {
  it("parses five real source fields with minute precision", () => {
    const raw = parsePingtungHtml(normal).observations[0]!;
    expect(raw).toMatchObject({ acceptedAtRaw: "2026/10/01 19:08:00", caseClassRaw: "緊急救護", caseTypeRaw: "" });
    expect(normalizeObservation(raw, sourceDefinition("pingtung-fire"))).toMatchObject({
      acceptedAt: "2026-10-01T11:08:00.000Z", district: "屏東市", normalizedStatus: "DISPATCHED",
    });
  });
  it("fails closed on schema mismatch and unverified empty listings", () => {
    expect(() => parsePingtungHtml(normal.replace("&#x6D3E;&#x9063;&#x5206;&#x968A;", "其他欄位"))).toThrow();
    expect(() => parsePingtungHtml(normal.replace(/<tr><td>[\s\S]*?<\/tr>/u, ""))).toThrow();
  });
});
