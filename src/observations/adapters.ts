import type { LiveObservation, LiveObservationCoordinate, LiveObservationSnapshot } from "./contracts";

export interface ObservationSnapshotOptions {
  observedAt?: string | Date;
  now?: string | Date;
  ttlSeconds?: number;
  sourceUrl?: string;
}

export interface ObservationSnapshotTimes {
  observedAt: string;
  expiresAt: string;
  stale: boolean;
}

const DEFAULT_TTL_SECONDS = 120;
const SOURCE_URLS = {
  "taipei-fire": "https://service119.tfd.gov.tw/service119/accCase",
  "pingtung-fire": "https://pteoc.pthg.gov.tw/News119",
} as const;

function instant(value: string | Date | undefined, fallback: Date): string {
  const date = value === undefined ? fallback : value instanceof Date ? value : new Date(value);
  if (!Number.isFinite(date.getTime())) throw new Error("Invalid observation timestamp");
  return date.toISOString();
}

export function observationSnapshotTimes(options: ObservationSnapshotOptions): ObservationSnapshotTimes {
  const now = new Date(instant(options.now, new Date()));
  const observedAt = instant(options.observedAt, now);
  const ttl = options.ttlSeconds ?? DEFAULT_TTL_SECONDS;
  if (!Number.isInteger(ttl) || ttl <= 0 || ttl > 86_400) throw new Error("ttlSeconds must be an integer from 1 to 86400");
  const expiresAt = new Date(new Date(observedAt).getTime() + ttl * 1000).toISOString();
  return { observedAt, expiresAt, stale: now.getTime() >= new Date(expiresAt).getTime() };
}

function precisionOf(value: unknown): LiveObservationCoordinate["precision"] | null {
  if (value !== "ROAD" && value !== "DISTRICT") return null;
  return value;
}

function decimalPlaces(value: number): number {
  const text = String(value);
  const point = text.indexOf(".");
  return point < 0 ? 0 : text.length - point - 1;
}

/** Coordinates are accepted only when the source explicitly declares their display precision. */
export function validateCoordinate(value: unknown): LiveObservationCoordinate | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== "object") throw new Error("Invalid observation coordinate");
  const row = value as Record<string, unknown>;
  const latitude = row.latitude;
  const longitude = row.longitude;
  const precision = precisionOf(row.precision);
  if (typeof latitude !== "number" || typeof longitude !== "number" || !precision ||
      !Number.isFinite(latitude) || !Number.isFinite(longitude) ||
      latitude < -90 || latitude > 90 || longitude < -180 || longitude > 180) {
    throw new Error("Invalid observation coordinate");
  }
  const minimum = precision === "ROAD" ? 4 : 2;
  if (decimalPlaces(latitude) < minimum || decimalPlaces(longitude) < minimum) {
    throw new Error(`Coordinate precision ${precision} requires at least ${minimum} decimal places`);
  }
  return { latitude, longitude, precision };
}

export function observationLabel(...parts: unknown[]): string {
  const result = parts.filter((part): part is string => typeof part === "string" && part.trim().length > 0)
    .map((part) => part.trim()).join(" · ");
  if (!result) throw new Error("Observation row has no display label");
  return result;
}

export function createLiveObservationSnapshot(sourceId: LiveObservation["source_id"], rows: LiveObservation[],
  times: ObservationSnapshotTimes): LiveObservationSnapshot {
  return {
    kind: "LIVE_OBSERVATION",
    source_id: sourceId,
    observed_at: times.observedAt,
    expires_at: times.expiresAt,
    stale: times.stale,
    observations: rows,
  };
}

