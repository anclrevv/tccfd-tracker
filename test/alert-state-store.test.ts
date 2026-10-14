import { beforeEach, describe, expect, it } from "vitest";
import { env } from "cloudflare:workers";
import { applyD1Migrations, reset } from "cloudflare:test";
import {
  listMonitoringAlertEvents,
  listMonitoringAlertStates,
  persistOperationalAlert,
  persistOperationalAlerts,
  pruneMonitoringAlertState,
} from "../src/monitoring/alert-state-store";
import type { OperationalAlert } from "../src/monitoring/alert-policy";

const active: OperationalAlert = {
  key: "COLLECTOR_STALE:taoyuan-fire",
  dedupeKey: "COLLECTOR_STALE:taoyuan-fire",
  kind: "COLLECTOR_STALE",
  state: "ACTIVE",
  severity: "CRITICAL",
  level: "CRITICAL",
  sourceId: "taoyuan-fire",
  outage: true,
  qualityWarning: false,
  summary: "Taoyuan collector is stale.",
  observedAt: "2026-10-13T00:00:00.000Z",
  reasons: ["STALE_SOURCE"],
  suppressed: false,
  deduplicated: false,
};

function at(alert: OperationalAlert, observedAt: string, patch: Partial<OperationalAlert> = {}): OperationalAlert {
  return { ...alert, ...patch, observedAt };
}

beforeEach(async () => {
  await reset();
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
});

