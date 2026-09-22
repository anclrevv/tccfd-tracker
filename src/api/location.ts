import type { PublicLocationPrecision } from "../config";

export function publicLocation(
  raw: string | null,
  normalized: string | null,
  district: string | null,
  precision: PublicLocationPrecision,
): string | null {
  if (precision === "FULL") return raw;
  if (precision === "DISTRICT") return district;
  const value = normalized ?? raw;
  if (!value) return district;

  // Preserve district + road/street/section but remove lane/alley/house-number precision.
  const match = /^(.+?(?:大道|路|街)(?:[一二三四五六七八九十百\d]+段)?)/u.exec(value);
  return match?.[1] ?? district;
}
