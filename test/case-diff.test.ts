import { describe, expect, it } from "vitest";
import {
  detectCaseChanges,
  selectMotionChanges,
  type LiveCaseSnapshot,
} from "../src/dashboard/case-diff";

function liveCase(
  id: string,
  status = "DISPATCHED",
  units: string[] = ["四平分隊"],
): LiveCaseSnapshot {
  return { id, normalized_status: status, raw_status: status, dispatch_units: units, listing_state: "ACTIVE" };
}

describe("dashboard case change detector", () => {
  it("establishes the initial baseline without CASE_CREATED motion", () => {
    expect(detectCaseChanges([], [liveCase("a"), liveCase("b")], { silent: true }).changes).toEqual([]);
  });

  it("does not emit events for an identical poll", () => {
    const cases = [liveCase("a"), liveCase("b")];
    expect(detectCaseChanges(cases, cases).changes).toEqual([]);
  });

  it("emits CASE_CREATED exactly once", () => {
    const before = [liveCase("a")];
    const after = [liveCase("b"), liveCase("a")];
    const first = detectCaseChanges(before, after);
    expect(first.changes).toEqual([{ caseId: "b", type: "CASE_CREATED" }]);
    expect(detectCaseChanges(after, after, { previouslyRemovedIds: first.removedIds }).changes).toEqual([]);
  });

  it("detects status and unit changes independently", () => {
    const before = [liveCase("a")];
    expect(detectCaseChanges(before, [liveCase("a", "ARRIVED_SCENE")]).changes).toEqual([
      { caseId: "a", type: "STATUS_CHANGED" },
    ]);
    expect(detectCaseChanges(before, [liveCase("a", "DISPATCHED", ["四平分隊", "水湳分隊"])]).changes).toEqual([
      { caseId: "a", type: "UNITS_CHANGED" },
    ]);
  });

  it("marks a missing case as CASE_NOT_LISTED without inferring completion", () => {
    const result = detectCaseChanges([liveCase("a", "ARRIVED_SCENE")], []);
    expect(result.changes).toEqual([{ caseId: "a", type: "CASE_NOT_LISTED" }]);
    expect(result.removedIds.has("a")).toBe(true);
  });

  it("recognizes a previously removed case as CASE_REAPPEARED instead of new", () => {
    const removed = detectCaseChanges([liveCase("a")], []);
    const reappeared = detectCaseChanges([], [liveCase("a")], { previouslyRemovedIds: removed.removedIds });
    expect(reappeared.changes).toEqual([{ caseId: "a", type: "CASE_REAPPEARED" }]);
    expect(reappeared.removedIds.has("a")).toBe(false);
  });

  it("can silently reset a resumed-tab baseline while retaining removal memory", () => {
    const result = detectCaseChanges([liveCase("a")], [liveCase("b")], { silent: true });
    expect(result.changes).toEqual([]);
    expect(result.removedIds.has("a")).toBe(true);
  });

  it("keeps the newest CASE_CREATED motion when a poll contains many changes", () => {
    const current = [liveCase("newest"), liveCase("older"), liveCase("existing")];
    const changes = [
      { caseId: "existing-1", type: "STATUS_CHANGED" as const },
      { caseId: "older", type: "CASE_CREATED" as const },
      { caseId: "existing-2", type: "UNITS_CHANGED" as const },
      { caseId: "existing-3", type: "STATUS_CHANGED" as const },
      { caseId: "newest", type: "CASE_CREATED" as const },
      { caseId: "existing-4", type: "CASE_NOT_LISTED" as const },
      { caseId: "existing-5", type: "STATUS_CHANGED" as const },
    ];

    expect(selectMotionChanges(changes, current)).toEqual([
      { caseId: "newest", type: "CASE_CREATED" },
    ]);
  });

  it("suppresses a large update with no new case and preserves a bounded update", () => {
    const large = Array.from({ length: 7 }, (_, index) => ({
      caseId: `case-${index}`,
      type: "STATUS_CHANGED" as const,
    }));
    expect(selectMotionChanges(large, [liveCase("case-0")])).toEqual([]);
    expect(selectMotionChanges(large.slice(0, 6), [liveCase("case-0")])).toEqual(large.slice(0, 6));
  });
});