describe("monitoring alert state store", () => {
  it("creates isolated tables through the latest migration", async () => {
    const tables = await env.DB.prepare(`
      SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'monitoring_alert_%'
    `).all<{ name: string }>();
    expect(tables.results.map((row) => row.name)).toEqual(expect.arrayContaining([
      "monitoring_alert_state", "monitoring_alert_events",
    ]));
  });

  it("upgrades from the previous migration without touching production tables", async () => {
    await reset();
    const previous = env.TEST_MIGRATIONS.slice(0, -1);
    const latest = env.TEST_MIGRATIONS.at(-1);
    if (!latest) throw new Error("latest migration missing");
    await applyD1Migrations(env.DB, previous);
    await env.DB.prepare("INSERT INTO cases (id, source_key, accepted_at, case_class, dispatch_units_json, normalized_status, first_seen_at, last_seen_at, created_at, updated_at) VALUES ('case-keep', 'key-keep', ?, '火災', '[]', 'UNKNOWN', ?, ?, ?, ?)")
      .bind(active.observedAt, active.observedAt, active.observedAt, active.observedAt, active.observedAt).run();
    await applyD1Migrations(env.DB, [latest]);
    expect(await env.DB.prepare("SELECT id FROM cases WHERE id = 'case-keep'").first()).toEqual({ id: "case-keep" });
    expect(await env.DB.prepare("SELECT COUNT(*) AS count FROM monitoring_alert_state").first()).toMatchObject({ count: 0 });
    expect(await env.DB.prepare("SELECT COUNT(*) AS count FROM identity_collision_telemetry").first()).toMatchObject({ count: 0 });
    expect(await env.DB.prepare("SELECT COUNT(*) AS count FROM ops_alert_delivery_outbox").first()).toMatchObject({ count: 0 });
  });

  it("is idempotent across retries with one event and one occurrence", async () => {
    const first = await persistOperationalAlert(env.DB, active);
    const second = await persistOperationalAlert(env.DB, active);
    expect(first.eventInserted).toBe(true);
    expect(second.eventInserted).toBe(false);
    expect(second.state.occurrence_count).toBe(1);
    expect(await listMonitoringAlertEvents(env.DB, active.dedupeKey)).toHaveLength(1);
  });

  it("records repeated observations, recovery, and reactivation", async () => {
    await persistOperationalAlert(env.DB, active);
    const repeated = await persistOperationalAlert(env.DB, at(active, "2026-10-13T00:05:00.000Z"));
    expect(repeated.state.occurrence_count).toBe(2);
    const recovered = await persistOperationalAlert(env.DB, at(active, "2026-10-13T00:10:00.000Z", {
      state: "RECOVERED", severity: "RECOVERED", level: "RECOVERED", outage: true,
      summary: "Taoyuan collector recovered.", reasons: ["RECOVERY"],
    }));
    expect(recovered.state.state).toBe("RECOVERED");
    expect(recovered.state.recovery_at).toBe("2026-10-13T00:10:00.000Z");
    const reactivated = await persistOperationalAlert(env.DB, at(active, "2026-10-13T00:20:00.000Z"));
    expect(reactivated.state.state).toBe("ACTIVE");
    expect(reactivated.state.first_seen_at).toBe("2026-10-13T00:20:00.000Z");
    expect(reactivated.state.recovery_at).toBeNull();
    expect(await listMonitoringAlertEvents(env.DB, active.dedupeKey)).toHaveLength(4);
  });

  it("does not let an older overlapping evaluation overwrite newer state", async () => {
    await persistOperationalAlert(env.DB, at(active, "2026-10-13T00:20:00.000Z"));
    const olderRecovery = at(active, "2026-10-13T00:10:00.000Z", {
      state: "RECOVERED", severity: "RECOVERED", level: "RECOVERED",
      summary: "older recovery", reasons: ["RECOVERY"],
    });
    await persistOperationalAlert(env.DB, olderRecovery);
    const state = await listMonitoringAlertStates(env.DB);
    expect(state[0]).toMatchObject({
      state: "ACTIVE",
      last_observed_at: "2026-10-13T00:20:00.000Z",
      summary: active.summary,
      recovery_at: null,
    });
  });

  it("persists suppressed and deduplicated policy output without notification eligibility", async () => {
    const result = await persistOperationalAlert(env.DB, at(active, active.observedAt, {
      suppressed: true, deduplicated: false,
    }));
    expect(result.notificationEligible).toBe(false);
    expect(result.state.last_notification_eligible).toBe(0);
    expect(result.state.last_notification_at).toBeNull();
    expect(await listMonitoringAlertEvents(env.DB, active.dedupeKey)).toHaveLength(0);

    const deduplicated = await persistOperationalAlert(env.DB, at(active, "2026-10-13T00:01:00.000Z", {
      suppressed: false, deduplicated: true,
    }));
    expect(deduplicated.eventInserted).toBe(false);
    expect(deduplicated.state.occurrence_count).toBe(2);
    expect(await listMonitoringAlertEvents(env.DB, active.dedupeKey)).toHaveLength(0);
  });

  it("supports a batch and bounded listing", async () => {
    const second = { ...active, key: "PI_DISK:pi", dedupeKey: "PI_DISK:pi", kind: "PI_DISK" as const,
      sourceId: "pi", severity: "WARNING" as const, level: "WARNING" as const, outage: false,
      summary: "Pi disk is low.", reasons: ["PI_DISK_WARNING"] };
    const rows = await persistOperationalAlerts(env.DB, [active, second]);
    expect(rows).toHaveLength(2);
    expect(await listMonitoringAlertStates(env.DB, { limit: 1 })).toHaveLength(1);
  });

  it("prunes old history and recovered state but keeps active state", async () => {
    await persistOperationalAlert(env.DB, at(active, "2026-09-01T00:00:00.000Z"));
    await persistOperationalAlert(env.DB, at(active, "2026-09-02T00:00:00.000Z", {
      state: "RECOVERED", severity: "RECOVERED", level: "RECOVERED", summary: "recovered", reasons: ["RECOVERY"],
    }));
    const other = { ...active, dedupeKey: "TIMER_INACTIVE:collector", key: "TIMER_INACTIVE:collector",
      kind: "TIMER_INACTIVE" as const, sourceId: "collector", observedAt: "2026-09-01T00:00:00.000Z" };
    await persistOperationalAlert(env.DB, other);
    const pruned = await pruneMonitoringAlertState(env.DB, "2026-10-13T00:00:00.000Z", 30);
    expect(pruned.eventsDeleted).toBe(3);
    expect(pruned.statesDeleted).toBe(1);
    expect(await listMonitoringAlertStates(env.DB)).toHaveLength(1);
    expect((await listMonitoringAlertStates(env.DB))[0]?.state).toBe("ACTIVE");
  });
});
