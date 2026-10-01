import type { CaseObservation, RawCaseObservation } from "./types";
import type { NormalizedStatus } from "../cases/status";
import { DEFAULT_SOURCE_ID, sourceDefinition, type SourceDefinition } from "../sources/registry";

const STATUS_MAP: Readonly<Record<string, NormalizedStatus>> = {
  已出動: "DISPATCHED",
  已到達: "ARRIVED_SCENE",
  送醫中: "TRANSPORTING",
  已離院: "LEFT_HOSPITAL",
  返隊中: "RETURNING",
  已返隊: "RETURNED",
  已派遣: "DISPATCHED",
  已出勤: "DISPATCHED",
  到達現場: "ARRIVED_SCENE",
  送往醫院: "TRANSPORTING",
  已歸隊: "RETURNED",
};

export function normalizeWhitespace(value: string): string {
  return value.normalize("NFKC").replace(/[\s\u00a0\u3000]+/gu, " ").trim();
}

export function normalizeAcceptedAt(value: string): string {
  const normalized = normalizeWhitespace(value);
  const match = /^(\d{4})[/-](\d{2})[/-](\d{2}) (\d{2}):(\d{2}):(\d{2})$/u.exec(normalized);
  if (!match) {
    throw new Error(`Invalid accepted time: ${normalized}`);
  }

  const parts = match.slice(1).map(Number);
  const [year, month, day, hour, minute, second] = parts;
  if (
    year === undefined || month === undefined || day === undefined || hour === undefined ||
    minute === undefined || second === undefined || month < 1 || month > 12 || day < 1 ||
    day > 31 || hour > 23 || minute > 59 || second > 59
  ) {
    throw new Error(`Invalid accepted time: ${normalized}`);
  }

  // Asia/Taipei is UTC+08:00 and does not currently observe daylight saving time.
  const utcMillis = Date.UTC(year, month - 1, day, hour - 8, minute, second);
  const date = new Date(utcMillis);
  const taipeiCheck = new Date(utcMillis + 8 * 60 * 60 * 1000);
  if (
    taipeiCheck.getUTCFullYear() !== year || taipeiCheck.getUTCMonth() !== month - 1 ||
    taipeiCheck.getUTCDate() !== day || taipeiCheck.getUTCHours() !== hour ||
    taipeiCheck.getUTCMinutes() !== minute || taipeiCheck.getUTCSeconds() !== second
  ) {
    throw new Error(`Invalid accepted time: ${normalized}`);
  }
  return date.toISOString();
}

function municipalityAliases(municipality: string): string[] {
  return [...new Set([municipality, municipality.replace(/^臺/u, "台"), municipality.replace(/^台/u, "臺")])];
}

export function normalizeLocation(
  value: string,
  source: SourceDefinition = sourceDefinition(DEFAULT_SOURCE_ID),
): string {
  let normalized = normalizeWhitespace(value);
  for (const prefix of municipalityAliases(source.municipality)) {
    if (normalized.startsWith(prefix)) {
      normalized = normalized.slice(prefix.length).trim();
      break;
    }
  }
  return normalized;
}

export function normalizeUnits(value: string): string[] {
  const seen = new Set<string>();
  const units: string[] = [];
  const separated = normalizeWhitespace(value)
    .replaceAll("，", ",")
    .replaceAll("、", ",")
    .replaceAll("；", ";");
  for (const part of separated.split(/[;,]+/u)) {
    const unit = normalizeWhitespace(part);
    if (unit && !seen.has(unit)) {
      seen.add(unit);
      units.push(unit);
    }
  }
  return units;
}

export function normalizeStatus(value: string, _source?: SourceDefinition): NormalizedStatus {
  return STATUS_MAP[normalizeWhitespace(value)] ?? "UNKNOWN";
}

export function extractDistrict(locationNormalized: string): string | null {
  const match = /^([^\d\s,，、;；\[\]]{1,6}(?:區|鄉|鎮|市))/u.exec(locationNormalized);
  return match?.[1] ?? null;
}

export function normalizeObservation(
  raw: RawCaseObservation,
  source: SourceDefinition = sourceDefinition(DEFAULT_SOURCE_ID),
): CaseObservation {
  const locationNormalized = normalizeLocation(raw.locationRaw, source);
  const rawStatus = normalizeWhitespace(raw.rawStatus);
  return {
    acceptedAt: normalizeAcceptedAt(raw.acceptedAtRaw),
    caseClass: normalizeWhitespace(raw.caseClassRaw),
    caseType: normalizeWhitespace(raw.caseTypeRaw) || null,
    district: extractDistrict(locationNormalized),
    locationRaw: normalizeWhitespace(raw.locationRaw),
    locationNormalized,
    dispatchUnits: normalizeUnits(raw.dispatchUnitsRaw),
    rawStatus,
    normalizedStatus: normalizeStatus(rawStatus, source),
    sourceCaseId: raw.sourceCaseId,
  };
}
