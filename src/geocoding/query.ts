import type { AppConfig } from "../config";
import { publicLocation } from "../api/location";
import { DEFAULT_SOURCE_ID, sourceDefinition, type SourceDefinition } from "../sources/registry";

export interface GeocodableCase {
  location_raw: string | null;
  location_normalized: string | null;
  district: string | null;
  source_id?: string;
}

export interface GeocodeQueryPlan {
  primary: string | null;
  fallback: string | null;
}

function rowSource(row: GeocodableCase, source?: SourceDefinition): SourceDefinition {
  return source ?? sourceDefinition(row.source_id ?? DEFAULT_SOURCE_ID);
}

function qualifyLocation(municipality: string, location: string): string {
  const aliases = new Set([municipality, municipality.replace(/^臺/u, "台"), municipality.replace(/^台/u, "臺")]);
  for (const alias of aliases) {
    if (location.startsWith(alias)) return `${municipality} ${location.slice(alias.length).trim()}`.trim();
  }
  return `${municipality} ${location}`;
}

export function geocodeQueryForCase(
  row: GeocodableCase,
  config: AppConfig,
  source?: SourceDefinition,
): string | null {
  const location = publicLocation(
    row.location_raw,
    row.location_normalized,
    row.district,
    config.publicLocationPrecision,
  );
  return location ? qualifyLocation(rowSource(row, source).municipality, location) : null;
}

/**
 * Returns the public-location query first and an explicitly less precise
 * district query second. The fallback lets the map keep complete coverage
 * without presenting an invented road coordinate when Nominatim has no match.
 */
export function geocodeQueryPlanForCase(
  row: GeocodableCase,
  config: AppConfig,
  source?: SourceDefinition,
): GeocodeQueryPlan {
  const profile = rowSource(row, source);
  const primary = geocodeQueryForCase(row, config, profile);
  const district = row.district?.trim();
  const fallback = district ? `${profile.municipality} ${district}` : null;
  return {
    primary,
    fallback: fallback && fallback !== primary ? fallback : null,
  };
}
