export const CASE_EVENT_TYPES = [
  "CASE_CREATED",
  "STATUS_CHANGED",
  "UNITS_CHANGED",
  "LOCATION_CHANGED",
  "CASE_NOT_LISTED",
  "CASE_REAPPEARED",
  "IDENTITY_AMBIGUITY",
] as const;

export type CaseEventType = (typeof CASE_EVENT_TYPES)[number];

export interface PendingCaseEvent {
  eventType: CaseEventType;
  oldValue: string | null;
  newValue: string | null;
}
