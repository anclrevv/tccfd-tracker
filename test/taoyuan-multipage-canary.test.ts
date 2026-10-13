import { describe, expect, it } from "vitest";
import { evaluateTaoyuanMultipageCanary, type TaoyuanCanaryInput, type TaoyuanCrawlerMetadata } from "../src/monitoring/taoyuan-multipage-canary";

const run = (overrides: Partial<TaoyuanCrawlerMetadata> = {}): TaoyuanCrawlerMetadata => ({
  id: 42, source_id: "taoyuan-fire", started_at: "2026-10-13T01:00:00.000Z",
  finished_at: "2026-10-13T01:00:04.000Z", parser_version: "taoyuan-table-multipage@0.2.0",
  page_count: 2, source_page_count: 2, row_count: 14, listing_complete: 1,
    success: 1, outcome: "COMPLETED", ...overrides,
});

describe("Taoyuan natural multipage canary", () => {
  it("confirms only a complete successful natural multipage crawler result", () => {
    const result = evaluateTaoyuanMultipageCanary({
      runs: [run()] as TaoyuanCanaryInput["runs"],
      collector: { collector_id: "pi5-tao", observed_at: "2026-10-13T01:00:05.000Z", kind: "HEARTBEAT" },
    });
    expect(result).toMatchObject({ status: "NATURAL_MULTIPAGE_CONFIRMED", timestamp: "2026-10-13T01:00:04.000Z",
      parser_version: "taoyuan-table-multipage@0.2.0", page_count: 2, source_page_count: 2,
      total_rows: 14, listing_complete: true, collector_outcome: "HEARTBEAT", worker_outcome: "COMPLETED" });
    expect(result.evidence.natural_multipage).toBe(true);
  });

  it("keeps single-page metadata pending without inventing natural evidence", () => {
    const result = evaluateTaoyuanMultipageCanary({ runs: [run({ page_count: 1, source_page_count: 1 })] });
    expect(result.status).toBe("NATURAL_MULTIPAGE_PENDING");
    expect(result.reasons).toContain("natural_multipage_not_observed");
    expect(result.evidence.natural_multipage).toBe(false);
  });

  it("retains confirmed natural multipage evidence after the source returns to one page", () => {
    const result = evaluateTaoyuanMultipageCanary({ runs: [
      run({ id: 44, started_at: "2026-10-13T02:00:00.000Z", finished_at: "2026-10-13T02:00:04.000Z", page_count: 1, source_page_count: 1 }),
      run({ id: 43, started_at: "2026-10-13T01:00:00.000Z", finished_at: "2026-10-13T01:00:04.000Z" }),
    ] });
    expect(result.status).toBe("NATURAL_MULTIPAGE_CONFIRMED");
    expect(result.evidence).toMatchObject({ run_id: 43, natural_multipage: true });
    expect(result.page_count).toBe(2);
  });

  it("ignores an in-progress row instead of emitting a transient fail-closed incident", () => {
    const result = evaluateTaoyuanMultipageCanary({ runs: [
      run({ id: 45, started_at: "2026-10-13T02:01:00.000Z", finished_at: null, success: null,
        outcome: "RUNNING", page_count: null, source_page_count: null, row_count: null,
        listing_complete: null }),
      run({ id: 44, started_at: "2026-10-13T02:00:00.000Z", finished_at: "2026-10-13T02:00:04.000Z",
        page_count: 1, source_page_count: 1 }),
    ] });

    expect(result.status).toBe("NATURAL_MULTIPAGE_PENDING");
    expect(result.evidence.run_id).toBe(44);
    expect(result.reasons).toContain("natural_multipage_not_observed");
    expect(result.reasons).not.toContain("crawler_run_in_progress");
  });

  it("fails closed for failed or incomplete metadata and reports sanitized diagnostics", () => {
    const result = evaluateTaoyuanMultipageCanary({
      runs: [run({ outcome: "FAILED", success: 0, listing_complete: 0, error_type: "ParserStructureError",
        error_message: "unsafe structure", duplicate_count: 2, reconciliation_error_count: 1,
        case_not_listed_count: 12, case_not_listed_ratio: 0.8 })],
      collector: { kind: "FETCH_FAILURE", error_message: "private response body must not be surfaced" },
    });
    expect(result.status).toBe("MULTIPAGE_FAIL_CLOSED");
    expect(result.duplicates).toEqual({ count: 2, detected: true });
    expect(result.reconciliation_errors).toMatchObject({ count: 1, detected: true });
    expect(result.case_not_listed).toEqual({ count: 12, abnormal: true });
    expect(result.reasons).toEqual(expect.arrayContaining([
      "crawler_run_failed", "listing_incomplete", "duplicates_present", "reconciliation_errors_present",
      "abnormal_case_not_listed", "collector_failed",
    ]));
    expect(JSON.stringify(result)).not.toContain("private response body");
  });

  it("fails closed on contradictory page counts and source identity", () => {
    const result = evaluateTaoyuanMultipageCanary({
      runs: [run({ source_id: "taichung-fire", page_count: 3, source_page_count: 2 })],
    });
    expect(result.status).toBe("MULTIPAGE_FAIL_CLOSED");
    expect(result.reasons).toEqual(expect.arrayContaining(["source_mismatch", "page_count_exceeds_source_page_count"]));
  });

  it("is deterministic and read-only when metadata is absent", () => {
    const input: TaoyuanCanaryInput = { runs: [] };
    const before = JSON.stringify(input);
    const first = evaluateTaoyuanMultipageCanary(input);
    const second = evaluateTaoyuanMultipageCanary(input);
    expect(first).toEqual(second);
    expect(first).toMatchObject({ status: "NATURAL_MULTIPAGE_PENDING", timestamp: null,
      page_count: null, source_page_count: null, total_rows: null, listing_complete: null });
    expect(JSON.stringify(input)).toBe(before);
  });
});
