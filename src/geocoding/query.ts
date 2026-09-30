import type { AppConfig } from "../config";
import { publicLocation } from "../api/location";

export interface GeocodableCase {
  location_raw: string | null;
  location_normalized: string | null;
  district: string | null;
}

export interface GeocodeQueryPlan {
  primary: string | null;
  fallback: string | null;
}

export function geocodeQueryForCase(row: GeocodableCase, config: AppConfig): string | null {
  const location = publicLocation(
    row.location_raw,
    row.location_normalized,
    row.district,
    config.publicLocationPrecision,
  );
  return location ? `${config.source.municipality} ${location}` : null;
}

/**
 * Returns the public-location query first and an explicitly less precise
 * district query second. The fallback lets the map keep complete coverage
 * without presenting an invented road coordinate when Nominatim has no match.
 */
export function geocodeQueryPlanForCase(row: GeocodableCase, config: AppConfig): GeocodeQueryPlan {
  const primary = geocodeQueryForCase(row, config);
  const district = row.district?.trim();
  const fallback = district ? `${config.source.municipality} ${district}` : null;
  return {
    primary,
    fallback: fallback && fallback !== primary ? fallback : null,
  };
}
