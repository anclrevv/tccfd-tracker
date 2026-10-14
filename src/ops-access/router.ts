/** Server-side-only operations routes. Disabled or incomplete Access config is
 * deliberately indistinguishable from a missing route. */
import { renderOperationsMonitoringPage } from "../dashboard/operations-ui";
import { createProtectedOperationsApi, createProtectedOperationsHeartbeat } from "./runtime";

type OpsEnv = {
  OPS_ACCESS_ENABLED?: string;
  OPS_ACCESS_ISSUER?: string;
  OPS_ACCESS_AUDIENCE?: string;
};

interface MonitoringSummary {
  latestRunAt: string | null;
  activeAlerts: number;
  telemetrySnapshots: number;
}

function enabled(env: OpsEnv): boolean {
  return env.OPS_ACCESS_ENABLED === "true" && !!env.OPS_ACCESS_ISSUER && !!env.OPS_ACCESS_AUDIENCE;
}

async function summary(db: D1Database): Promise<MonitoringSummary> {
  const [run, alerts, telemetry] = await Promise.all([
    db.prepare("SELECT finished_at FROM monitoring_runs WHERE status = 'COMPLETED' ORDER BY id DESC LIMIT 1").first<{ finished_at: string | null }>(),
    db.prepare("SELECT COUNT(*) AS count FROM monitoring_alert_state WHERE state = 'ACTIVE'").first<{ count: number }>(),
    db.prepare("SELECT COUNT(*) AS count FROM identity_collision_telemetry").first<{ count: number }>(),
  ]);
  return { latestRunAt: run?.finished_at ?? null, activeAlerts: alerts?.count ?? 0, telemetrySnapshots: telemetry?.count ?? 0 };
}

function routeOptions(env: OpsEnv) {
  return {
    enabled: enabled(env),
    ...(env.OPS_ACCESS_ISSUER ? { issuer: env.OPS_ACCESS_ISSUER } : {}),
    ...(env.OPS_ACCESS_AUDIENCE ? { audience: env.OPS_ACCESS_AUDIENCE } : {}),
  };
}

/** Route only explicitly reserved operations paths; every response is Access protected. */
export async function routeOperationsMonitoring(request: Request, db: D1Database, env: OpsEnv): Promise<Response | null> {
  const pathname = new URL(request.url).pathname;
  if (!pathname.startsWith("/ops/monitoring")) return null;
  const options = routeOptions(env);
  if (pathname === "/ops/monitoring") {
    return createProtectedOperationsApi({
      ...options,
      handler: async () => new Response(renderOperationsMonitoringPage({ title: "Operations Monitoring" }), {
        headers: { "content-type": "text/html; charset=utf-8" },
      }),
    })(request);
  }
  if (pathname === "/ops/monitoring/api/summary") {
    return createProtectedOperationsApi({
      ...options,
      handler: async () => Response.json(await summary(db)),
    })(request);
  }
  if (pathname === "/ops/monitoring/heartbeat") {
    return createProtectedOperationsHeartbeat({
      ...options,
      probe: async () => {
        const current = await summary(db);
        const age = current.latestRunAt ? Date.now() - Date.parse(current.latestRunAt) : Number.POSITIVE_INFINITY;
        return { healthy: Number.isFinite(age) && age <= 5 * 60_000, stale: !Number.isFinite(age) || age > 5 * 60_000 };
      },
    })(request);
  }
  return new Response(JSON.stringify({ error: "not_found" }), { status: 404, headers: { "content-type": "application/json", "cache-control": "no-store" } });
}
