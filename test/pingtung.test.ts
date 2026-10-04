import { describe, expect, it } from "vitest";
import { parsePingtungHtml } from "../src/sources/adapters/pingtung";
import { normalizeObservation } from "../src/crawler/normalize";
import { generateCaseIdentity } from "../src/crawler/identity";
import { sourceDefinition } from "../src/sources/registry";
import normal from "./fixtures/sources/pingtung/normal.html?raw";
import collision from "./fixtures/sources/pingtung/same-minute-collision.html?raw";
import empty from "./fixtures/sources/pingtung/unverified-empty.html?raw";
import invalid from "./fixtures/sources/pingtung/schema-mismatch.html?raw";

describe("Pingtung server-rendered 119 table prototype", () => {
  const source = sourceDefinition("pingtung-fire");

  it("parses five real source fields with minute precision", () => {
    const raw = parsePingtungHtml(normal).observations[0]!;
    expect(raw).toMatchObject({ acceptedAtRaw: "2026/10/01 19:08:00", caseClassRaw: "緊急救護", caseTypeRaw: "" });
    expect(normalizeObservation(raw, source)).toMatchObject({
      acceptedAt: "2026-10-01T11:08:00.000Z", district: "屏東市", normalizedStatus: "DISPATCHED",
    });
  });

  it("documents the unresolved same-minute synthetic identity collision", async () => {
    const parsed = parsePingtungHtml(collision).observations.map((row) => normalizeObservation(row, source));
    expect(parsed).toHaveLength(2);
    expect(parsed[0]?.dispatchUnits).not.toEqual(parsed[1]?.dispatchUnits);
    expect(await generateCaseIdentity(parsed[0]!, source.id)).toEqual(
      await generateCaseIdentity(parsed[1]!, source.id),
    );
  });

  it("fails closed on schema mismatch, unverified empty listings, and pagination", () => {
    expect(() => parsePingtungHtml(invalid)).toThrow("Unexpected Pingtung headers");
    expect(() => parsePingtungHtml(empty)).toThrow("empty listing marker has not been verified");
    expect(() => parsePingtungHtml(normal.replace("</body>", '<a href="?page=2">2</a></body>')))
      .toThrow("pagination needs verification");
    expect(() => parsePingtungHtml(normal.replace("</body>",
      '<form action="/News119"><input type="hidden" name="pageIndex" value="2"></form></body>')))
      .toThrow("pagination needs verification");
  });
});
