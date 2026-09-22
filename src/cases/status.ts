export const NORMALIZED_STATUSES = [
  "DISPATCHED",
  "ARRIVED_SCENE",
  "TRANSPORTING",
  "LEFT_HOSPITAL",
  "RETURNING",
  "RETURNED",
  "UNKNOWN",
] as const;

export type NormalizedStatus = (typeof NORMALIZED_STATUSES)[number];

export function isNormalizedStatus(value: string): value is NormalizedStatus {
  return NORMALIZED_STATUSES.includes(value as NormalizedStatus);
}