function rowsFromJson(value: unknown): Record<string, unknown>[] {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Taipei response must be an official JSON envelope");
  const root = value as Record<string, unknown>;
  const topKeys = Object.keys(root).sort();
  if (topKeys.join("|") !== "rows|total" || !Number.isSafeInteger(root.total) || (root.total as number) < 0 || !Array.isArray(root.rows) || root.rows.length > 200 || root.total !== root.rows.length) {
    throw new Error("Taipei response schema drift");
  }
  const required = ["inTime", "dpKdid", "csKindName", "csCodeName", "caseStatus", "csPlaceFuzzy", "fuzzyAble"];
  const numeric = ["fuzzyX", "fuzzyY"];
  const allowed = new Set([...required, ...numeric, "csPlace", "csX", "csY"]);
  return root.rows.map((candidate) => {
    if (!candidate || typeof candidate !== "object" || Array.isArray(candidate)) throw new Error("Taipei response contains an invalid row");
    const row = candidate as Record<string, unknown>;
    if (required.some((key) => typeof row[key] !== "string") || ["inTime", "dpKdid", "csKindName", "csPlaceFuzzy"].some((key) => !(row[key] as string).trim()) || numeric.some((key) => typeof row[key] !== "number" || !Number.isFinite(row[key])) || ["csX", "csY"].some((key) => row[key] !== undefined && (typeof row[key] !== "number" || !Number.isFinite(row[key]))) || (row.csPlace !== undefined && typeof row.csPlace !== "string") || Object.keys(row).some((key) => !allowed.has(key)) || Object.values(row).some((item) => typeof item === "object" && item !== null)) throw new Error("Taipei response schema drift");
    return row;
  });
}

export function parseTaipeiFireJson(body: string, options: ObservationSnapshotOptions = {}): LiveObservationSnapshot {
  let parsed: unknown;
  try { parsed = JSON.parse(body); } catch { throw new Error("Taipei response is not valid JSON"); }
  const rows = rowsFromJson(parsed);
  const times = observationSnapshotTimes(options);
  const sourceUrl = options.sourceUrl ?? SOURCE_URLS["taipei-fire"];
  const observations = rows.map((row, index): LiveObservation => ({
    observation_id: `taipei-fire:${index}`,
    source_id: "taipei-fire",
    observed_at: times.observedAt,
    expires_at: times.expiresAt,
    label: observationLabel(row.csKindName, row.csCodeName, row.csPlaceFuzzy, row.caseStatus, row.inTime),
    // The official Taipei payload has projected fuzzyX/fuzzyY values, not a
    // declared public lat/lon precision. Never infer a display coordinate.
    location: null,
    source_url: sourceUrl,
  }));
  return createLiveObservationSnapshot("taipei-fire", observations, times);
}

function htmlText(value: string): string {
  return value.replace(/<[^>]*>/gu, " ").replace(/&nbsp;/giu, " ").replace(/&amp;/giu, "&").replace(/&#(x[0-9a-f]+|\d+);/giu, (_, n: string) => String.fromCodePoint(Number.parseInt(n[0]?.toLowerCase() === "x" ? n.slice(1) : n, n[0]?.toLowerCase() === "x" ? 16 : 10))).replace(/[\s\u00a0]+/gu, " ").trim();
}

export function parsePingtungFireHtml(body: string, options: ObservationSnapshotOptions = {}): LiveObservationSnapshot {
  const table = body.match(/<table\b(?=[^>]*\bnews-table\b)[^>]*>[\s\S]*?<\/table>/iu)?.[0];
  if (!table) throw new Error("Pingtung news-table is missing");
  const headers = [...(table.match(/<thead\b[^>]*>([\s\S]*?)<\/thead>/iu)?.[1] ?? "").matchAll(/<th\b[^>]*>([\s\S]*?)<\/th>/giu)].map((m) => htmlText(m[1]!));
  if (headers.join("|") !== "案類|發生地點|派遣分隊|執行狀況|受理時間") throw new Error("Unexpected Pingtung headers");
  const tbody = table.match(/<tbody\b[^>]*>([\s\S]*?)<\/tbody>/iu)?.[1];
  if (tbody === undefined) throw new Error("Pingtung table body is missing");
  const rows = [...tbody.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/giu)].map((m) => [...m[1]!.matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/giu)].map((cell) => htmlText(cell[1]!)));
  if (!rows.length) throw new Error("Pingtung empty listing is unverified");
  const times = observationSnapshotTimes(options);
  const sourceUrl = options.sourceUrl ?? SOURCE_URLS["pingtung-fire"];
  const observations = rows.map((row, index): LiveObservation => {
    if (row.length !== 5 || !row[0] || !row[1] || !/^\d{4}\/\d{2}\/\d{2} \d{2}:\d{2}$/u.test(row[4] ?? "")) throw new Error(`Invalid Pingtung row ${index + 1}`);
    return { observation_id: `pingtung-fire:${index}`, source_id: "pingtung-fire", observed_at: times.observedAt, expires_at: times.expiresAt,
      label: observationLabel(row[0], row[1], row[2], row[3], row[4]), location: null, source_url: sourceUrl };
  });
  return createLiveObservationSnapshot("pingtung-fire", observations, times);
}
