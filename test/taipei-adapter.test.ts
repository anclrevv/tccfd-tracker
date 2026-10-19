import { afterEach, describe, expect, it, vi } from "vitest";
import { normalizeObservation } from "../src/crawler/normalize";
import { sourceDefinition } from "../src/sources/registry";
import { parseTaipeiJson, taipeiAdapter, TaipeiIdentityAmbiguityError, validateTaipeiIdentity } from "../src/sources/adapters/taipei";

const source = sourceDefinition("taipei-fire");
const row = (overrides: Record<string, unknown> = {}) => ({
  inTime: "2026-10-01 19:08:00", dpKdid: "A", csKindName: "緊急救護", csCodeName: "",
  caseStatus: "已派遣", csPlaceFuzzy: "中山區", fuzzyAble: "Y", fuzzyX: 300000, fuzzyY: 2770000,
  ...overrides,
});

afterEach(() => vi.unstubAllGlobals());

describe("Taipei native JSON adapter", () => {
  it("parses the verified contract and preserves an empty case type", () => {
    const parsed = parseTaipeiJson(JSON.stringify({ total: 1, rows: [row()] }), source);
    expect(parsed.observations).toHaveLength(1);
    expect(parsed.observations[0]).toMatchObject({ acceptedAtRaw: "2026-10-01 19:08:00", caseClassRaw: "緊急救護", caseTypeRaw: "" });
    expect(normalizeObservation(parsed.observations[0]!, source)).toMatchObject({ caseType: null, locationRaw: "中山區", sourceCaseId: null });
  });

  it("fails closed for mismatch, unknown schema, empty, and oversized listings", () => {
    expect(() => parseTaipeiJson(JSON.stringify({ total: 0, rows: [row()] }), source)).toThrow("total does not equal");
    expect(() => parseTaipeiJson(JSON.stringify({ total: 1, rows: [{ ...row(), unknown: true }] }), source)).toThrow("unknown field");
    expect(() => parseTaipeiJson(JSON.stringify({ total: 0, rows: [] }), source)).toThrow("no verified official empty contract");
    expect(() => parseTaipeiJson(JSON.stringify({ total: 201, rows: Array.from({ length: 201 }, () => row()) }), source)).toThrow("200-row limit");
  });

  it("uses one bounded POST with the official form contract", async () => {
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      expect(init?.method).toBe("POST");
      expect(init?.redirect).toBe("error");
      expect(init?.headers).toMatchObject({ Accept: "application/json" });
      expect(String((init?.headers as Record<string, string>)["Content-Type"])).toMatch(/^application\/x-www-form-urlencoded/u);
      expect(String(init?.body)).toMatch(/^t=.+/u);
      return new Response(JSON.stringify({ total: 1, rows: [row()] }), { status: 200, headers: { "content-type": "application/json" } });
    });
    vi.stubGlobal("fetch", fetchMock);
    const result = await taipeiAdapter.fetch(source);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({ httpStatus: 200, listingComplete: true, pageCount: 1, sourcePageCount: 1 });
  });

  it("keeps same-snapshot C4-equivalent rows visible to the parser but blocks reconciliation", () => {
    const parsed = parseTaipeiJson(JSON.stringify({ total: 2, rows: [row(), row({ caseStatus: "處理中" })] }), source);
    const normalized = parsed.observations.map((item) => normalizeObservation(item, source));
    expect(normalized).toHaveLength(2);
    expect(() => validateTaipeiIdentity(normalized, source)).toThrow(TaipeiIdentityAmbiguityError);
  });
});
