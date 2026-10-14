import { describe, expect, it } from "vitest";
import { alertIdempotencyKey, planAlertDelivery, shapeAlertPayload } from "../src/ops-alerts/delivery";
import { assertTokenFreeSenderSuccess, createTokenFreeTelegramSender } from "../src/ops-alerts/sender";

const active = { dedupeKey: "collector:a", kind: "COLLECTOR_STALE", state: "ACTIVE" as const,
  severity: "CRITICAL", summary: "collector stale", observedAt: "2026-10-14T00:00:00.000Z", sourceId: "a", token: "never" };

describe("operational alert delivery boundary", () => {
  it("whitelists payload fields and creates stable idempotency keys", () => {
    expect(shapeAlertPayload(active)).not.toHaveProperty("token");
    expect(alertIdempotencyKey(active)).toBe("ops-alert:collector:a:ACTIVE:2026-10-14T00:00:00.000Z");
  });
  it("bootstraps an existing active condition without sending", () => {
    const plan = planAlertDelivery([active], null, { now: "2026-10-14T00:01:00Z" });
    expect(plan.outbox).toHaveLength(0);
    expect(plan.bootstrappedCount).toBe(1);
    expect(plan.externalDeliveryEnabled).toBe(false);
  });
  it("keeps the durable bootstrap baseline quiet until recovery", () => {
    const baseline = planAlertDelivery([active], null, { now: "2026-10-14T00:00:00Z" });
    const repeated = planAlertDelivery([{ ...active, observedAt: "2026-10-14T00:05:00Z" }], baseline.state,
      { now: "2026-10-14T00:05:00Z" });
    expect(repeated.outbox).toHaveLength(0);
    expect(repeated.bootstrappedCount).toBe(1);
    const recovery = planAlertDelivery([{ ...active, state: "RECOVERED" as const, severity: "RECOVERED", observedAt: "2026-10-14T00:20:00Z" }], repeated.state,
      { now: "2026-10-14T00:20:00Z" });
    expect(recovery.outbox).toHaveLength(1);
    const recurrence = planAlertDelivery([{ ...active, observedAt: "2026-10-14T00:21:00Z" }], recovery.state,
      { now: "2026-10-14T00:21:00Z" });
    expect(recurrence.outbox).toHaveLength(1);
  });
  it("emits recovery and applies active cooldown", () => {
    const baseline = planAlertDelivery([active], null, { now: "2026-10-14T00:00:00Z" }).state;
    const recovery = { ...active, state: "RECOVERED" as const, severity: "RECOVERED", observedAt: "2026-10-14T00:20:00Z" };
    const recovered = planAlertDelivery([recovery], baseline, { now: "2026-10-14T00:20:00Z" });
    expect(recovered.outbox[0]?.state).toBe("RECOVERED");
    expect(Object.values(recovered.state.entries ?? {})[0]?.lastDeliveredAt).toBeNull();
    const next = planAlertDelivery([{ ...active, observedAt: "2026-10-14T00:21:00Z" }], recovered.state, { now: "2026-10-14T00:21:00Z" });
    expect(next.outbox).toHaveLength(1);
    expect(next.cooldownCount).toBe(0);
  });
  it("uses capped exponential retry scheduling", () => {
    const plan = planAlertDelivery([{ ...active, observedAt: "2026-10-14T01:00:00Z" }], { entries: {} },
      { now: "2026-10-14T01:00:00Z", bootstrap: false, attempt: 2, retryBaseMs: 1000, retryMaxMs: 2500 });
    expect(plan.outbox[0]?.nextAttemptAt).toBe("2026-10-14T01:00:02.500Z");
  });
  it("adapts an authenticated sender without accepting a token", async () => {
    const calls: string[] = [];
    const sender = createTokenFreeTelegramSender(async (destination, html) => {
      calls.push(`${destination}:${html}`);
      return { ok: true };
    });
    await sender.sendMessage?.("chat", "safe payload");
    expect(calls).toEqual(["chat:safe payload"]);
    expect(() => assertTokenFreeSenderSuccess({ ok: false })).toThrow(/unsuccessful/iu);
  });
});
