export type LiveCaseEventType =
  | "CASE_CREATED"
  | "STATUS_CHANGED"
  | "UNITS_CHANGED"
  | "CASE_NOT_LISTED"
  | "CASE_REAPPEARED";

export interface LiveCaseSnapshot {
  id: string;
  normalized_status: string;
  raw_status?: string | null;
  dispatch_units?: readonly string[];
  listing_state?: string;
}

export interface LiveCaseChange {
  caseId: string;
  type: LiveCaseEventType;
}

export interface CaseDiffOptions {
  /** Establish a new client baseline without presenting historical changes as live motion. */
  silent?: boolean;
  previouslyRemovedIds?: ReadonlySet<string>;
}

export interface CaseDiffResult {
  changes: LiveCaseChange[];
  removedIds: Set<string>;
}

/**
 * Bounds motion during a catch-up poll without hiding the newest genuinely new
 * case. `current` must use the same newest-first order as the live API.
 */
export function selectMotionChanges(
  changes: readonly LiveCaseChange[],
  current: readonly LiveCaseSnapshot[],
  maxChanges = 6,
): LiveCaseChange[] {
  if (changes.length <= maxChanges) return [...changes];
  const createdIds = new Set(
    changes.filter((change) => change.type === "CASE_CREATED").map((change) => change.caseId),
  );
  const newestCreated = current.find((item) => createdIds.has(item.id));
  return newestCreated ? [{ caseId: newestCreated.id, type: "CASE_CREATED" }] : [];
}

function sameUnits(left: readonly string[] | undefined, right: readonly string[] | undefined): boolean {
  const a = left ?? [];
  const b = right ?? [];
  return a.length === b.length && a.every((unit, index) => unit === b[index]);
}

function sameStatus(left: LiveCaseSnapshot, right: LiveCaseSnapshot): boolean {
  return left.normalized_status === right.normalized_status &&
    (left.raw_status ?? "") === (right.raw_status ?? "");
}

/**
 * Compares two successful ACTIVE-list snapshots using the backend case id.
 * Missing cases are observations that left the official list, not completed cases.
 */
export function detectCaseChanges(
  previous: readonly LiveCaseSnapshot[],
  current: readonly LiveCaseSnapshot[],
  options: CaseDiffOptions = {},
): CaseDiffResult {
  const previousById = new Map(previous.map((item) => [item.id, item]));
  const currentById = new Map(current.map((item) => [item.id, item]));
  const removedIds = new Set(options.previouslyRemovedIds ?? []);
  const changes: LiveCaseChange[] = [];

  for (const item of current) {
    const old = previousById.get(item.id);
    if (!old) {
      if (!options.silent) {
        changes.push({ caseId: item.id, type: removedIds.has(item.id) ? "CASE_REAPPEARED" : "CASE_CREATED" });
      }
      removedIds.delete(item.id);
      continue;
    }
    if (!options.silent && !sameStatus(old, item)) {
      changes.push({ caseId: item.id, type: "STATUS_CHANGED" });
    }
    if (!options.silent && !sameUnits(old.dispatch_units, item.dispatch_units)) {
      changes.push({ caseId: item.id, type: "UNITS_CHANGED" });
    }
  }

  for (const item of previous) {
    if (!currentById.has(item.id)) {
      removedIds.add(item.id);
      if (!options.silent) changes.push({ caseId: item.id, type: "CASE_NOT_LISTED" });
    }
  }

  return { changes, removedIds };
}
