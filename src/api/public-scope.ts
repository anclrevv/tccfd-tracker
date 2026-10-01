import type { AppConfig } from "../config";
import { registeredSources, sourceByJurisdiction } from "../sources/registry";
import { errorResponse } from "./common";

export interface PublicScope {
  sourceId: string | null;
  jurisdiction: string | null;
  nationwide: boolean;
}

/**
 * Every public query is constrained to this predicate, even when the caller
 * supplies a source or jurisdiction filter. Shadow data therefore cannot be
 * reached by changing a query parameter or guessing a case ID.
 */
export function publicSourceSql(config: Pick<AppConfig, "publicSourceIds">, alias = ""): { sql: string; bindings: string[] } {
  const prefix = alias ? `${alias}.` : "";
  const placeholders = config.publicSourceIds.map(() => "?").join(", ");
  return { sql: `${prefix}source_id IN (${placeholders})`, bindings: [...config.publicSourceIds] };
}

export function parsePublicScope(request: Request, config: Pick<AppConfig, "publicSourceIds">): PublicScope | Response {
  const params = new URL(request.url).searchParams;
  const sourceId = params.get("source_id");
  const jurisdiction = params.get("jurisdiction");
  const registered = registeredSources();
  if (sourceId && !registered.some((source) => source.id === sourceId)) {
    return errorResponse(400, "INVALID_SOURCE", "source_id is not registered");
  }
  if (jurisdiction && !registered.some((source) => source.jurisdictionCode === jurisdiction)) {
    return errorResponse(400, "INVALID_JURISDICTION", "jurisdiction is not registered");
  }
  if (sourceId && !config.publicSourceIds.includes(sourceId)) {
    return errorResponse(404, "SOURCE_NOT_PUBLIC", "The requested source is not publicly available");
  }
  if (jurisdiction) {
    const source = sourceByJurisdiction(jurisdiction);
    if (source && !config.publicSourceIds.includes(source.id)) {
      return errorResponse(404, "SOURCE_NOT_PUBLIC", "The requested source is not publicly available");
    }
  }
  return { sourceId, jurisdiction, nationwide: !sourceId && !jurisdiction };
}
