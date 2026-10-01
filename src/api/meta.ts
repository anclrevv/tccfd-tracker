import type { AppConfig } from "../config";
import { registeredSources, type SourceDefinition } from "../sources/registry";
import { hasSourceAdapter } from "../sources/adapters";
import { API_ATTRIBUTION, jsonResponse } from "./common";

function serializeSource(source: SourceDefinition, configured: ReadonlySet<string>): Record<string, unknown> {
  return {
    id: source.id,
    jurisdiction_code: source.jurisdictionCode,
    municipality: source.municipality,
    display_name: source.displayName,
    attribution: source.attribution,
    source_url: source.sourceUrl,
    enabled: source.enabled && configured.has(source.id) && hasSourceAdapter(source),
    availability: source.availability,
    coverage: source.coverage,
    adapter_id: source.adapterId,
    time_zone: source.timeZone,
    last_verified: source.lastVerified,
    crawl: { interval_minutes: source.crawl.intervalMinutes, offset_minutes: source.crawl.offsetMinutes },
    map: source.map,
    notes: source.notes ?? null,
  };
}

export function apiMetadata(config: AppConfig): Response {
  const configured = new Set(config.sources.map((source) => source.id));
  const sources = registeredSources().map((source) => serializeSource(source, configured));
  return jsonResponse({
    data: {
      scope: "nationwide_public_sources",
      map: { center: [23.75, 121.0], zoom: 7 },
      enabled_sources: config.sources.map((source) => source.id),
      registered_sources: sources,
      availability: Object.fromEntries(sources.map((source) => [source.jurisdiction_code, source.availability])),
      coverage_notice: "彙整各縣市目前公開可取得的消防／救護即時案件資訊；不代表完整涵蓋全台所有119案件。",
    },
    meta: API_ATTRIBUTION,
  }, 200, "public, max-age=3600");
}
