import type { AppConfig } from "../config";
import { publicLocation } from "./location";

/** The values exposed by the public event endpoint are deliberately text-only. */
export interface PublicEventProjection {
  id: number;
  event_type: string;
  old_value: string | null;
  new_value: string | null;
  observed_at: string;
  observed_at_taipei: string;
  created_at: string;
}

export interface EventProjectionInput {
  id: number;
  event_type: string;
  old_value: string | null;
  new_value: string | null;
  observed_at: string;
  observed_at_taipei: string;
  created_at: string;
}

const CASE_CREATED_TEXT = "案件首次觀察";
const IDENTITY_AMBIGUITY_TEXT = "案件識別需人工確認";

function safeText(value: string): string {
  // Event values are inserted into textContent by the dashboard. Keep them as
  // plain JSON strings (rather than HTML) while bounding legacy values.
  return value
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/gu, "")
    .replace(/\s+/gu, " ")
    .trim()
    .slice(0, 500);
}

function asText(value: unknown): string | null {
  return typeof value === "string" ? (safeText(value) || null) : null;
}

function publicLegacyText(value: string): string | null {
  const text = safeText(value);
  if (!text) return null;
  // Legacy rows occasionally contain identity material. Keep ordinary legacy
  // text for compatibility, but fail closed for recognizable internal forms.
  if (/^(?:official|synthetic):/iu.test(text) || /^case_[a-z0-9_-]{12,}$/iu.test(text) || /\bsource[_ -]?key\b/iu.test(text)) {
    return null;
  }
  return text;
}

function parseObject(value: string | null): Record<string, unknown> | null {
  if (!value) return null;
  try {
    const parsed: unknown = JSON.parse(value);
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
      ? parsed as Record<string, unknown>
      : null;
  } catch {
    return null;
  }
}

function parseArray(value: string | null): string[] | null {
  if (!value) return null;
  try {
    const parsed: unknown = JSON.parse(value);
    return Array.isArray(parsed) && parsed.every((item) => typeof item === "string")
      ? parsed.map((item) => publicLegacyText(item)).filter((item): item is string => Boolean(item))
      : null;
  } catch {
    return null;
  }
}

function statusText(value: string | null): string | null {
  if (value === null) return null;
  const parsed = parseObject(value);
  if (!parsed) return publicLegacyText(value);
  const rawValue = asText(parsed.raw);
  const normalizedValue = asText(parsed.normalized);
  const raw = rawValue === null ? null : publicLegacyText(rawValue);
  const normalized = normalizedValue === null ? null : publicLegacyText(normalizedValue);
  if (!raw && !normalized) return publicLegacyText(value);
  // Preserve the established JSON old/new contract, but only retain the two
  // canonical, text-only status fields.
  return JSON.stringify({ raw: raw ?? "", normalized: normalized ?? "" });
}

function unitsText(value: string | null): string | null {
  if (value === null) return null;
  const parsed = parseArray(value);
  return parsed ? JSON.stringify(parsed) : publicLegacyText(value);
}

function locationText(
  value: string | null,
  district: string | null,
  precision: AppConfig["publicLocationPrecision"],
): string | null {
  if (value === null) return null;
  const parsed = parseObject(value);
  if (parsed) {
    const rawValue = asText(parsed.raw);
    const normalizedValue = asText(parsed.normalized);
    const raw = rawValue === null ? null : publicLegacyText(rawValue);
    const normalized = normalizedValue === null ? null : publicLegacyText(normalizedValue);
    if (!raw && !normalized) return null;
    return publicLocation(raw ?? normalized, normalized, district, precision);
  }
  // A few pre-JSON rows exist in old databases. Treat a plain string as the
  // raw location, while malformed JSON remains a safe, non-sensitive marker.
  if (!/^[\[{]/u.test(value) && !/[\r\n]/u.test(value)) {
    const text = publicLegacyText(value);
    return text ? publicLocation(text, text, district, precision) : null;
  }
  // Structured-looking but malformed payloads are not safe to interpret as
  // addresses because doing so could bypass the configured precision.
  return null;
}

function lifecycleText(value: string | null): string | null {
  const text = asText(value);
  if (!text) return null;
  return text;
}

/**
 * Project one stored event into the deliberately smaller public contract.
 * raw_snapshot_json is never accepted here, and source/identity values are
 * replaced with user-facing text for the two event types that carry them.
 */
export function projectPublicEvent(
  event: EventProjectionInput,
  config: Pick<AppConfig, "publicLocationPrecision">,
  district: string | null = null,
): PublicEventProjection {
  let oldValue: string | null;
  let newValue: string | null;
  switch (event.event_type) {
    case "STATUS_CHANGED":
      oldValue = statusText(event.old_value);
      newValue = statusText(event.new_value);
      break;
    case "UNITS_CHANGED":
      oldValue = unitsText(event.old_value);
      newValue = unitsText(event.new_value);
      break;
    case "LOCATION_CHANGED":
      oldValue = locationText(event.old_value, district, config.publicLocationPrecision);
      newValue = locationText(event.new_value, district, config.publicLocationPrecision);
      break;
    case "CASE_NOT_LISTED":
    case "CASE_REAPPEARED":
      oldValue = lifecycleText(event.old_value);
      newValue = lifecycleText(event.new_value);
      break;
    case "CASE_CREATED":
      oldValue = null;
      newValue = CASE_CREATED_TEXT;
      break;
    case "IDENTITY_AMBIGUITY":
      oldValue = IDENTITY_AMBIGUITY_TEXT;
      newValue = IDENTITY_AMBIGUITY_TEXT;
      break;
    default:
      // Unknown future event types remain in the timeline, but their payload
      // is not trusted enough to expose through a public endpoint.
      oldValue = event.old_value === null ? null : publicLegacyText(event.old_value);
      newValue = event.new_value === null ? null : publicLegacyText(event.new_value);
      break;
  }
  return {
    id: event.id,
    event_type: safeText(event.event_type),
    old_value: oldValue,
    new_value: newValue,
    observed_at: event.observed_at,
    observed_at_taipei: event.observed_at_taipei,
    created_at: event.created_at,
  };
}

export function projectPublicEvents(
  events: readonly EventProjectionInput[],
  config: Pick<AppConfig, "publicLocationPrecision">,
  district: string | null = null,
): PublicEventProjection[] {
  return events.map((event) => projectPublicEvent(event, config, district));
}
