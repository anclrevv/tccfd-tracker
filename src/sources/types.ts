import type { CaseObservation, ParsedCaselistPage, RawCaseObservation } from "../crawler/types";

export type SourceAvailability = "available" | "limited" | "unavailable" | "unverified";
export type CoverageValue = boolean | "unknown";
export type SourceLifecycle = "DISABLED" | "SHADOW" | "PUBLIC";
export type SourceTransport = "DIRECT" | "COLLECTOR";
export type SourceIdentityMode = "TRACKED" | "LIVE_UNRESOLVED";

export interface SourceDefinition {
  id: string;
  jurisdictionCode: string;
  municipality: string;
  displayName: string;
  attribution: string;
  sourceUrl: string;
  /** Exact transport target; defaults to sourceUrl when the public page is itself the feed. */
  fetchUrl: string;
  /** Bounded source-specific MIME allowlist shared by DIRECT and Collector transports. */
  allowedContentTypes: readonly string[];
  enabled: boolean;
  availability: SourceAvailability;
  coverage: { fire: CoverageValue; ems: CoverageValue; rescue: CoverageValue };
  adapterId: string;
  identityMode: SourceIdentityMode;
  /** Future Collector cutover is allowed, but is never implicit. */
  collectorEligible: boolean;
  transport: SourceTransport;
  timeZone: "Asia/Taipei";
  lastVerified: string | null;
  crawl: {
    intervalMinutes: number;
    offsetMinutes: number;
    maxPages: number;
    timeoutMs: number;
    maxResponseBytes: number;
  };
  map: { center: readonly [number, number]; zoom: number };
  geocoding: {
    enabled: boolean;
    countryCode: "tw";
    viewbox: string;
    latitudeRange: readonly [number, number];
    longitudeRange: readonly [number, number];
  };
  notes?: string;
}

export interface SourceFetchResult {
  observations: RawCaseObservation[];
  pageCount: number;
  sourcePageCount: number;
  listingComplete: boolean;
  httpStatus: number;
  sourceLastModifiedRaw: string | null;
  responseLastModified: string | null;
  contentType: string | null;
  etag: string | null;
  responseBytes: number;
  headers: string[];
  paginationUrls: string[];
}

export interface SourceAdapter {
  id: string;
  parserVersion: string;
  fetch(source: SourceDefinition): Promise<SourceFetchResult>;
  parse?(body: string, source: SourceDefinition): ParsedCaselistPage;
  normalize(raw: RawCaseObservation, source: SourceDefinition): CaseObservation;
  /** Optional source-specific identity gate. It runs before reconciliation. */
  validateIdentity?(observations: readonly CaseObservation[], source: SourceDefinition): void;
}
