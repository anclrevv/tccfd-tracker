import type { AppConfig } from "../config";
import { registeredSources } from "../sources/registry";
import { API_ATTRIBUTION, jsonResponse } from "./common";

export function apiMetadata(config: AppConfig): Response {
  return jsonResponse({
    data: {
      scope: "single_source",
      active_source: {
        id: config.source.id,
        jurisdiction_code: config.source.jurisdictionCode,
        municipality: config.source.municipality,
        display_name: config.source.displayName,
        time_zone: config.source.timeZone,
      },
      map: {
        center: config.source.map.center,
        zoom: config.source.map.zoom,
      },
      registered_sources: registeredSources().map((source) => ({
        id: source.id,
        jurisdiction_code: source.jurisdictionCode,
        municipality: source.municipality,
      })),
      nationwide_expansion: {
        source_scoping_ready: true,
        additional_sources_enabled: false,
        note: "各縣市來源仍須逐一驗證授權、DOM、欄位語意、identity 與更新頻率後才能啟用。",
      },
    },
    meta: API_ATTRIBUTION,
  }, 200, "public, max-age=3600");
}
