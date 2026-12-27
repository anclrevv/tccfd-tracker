import { routeApi } from "./api/router";
import { routeCollector } from "./collector/ingest";
import { collectNwtIfDue } from "./resources/new-taipei-schedule";
import { routeNwtResourceIngest } from "./resources/new-taipei-ingest";
import { getConfig } from "./config";
import { SourceFetchError } from "./crawler/fetch";
import { runCrawler } from "./crawler/run";
import { routeDashboard } from "./dashboard/page";
import { routeOperationsMonitoring } from "./ops-access/router";
import { routeArchiveAccess } from "./archive-access/router";
import { processBackgroundGeocoding } from "./geocoding/background";
import { processNotificationOutbox } from "./telegram/outbox";
import { runScheduledMonitoringSafely } from "./monitoring/runtime";
import { sourceAdapter } from "./sources/adapters";
import { scheduledSources, shouldRunBackgroundGeocoding } from "./sources/scheduler";

function safeLogError(error: unknown, secret?: string): string {
  let message = error instanceof Error ? error.message : "Unknown error";
  if (secret) message = message.replaceAll(secret, "[REDACTED]");
  return message.replace(/bot\d+:[A-Za-z0-9_-]+/gu, "bot[REDACTED]").slice(0, 1_000);
}

async function scheduledRun(env: Env, scheduledTime = new Date()): Promise<ReturnType<typeof getConfig>> {
  const scheduledStartedAt = Date.now();
  const config = getConfig(env);
  let outboxError: unknown = null;
  let completed = 0;
  let failed = 0;
  const dueSources = scheduledSources(config, scheduledTime);
  for (const source of dueSources) {
    const sourceStartedAt = Date.now();
    try {
      const result = await runCrawler(env.DB, config, source, scheduledTime);
      if (result.outcome === "COMPLETED") completed += 1;
      console.log(JSON.stringify({
        event: "crawler_run", source_id: source.id, adapter_id: result.adapterId,
        outcome: result.outcome, run_id: result.runId, parser_version: result.parserVersion,
        duration_ms: result.durationMs, page_count: result.pageCount,
        source_page_count: result.sourcePageCount, listing_complete: result.listingComplete,
        row_count: result.rowCount, ems_count: result.emsCount,
        unknown_statuses: result.unknownStatusCount, new_cases: result.newCases,
        updated_cases: result.updatedCases, skipped_due_to_lease: result.skippedDueToLease,
      }));
    } catch (error) {
      failed += 1;
      console.error(JSON.stringify({
        event: "crawler_run", source_id: source.id, adapter_id: source.adapterId,
        outcome: "FAILED", run_id: null,
        parser_version: sourceAdapter(source).parserVersion,
        duration_ms: Math.max(0, Date.now() - sourceStartedAt),
        page_count: null, source_page_count: null, listing_complete: null,
        row_count: null, ems_count: null, new_cases: 0, updated_cases: 0,
        skipped_due_to_lease: false,
        error_type: error instanceof Error ? error.name : "UnknownError",
        error_kind: error instanceof SourceFetchError ? error.kind : null,
        error: safeLogError(error, env.TELEGRAM_BOT_TOKEN),
      }));
    }
  }
  console.log(JSON.stringify({
    event: "scheduled_sources", attempted: dueSources.length, completed, failed,
    configured: config.ingestSources.length, duration_ms: Math.max(0, Date.now() - scheduledStartedAt),
  }));

  if (shouldRunBackgroundGeocoding(completed, dueSources.length, scheduledTime)) {
    try {
      const result = await processBackgroundGeocoding(env.DB, config);
      console.log(JSON.stringify({ event: "background_geocoding", outcome: "COMPLETED", ...result }));
    } catch (error) {
      console.error(JSON.stringify({
        event: "background_geocoding",
        outcome: "FAILED",
        error_type: error instanceof Error ? error.name : "UnknownError",
        error: safeLogError(error),
      }));
    }
  }

  if (config.telegramEnabled && env.TELEGRAM_BOT_TOKEN && env.TELEGRAM_CHANNEL_ID) {
    try {
      const result = await processNotificationOutbox(env.DB, {
        botToken: env.TELEGRAM_BOT_TOKEN,
        channelId: env.TELEGRAM_CHANNEL_ID,
        maxAttempts: config.telegramMaxAttempts,
      });
      console.log(JSON.stringify({
        event: "notification_outbox",
        processed: result.processed,
        sent: result.sent,
        retried: result.retried,
        failed: result.failed,
        deferred: result.deferred,
        lease_lost: result.leaseLost,
      }));
    } catch (error) {
      outboxError = error;
      console.error(JSON.stringify({
        event: "notification_outbox",
        outcome: "FAILED",
        error_type: error instanceof Error ? error.name : "UnknownError",
        error: safeLogError(error, env.TELEGRAM_BOT_TOKEN),
      }));
    }
  } else if (!config.telegramEnabled) {
    console.log(JSON.stringify({ event: "notification_outbox", outcome: "SKIPPED", reason: "disabled" }));
  } else {
    const configurationError = new Error(
      "Telegram is enabled but TELEGRAM_BOT_TOKEN or TELEGRAM_CHANNEL_ID is missing",
    );
    outboxError = configurationError;
    console.error(JSON.stringify({
      event: "notification_outbox",
      outcome: "FAILED",
      error_type: "TelegramConfigurationError",
      error: configurationError.message,
    }));
  }

  if (outboxError) throw outboxError;
  return config;
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    try {
      const nwtResource = await routeNwtResourceIngest(request, env);
      if (nwtResource) return nwtResource;
      const collector = await routeCollector(request, env);
      if (collector) return collector;
      // A collector-only staging Worker has no public API, dashboard or health
      // route; operators inspect its isolated D1 through authenticated tools.
      if (String(env.ENVIRONMENT) === "collector-staging") {
        return Response.json({ error: "NOT_FOUND" }, { status: 404, headers: { "Cache-Control": "no-store" } });
      }
      const operations = await routeOperationsMonitoring(request, env.DB, env as Env & {
        OPS_ACCESS_ENABLED?: string; OPS_ACCESS_ISSUER?: string; OPS_ACCESS_AUDIENCE?: string;
      });
      if (operations) return operations;
      const archive = await routeArchiveAccess(request, env.DB, env);
      if (archive) return archive;
      const dashboard = routeDashboard(request);
      if (dashboard) return dashboard;
      return await routeApi(request, env.DB, getConfig(env));
    } catch (error) {
      console.error(JSON.stringify({
        message: "API request failed",
        path: new URL(request.url).pathname,
        error: safeLogError(error, env.TELEGRAM_BOT_TOKEN),
      }));
      return Response.json({ error: { code: "INTERNAL_ERROR", message: "Internal server error" } }, {
        status: 500,
        headers: { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" },
      });
    }
  },

  async scheduled(controller: ScheduledController, env: Env, ctx?: ExecutionContext): Promise<void> {
    const scheduledTime = Number.isFinite(controller.scheduledTime)
      ? new Date(controller.scheduledTime)
      : new Date();
    const resource = collectNwtIfDue(env, scheduledTime);
    if (ctx) ctx.waitUntil(resource);
    const config = await scheduledRun(env, scheduledTime);
    if (!ctx) await resource;
    // Monitoring has no official fetch or ingestion side effects. Keep it
    // after the authoritative crawl and make its fault boundary explicit.
    const opsEnv = env as Env & { OPS_TELEGRAM_BOT_TOKEN?: string };
    if (config.monitoringEvaluationEnabled) {
      const monitoring = runScheduledMonitoringSafely(env.DB, config, scheduledTime,
        opsEnv.OPS_TELEGRAM_BOT_TOKEN ? { opsTelegramBotToken: opsEnv.OPS_TELEGRAM_BOT_TOKEN } : {});
      if (ctx) ctx.waitUntil(monitoring);
      else await monitoring;
    }
  },
} satisfies ExportedHandler<Env>;
