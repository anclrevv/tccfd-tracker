import { sourceDefinition, type SourceDefinition } from "./sources/registry";
import { hasSourceAdapter } from "./sources/adapters";
import { isAllowedPenghuHttp } from "./sources/transport-policy";

export type TelegramUpdateMode = "edit_only" | "important_events" | "all_events";
export type PublicLocationPrecision = "FULL" | "ROAD" | "DISTRICT";

export const OUTBOX_BATCH_SIZE = 20;
export const OUTBOX_LEASE_SECONDS = 60;
export const OUTBOX_MAX_BATCH_SIZE = 100;
export const TELEGRAM_TIMEOUT_MS = 10_000;
export const RECONCILE_MAX_STATEMENTS = 2_000;
export const D1_BIND_CHUNK_SIZE = 80;
// Each coordinate predicate binds (source_id, query). Keep this below SQLite/D1
// variable limits when a page requests many cases and each case has a fallback.
export const D1_COORDINATE_QUERY_CHUNK_SIZE = 40;
export const HEALTH_PENDING_OUTBOX_WARN_THRESHOLD = 100;
export const TELEGRAM_BACKOFF_BASE_SECONDS = 30;
export const TELEGRAM_BACKOFF_MAX_SECONDS = 1_800;
export const GEOCODE_BATCH_SIZE = 5;
export const GEOCODE_TIMEOUT_MS = 8_000;
export const GEOCODE_MAX_RESPONSE_BYTES = 65_536;
export const GEOCODE_MAX_ATTEMPTS = 4;
export const GEOCODE_MIN_INTERVAL_MS = 1_100;
export const GEOCODE_LEASE_SECONDS = 30;
export const GEOCODE_RETRY_BASE_SECONDS = 60;
export const CRAWLER_LEASE_RENEW_THRESHOLD_SECONDS = 30;
export const DEFAULT_MAX_SOURCES_PER_INVOCATION = 3;

export interface AppConfig {
  environment: string;
  /** Ingest sources. `sources` remains an alias for existing crawler code. */
  sources: readonly SourceDefinition[];
  ingestSources: readonly SourceDefinition[];
  publicSources: readonly SourceDefinition[];
  ingestSourceIds: readonly string[];
  publicSourceIds: readonly string[];
  collectorEnabled: boolean;
  collectorSourceIds: readonly string[];
  maxSourcesPerInvocation: number;
  crawlMaxPages: number;
  crawlTimeoutMs: number;
  crawlMaxHtmlBytes: number;
  missingThreshold: number;
  telegramEnabled: boolean;
  telegramUpdateMode: TelegramUpdateMode;
  telegramMaxAttempts: number;
  publicLocationPrecision: PublicLocationPrecision;
  healthMaxCrawlAgeMinutes: number;
  crawlerLeaseSeconds: number;
  /** Aggregate-only diagnostics; never changes reconciliation. */
  identityTelemetryEnabled: boolean;
  /** Allows monitoring to be isolated without disabling source ingestion. */
  monitoringEvaluationEnabled: boolean;
  /** Separate from incident Telegram delivery and off by default. */
  opsTelegramEnabled: boolean;
  opsTelegramChannelId: string | null;
  /** Public map-only resource overlay. Never changes incident ingestion. */
  nwtResourceMapEnabled: boolean;
}

// Wrangler generates literal types for local vars. Runtime deployments and
// tests may select different allowlists without redefining platform bindings.
type RuntimeConfigEnv = Omit<Env, "ENVIRONMENT" | "INGEST_SOURCE_IDS" | "PUBLIC_SOURCE_IDS" | "COLLECTOR_ENABLED" | "COLLECTOR_SOURCE_IDS"> & {
  ENVIRONMENT: string;
  INGEST_SOURCE_IDS?: string;
  PUBLIC_SOURCE_IDS?: string;
  COLLECTOR_ENABLED?: string;
  COLLECTOR_SOURCE_IDS?: string;
  IDENTITY_TELEMETRY_ENABLED?: string;
  MONITORING_EVALUATION_ENABLED?: string;
  OPS_TELEGRAM_ENABLED?: string;
  OPS_TELEGRAM_CHANNEL_ID?: string;
  NWT_RESOURCE_MAP_ENABLED?: string;
};

