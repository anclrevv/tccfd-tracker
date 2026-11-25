import { sourceDefinition } from "../../src/sources/registry.ts";
import { isAllowedPenghuHttp } from "../../src/sources/transport-policy.ts";

export const COLLECTOR_SOURCE_IDS = [
  "keelung-fire", "hsinchu-city-fire", "miaoli-fire", "yunlin-fire",
  "tainan-fire", "kaohsiung-fire", "yilan-fire", "chiayi-city-fire", "chiayi-county-fire",
  "taitung-fire", "taoyuan-fire", "taipei-fire", "penghu-fire",
] as const;
const COLLECTOR_IDS = new Set<string>(COLLECTOR_SOURCE_IDS);

export interface CollectorConfig {
  collectorId: string;
  secret: string | null;
  ingestBaseUrl: string | null;
  sourceIds: string[];
}

export function collectorSource(sourceId: string) {
  if (!COLLECTOR_IDS.has(sourceId)) throw new Error(`Source is not collector-allowlisted: ${sourceId}`);
  const source = sourceDefinition(sourceId);
  if (!source.collectorEligible || !source.enabled || (new URL(source.sourceUrl).protocol !== "https:" && !isAllowedPenghuHttp(source.id, source.sourceUrl))) {
    throw new Error(`Source is not collector-ready: ${sourceId}`);
  }
  return source;
}

export function readCollectorConfig(environment: NodeJS.ProcessEnv, dryRun: boolean,
  selectedSourceIds?: readonly string[]): CollectorConfig {
  const sourceIds = [...new Set(selectedSourceIds ?? (environment.SOURCE_IDS ?? "")
    .split(",").map((id) => id.trim()).filter(Boolean))];
  if (!sourceIds.length) throw new Error("SOURCE_IDS must contain at least one collector source");
  sourceIds.forEach(collectorSource);
  const collectorId = environment.COLLECTOR_ID ?? "";
  const secret = environment.COLLECTOR_SECRET ?? null;
  const ingestBaseUrl = environment.INGEST_BASE_URL ?? null;
  if (!dryRun) {
    if (!/^[a-zA-Z0-9_-]{3,80}$/u.test(collectorId)) throw new Error("COLLECTOR_ID is invalid");
    if (!secret || !/^[0-9a-f]{64,}$/iu.test(secret)) throw new Error("COLLECTOR_SECRET must be at least 256-bit hex");
    if (!ingestBaseUrl || new URL(ingestBaseUrl).protocol !== "https:") throw new Error("INGEST_BASE_URL must use HTTPS");
  }
  return { collectorId, secret, ingestBaseUrl, sourceIds };
}
