import type { NormalizedStatus } from "../cases/status";

export interface RawCaseObservation {
  acceptedAtRaw: string;
  caseClassRaw: string;
  caseTypeRaw: string;
  locationRaw: string;
  dispatchUnitsRaw: string;
  rawStatus: string;
  sourceCaseId: string | null;
}

export interface CaseObservation {
  acceptedAt: string;
  caseClass: string;
  caseType: string | null;
  district: string | null;
  locationRaw: string;
  locationNormalized: string;
  dispatchUnits: string[];
  rawStatus: string;
  normalizedStatus: NormalizedStatus;
  sourceCaseId: string | null;
}

export interface ParsedCaselistPage {
  observations: RawCaseObservation[];
  headers: string[];
  paginationUrls: string[];
  pageCount: number;
  sourceLastModifiedRaw: string | null;
}
