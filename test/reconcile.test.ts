import { describe, expect, it } from "vitest";
import { env } from "cloudflare:workers";
import type { CaseObservation } from "../src/crawler/types";
import { reconcileCases } from "../src/cases/reconcile";
import { sourceDefinition } from "../src/sources/registry";

const base: CaseObservation = {
  acceptedAt: "2026-09-16T07:05:45.000Z",
  caseClass: "緊急救護",
  caseType: "急病",
  district: "豐原區",
  locationRaw: "豐原區中正路737巷55弄",
  locationNormalized: "豐原區中正路737巷55弄",
  dispatchUnits: ["葫蘆墩高級救護隊"],
  rawStatus: "已出動",
  normalizedStatus: "DISPATCHED",
  sourceCaseId: null,
};

const config = { missingThreshold: 3 };
const t1 = "2026-09-16T07:06:00.000Z";
const t2 = "2026-09-16T07:07:00.000Z";
const t3 = "2026-09-16T07:08:00.000Z";
const t4 = "2026-09-16T07:09:00.000Z";

async function scalar(sql: string): Promise<number> {
  const row = await env.DB.prepare(sql).first<{ count: number }>();
  return row?.count ?? 0;
}

describe("D1 reconciliation", () => {
  it("fails closed on divergent same-key synthetic rows before case mutation", async () => {
    const conflicting = { ...base, rawStatus: "已到達", normalizedStatus: "ARRIVED_SCENE" as const };
    await expect(reconcileCases(env.DB, [base, conflicting], t1, config))
      .rejects.toThrow("AMBIGUOUS_SYNTHETIC_IDENTITY_IN_SNAPSHOT");
    expect(await scalar("SELECT COUNT(*) AS count FROM cases")).toBe(0);
    expect(await scalar("SELECT COUNT(*) AS count FROM case_events")).toBe(0);
  });

  it("preserves cases and events without creating outbox work while Telegram is disabled", async () => {
    await reconcileCases(env.DB, [base], t1, { missingThreshold: 3, telegramEnabled: false });
    await reconcileCases(env.DB, [{
      ...base,
      rawStatus: "已到達",
      normalizedStatus: "ARRIVED_SCENE",
    }], t2, { missingThreshold: 3, telegramEnabled: false });

    expect(await scalar("SELECT COUNT(*) AS count FROM cases")).toBe(1);
    expect(await scalar("SELECT COUNT(*) AS count FROM case_events")).toBe(2);
    expect(await scalar("SELECT COUNT(*) AS count FROM notification_outbox")).toBe(0);
  });

  it("starts with SEND on the first change after Telegram is enabled", async () => {
    await reconcileCases(env.DB, [base], t1, { missingThreshold: 3, telegramEnabled: false });
    await reconcileCases(env.DB, [{
      ...base,
      rawStatus: "已到達",
      normalizedStatus: "ARRIVED_SCENE",
    }], t2, { missingThreshold: 3, telegramEnabled: true });

    expect(await env.DB.prepare("SELECT action, event_count FROM notification_outbox").first())
      .toMatchObject({ action: "SEND", event_count: 1 });
  });

  it("atomically creates a case, CASE_CREATED event, and SEND outbox item", async () => {
    const result = await reconcileCases(env.DB, [base], t1, config);
    expect(result.newCases).toBe(1);
    expect(await scalar("SELECT COUNT(*) AS count FROM cases")).toBe(1);
    expect(await scalar("SELECT COUNT(*) AS count FROM case_events WHERE event_type = 'CASE_CREATED'")).toBe(1);
    expect(await scalar("SELECT COUNT(*) AS count FROM notification_outbox WHERE action = 'SEND'")).toBe(1);
    const outbox = await env.DB.prepare(`
      SELECT case_event_id, payload_json, event_count FROM notification_outbox WHERE action = 'SEND'
    `).first<{ case_event_id: number | null; payload_json: string; event_count: number }>();
    expect(outbox?.case_event_id).toBeTypeOf("number");
    expect(outbox?.event_count).toBe(1);
    expect(JSON.parse(outbox?.payload_json ?? "{}")).toMatchObject({ caseId: expect.any(String) });
    expect(JSON.parse(outbox?.payload_json ?? "{}").eventIds).toEqual([outbox?.case_event_id]);
  });

  it("records observed status changes, including backwards transitions, without enforcing a workflow", async () => {
    await reconcileCases(env.DB, [base], t1, config);
    await reconcileCases(env.DB, [{ ...base, rawStatus: "已到達", normalizedStatus: "ARRIVED_SCENE" }], t2, config);
    await reconcileCases(env.DB, [base], t3, config);
    expect(await scalar("SELECT COUNT(*) AS count FROM case_events WHERE event_type = 'STATUS_CHANGED'")).toBe(2);
    expect(await scalar("SELECT COUNT(*) AS count FROM notification_outbox WHERE action = 'EDIT'")).toBe(1);
    const edit = await env.DB.prepare(`
      SELECT payload_json, event_count FROM notification_outbox WHERE action = 'EDIT'
    `).first<{ payload_json: string; event_count: number }>();
    expect(edit?.event_count).toBe(2);
    expect(JSON.parse(edit?.payload_json ?? "{}").eventIds).toHaveLength(2);
    expect(await scalar("SELECT COUNT(*) AS count FROM notification_outbox_events")).toBe(3);
  });

  it("links every simultaneous field event to one coalesced EDIT", async () => {
    await reconcileCases(env.DB, [base], t1, config);
    await reconcileCases(env.DB, [{
      ...base,
      rawStatus: "已到達",
      normalizedStatus: "ARRIVED_SCENE",
      dispatchUnits: ["豐原分隊"],
    }], t2, config);
    const edit = await env.DB.prepare(`
      SELECT case_event_id, payload_json, event_count FROM notification_outbox WHERE action = 'EDIT'
    `).first<{ case_event_id: number; payload_json: string; event_count: number }>();
    expect(edit?.event_count).toBe(2);
    expect(JSON.parse(edit?.payload_json ?? "{}").eventIds).toHaveLength(2);
    expect(await scalar(`
      SELECT COUNT(*) AS count FROM case_events
      WHERE event_type IN ('STATUS_CHANGED', 'UNITS_CHANGED')
    `)).toBe(2);
    expect(await scalar(`
      SELECT COUNT(*) AS count FROM notification_outbox_events
      WHERE outbox_id = (SELECT id FROM notification_outbox WHERE action = 'EDIT')
    `)).toBe(2);
  });

  it("records unit changes", async () => {
    await reconcileCases(env.DB, [base], t1, config);
    await reconcileCases(env.DB, [{ ...base, dispatchUnits: ["豐原分隊", "葫蘆墩高級救護隊"] }], t2, config);
    expect(await scalar("SELECT COUNT(*) AS count FROM case_events WHERE event_type = 'UNITS_CHANGED'")).toBe(1);
  });

  it("updates last_seen_at without creating meaningless events when unchanged", async () => {
    await reconcileCases(env.DB, [base], t1, config);
    const before = await env.DB.prepare("SELECT updated_at FROM cases").first<{ updated_at: string }>();
    const result = await reconcileCases(env.DB, [base], t2, config);
    expect(result.unchangedCases).toBe(1);
    expect(await scalar("SELECT COUNT(*) AS count FROM case_events")).toBe(1);
    const row = await env.DB.prepare("SELECT last_seen_at FROM cases").first<{ last_seen_at: string }>();
    expect(row?.last_seen_at).toBe(t2);
    expect((await env.DB.prepare("SELECT updated_at FROM cases").first<{ updated_at: string }>())?.updated_at)
      .toBe(before?.updated_at);
  });

  it("marks missing only after the configured number of complete successful observations", async () => {
    await reconcileCases(env.DB, [base], t1, config);
    await reconcileCases(env.DB, [], t2, config);
    await reconcileCases(env.DB, [], t3, config);
    expect(await env.DB.prepare("SELECT listing_state, missing_streak, normalized_status FROM cases").first())
      .toMatchObject({ listing_state: "ACTIVE", missing_streak: 2, normalized_status: "DISPATCHED" });
    await reconcileCases(env.DB, [], t4, config);
    expect(await env.DB.prepare("SELECT listing_state, normalized_status FROM cases").first())
      .toMatchObject({ listing_state: "NOT_LISTED", normalized_status: "DISPATCHED" });
    expect(await scalar("SELECT COUNT(*) AS count FROM case_events WHERE event_type = 'CASE_NOT_LISTED'")).toBe(1);
  });

  it("does not advance missing streak when the official listing was only partially observed", async () => {
    await reconcileCases(env.DB, [base], t1, config);
    const result = await reconcileCases(env.DB, [], t2, { ...config, listingComplete: false });
    expect(result.notListedCases).toBe(0);
    expect(await env.DB.prepare("SELECT listing_state, missing_streak FROM cases").first())
      .toMatchObject({ listing_state: "ACTIVE", missing_streak: 0 });
    expect(await scalar("SELECT COUNT(*) AS count FROM case_events WHERE event_type = 'CASE_NOT_LISTED'"))
      .toBe(0);
  });

  it("reactivates a case and records CASE_REAPPEARED", async () => {
    await reconcileCases(env.DB, [base], t1, { missingThreshold: 2 });
    await reconcileCases(env.DB, [], t2, { missingThreshold: 2 });
    await reconcileCases(env.DB, [], t3, { missingThreshold: 2 });
    const result = await reconcileCases(env.DB, [base], t4, { missingThreshold: 2 });
    expect(result.reappearedCases).toBe(1);
    expect(await env.DB.prepare("SELECT listing_state, missing_streak FROM cases").first())
      .toMatchObject({ listing_state: "ACTIVE", missing_streak: 0 });
  });

  it("rekeys a uniquely matched synthetic case when the official location is corrected", async () => {
    await reconcileCases(env.DB, [base], t1, config);
    const corrected = {
      ...base,
      locationRaw: "豐原區中正路737巷",
      locationNormalized: "豐原區中正路737巷",
    };
    const result = await reconcileCases(env.DB, [corrected], t2, config);
    expect(result.newCases).toBe(0);
    expect(await scalar("SELECT COUNT(*) AS count FROM cases")).toBe(1);
    expect(await scalar("SELECT COUNT(*) AS count FROM case_events WHERE event_type = 'LOCATION_CHANGED'")).toBe(1);
  });

  it("sets completed_at only when RETURNED is actually observed and never infers it from disappearance", async () => {
    await reconcileCases(env.DB, [base], t1, { missingThreshold: 2 });
    await reconcileCases(env.DB, [], t2, { missingThreshold: 2 });
    await reconcileCases(env.DB, [], t3, { missingThreshold: 2 });
    expect((await env.DB.prepare("SELECT completed_at FROM cases").first<{ completed_at: string | null }>())?.completed_at)
      .toBeNull();
    await reconcileCases(env.DB, [{ ...base, rawStatus: "已返隊", normalizedStatus: "RETURNED" }], t4, config);
    expect((await env.DB.prepare("SELECT completed_at FROM cases").first<{ completed_at: string | null }>())?.completed_at)
      .toBe(t4);
  });

  it("isolates identity and missing-streak reconciliation between municipal sources", async () => {
    const taichung = sourceDefinition("taichung-fire");
    const futureSource = {
      ...taichung,
      id: "future-city-fire",
      jurisdictionCode: "FUT",
      municipality: "測試市",
      displayName: "測試市消防即時災情",
      attribution: "測試來源",
      sourceUrl: "https://example.com/cases",
    };
    await reconcileCases(env.DB, [base], t1, { ...config, source: taichung });
    await reconcileCases(env.DB, [base], t2, { ...config, source: futureSource });
    await reconcileCases(env.DB, [], t3, { ...config, source: futureSource });

    expect(await scalar("SELECT COUNT(*) AS count FROM cases")).toBe(2);
    expect(await env.DB.prepare(`
      SELECT missing_streak FROM cases WHERE source_id = 'taichung-fire'
    `).first()).toMatchObject({ missing_streak: 0 });
    expect(await env.DB.prepare(`
      SELECT missing_streak FROM cases WHERE source_id = 'future-city-fire'
    `).first()).toMatchObject({ missing_streak: 1 });
  });
});