function booleanSetting(name: string, value: string): boolean {
  if (value === "true") return true;
  if (value === "false") return false;
  throw new Error(`${name} must be true or false`);
}

function integerSetting(name: string, value: string, minimum: number, maximum: number): number {
  const parsed = /^\d+$/u.test(value) ? Number(value) : Number.NaN;
  if (!Number.isInteger(parsed) || parsed < minimum || parsed > maximum) {
    throw new Error(`${name} must be an integer from ${minimum} to ${maximum}`);
  }
  return parsed;
}

function enumSetting<T extends string>(name: string, value: string, allowed: readonly T[]): T {
  if (!allowed.includes(value as T)) {
    throw new Error(`${name} must be one of: ${allowed.join(", ")}`);
  }
  return value as T;
}

function optionalChannelSetting(value: string | undefined): string | null {
  if (value === undefined || value.trim() === "") return null;
  const channel = value.trim();
  if (!/^-?\d{5,20}$/u.test(channel)) throw new Error("OPS_TELEGRAM_CHANNEL_ID must be a numeric Telegram channel id");
  return channel;
}

export function getConfig(env: RuntimeConfigEnv): AppConfig {
  // INGEST_SOURCE_IDS is the explicit runtime allowlist. ENABLED_SOURCE_IDS is
  // accepted only as a backwards-compatible alias for older deployments; it
  // never falls back to every registry source.
  const legacyEnv = env as Env & { ENABLED_SOURCE_IDS?: string };
  const ingestRaw = env.INGEST_SOURCE_IDS ?? legacyEnv.ENABLED_SOURCE_IDS ?? "";
  const configuredIds = ingestRaw
    .split(",").map((value) => value.trim()).filter(Boolean);
  if (configuredIds.length === 0) throw new Error("INGEST_SOURCE_IDS must contain at least one source");
  if (env.INGEST_SOURCE_IDS && legacyEnv.ENABLED_SOURCE_IDS && env.INGEST_SOURCE_IDS !== legacyEnv.ENABLED_SOURCE_IDS) {
    throw new Error("INGEST_SOURCE_IDS and ENABLED_SOURCE_IDS must match when both are provided");
  }
  const ingestSourceIds = [...new Set(configuredIds)];
  const ingestSources = ingestSourceIds.map((id) => sourceDefinition(id));
  for (const source of ingestSources) {
    if (!source.enabled) throw new Error(`Source is not enabled in the registry: ${source.id}`);
    if (source.availability === "unavailable" || source.adapterId === "none") {
      throw new Error(`Unavailable source cannot be scheduled: ${source.id}`);
    }
    if (!hasSourceAdapter(source)) throw new Error(`Source adapter is not implemented: ${source.id}`);
    if (new URL(source.sourceUrl).protocol !== "https:" && !isAllowedPenghuHttp(source.id, source.sourceUrl)) throw new Error(`Source URL must use HTTPS: ${source.id}`);
  }
  const publicRaw = env.PUBLIC_SOURCE_IDS ?? (env.INGEST_SOURCE_IDS ? "" : (legacyEnv.ENABLED_SOURCE_IDS ?? ""));
  const collectorOnlyStaging = env.ENVIRONMENT === "collector-staging" && publicRaw === "none";
  const publicSourceIds = collectorOnlyStaging ? [] : [...new Set(publicRaw.split(",").map((value) => value.trim()).filter(Boolean))];
  if (publicSourceIds.length === 0 && !collectorOnlyStaging) throw new Error("PUBLIC_SOURCE_IDS must contain at least one source");
  const ingestIdSet = new Set(ingestSourceIds);
  for (const id of publicSourceIds) {
    sourceDefinition(id);
    if (!ingestIdSet.has(id)) throw new Error(`PUBLIC_SOURCE_IDS must be a subset of INGEST_SOURCE_IDS: ${id}`);
  }
  const publicSources = publicSourceIds.map((id) => sourceDefinition(id));
  const collectorEnabled = booleanSetting("COLLECTOR_ENABLED", env.COLLECTOR_ENABLED ?? "false");
  const collectorSourceIds = [...new Set((env.COLLECTOR_SOURCE_IDS ?? "")
    .split(",").map((value) => value.trim()).filter(Boolean))];
  if (!collectorEnabled && collectorSourceIds.length) {
    throw new Error("COLLECTOR_SOURCE_IDS requires COLLECTOR_ENABLED=true");
  }
  for (const id of collectorSourceIds) {
    const source = sourceDefinition(id);
    if (!ingestIdSet.has(id)) throw new Error(`Collector source is not ingest-enabled: ${id}`);
    if (!source.collectorEligible) throw new Error(`Source is not collector-capable: ${id}`);
  }
  const telegramUpdateMode = enumSetting(
    "TELEGRAM_UPDATE_MODE",
    env.TELEGRAM_UPDATE_MODE,
    ["edit_only", "important_events", "all_events"] as const,
  );
  if (telegramUpdateMode !== "edit_only") {
    throw new Error(`TELEGRAM_UPDATE_MODE=${telegramUpdateMode} is reserved but not implemented in v1`);
  }
  return {
    environment: env.ENVIRONMENT,
    sources: ingestSources,
    ingestSources,
    publicSources,
    ingestSourceIds,
    publicSourceIds,
    collectorEnabled,
    collectorSourceIds,
    maxSourcesPerInvocation: integerSetting(
      "MAX_SOURCES_PER_INVOCATION",
      env.MAX_SOURCES_PER_INVOCATION || String(DEFAULT_MAX_SOURCES_PER_INVOCATION),
      1,
      10,
    ),
    crawlMaxPages: integerSetting("CRAWL_MAX_PAGES", env.CRAWL_MAX_PAGES, 1, 20),
    crawlTimeoutMs: integerSetting("CRAWL_TIMEOUT_MS", env.CRAWL_TIMEOUT_MS, 1_000, 60_000),
    crawlMaxHtmlBytes: integerSetting("CRAWL_MAX_HTML_BYTES", env.CRAWL_MAX_HTML_BYTES, 16_384, 5_242_880),
    missingThreshold: integerSetting("MISSING_THRESHOLD", env.MISSING_THRESHOLD, 2, 20),
    telegramEnabled: booleanSetting("TELEGRAM_ENABLED", env.TELEGRAM_ENABLED),
    telegramUpdateMode,
    telegramMaxAttempts: integerSetting("TELEGRAM_MAX_ATTEMPTS", env.TELEGRAM_MAX_ATTEMPTS, 1, 10),
    publicLocationPrecision: enumSetting(
      "PUBLIC_LOCATION_PRECISION",
      env.PUBLIC_LOCATION_PRECISION,
      ["FULL", "ROAD", "DISTRICT"] as const,
    ),
    healthMaxCrawlAgeMinutes: integerSetting(
      "HEALTH_MAX_CRAWL_AGE_MINUTES",
      env.HEALTH_MAX_CRAWL_AGE_MINUTES,
      2,
      120,
    ),
    crawlerLeaseSeconds: integerSetting("CRAWLER_LEASE_SECONDS", env.CRAWLER_LEASE_SECONDS, 30, 600),
    identityTelemetryEnabled: booleanSetting("IDENTITY_TELEMETRY_ENABLED", env.IDENTITY_TELEMETRY_ENABLED ?? "false"),
    monitoringEvaluationEnabled: booleanSetting("MONITORING_EVALUATION_ENABLED", env.MONITORING_EVALUATION_ENABLED ?? "true"),
    opsTelegramEnabled: booleanSetting("OPS_TELEGRAM_ENABLED", env.OPS_TELEGRAM_ENABLED ?? "false"),
    opsTelegramChannelId: optionalChannelSetting(env.OPS_TELEGRAM_CHANNEL_ID),
    nwtResourceMapEnabled: booleanSetting("NWT_RESOURCE_MAP_ENABLED", env.NWT_RESOURCE_MAP_ENABLED ?? "false"),
  };
}
