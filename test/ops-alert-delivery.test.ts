import { describe, expect, it } from "vitest";
import { alertIdempotencyKey, planAlertDelivery, shapeAlertPayload } from "../src/ops-alerts/delivery";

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
});
