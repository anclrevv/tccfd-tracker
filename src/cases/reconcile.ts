import { D1_BIND_CHUNK_SIZE, RECONCILE_MAX_STATEMENTS, type AppConfig } from "../config";
import { generateCaseIdentity } from "../crawler/identity";
import type { CaseObservation } from "../crawler/types";
import type { PendingCaseEvent } from "./events";
import { DEFAULT_SOURCE_ID, sourceDefinition, type SourceDefinition } from "../sources/registry";

interface CaseRow {
  id: string;
  source_id: string;
  source_key: string;
  source_case_id: string | null;
  accepted_at: string;
  case_class: string;
  case_type: string | null;
  district: string | null;
  location_raw: string | null;
  location_normalized: string | null;
  dispatch_units_json: string;
  raw_status: string | null;
  normalized_status: string;
  listing_state: "ACTIVE" | "NOT_LISTED";
  missing_streak: number;
  completed_at: string | null;
  telegram_chat_id: string | null;
  telegram_message_id: string | null;
  has_send_outbox: number;
}

interface ObservationWithIdentity {
  observation: CaseObservation;
  caseId: string;
  sourceKey: string;
}

interface EventWrite extends PendingCaseEvent {
  eventKey: string;
}

export interface ReconcileResult {
  newCases: number;
  updatedCases: number;
  unchangedCases: number;
  notListedCases: number;
  reappearedCases: number;
}

export interface ReconcileTransactionOptions {
  before?: D1PreparedStatement[];
  after?: (result: ReconcileResult) => D1PreparedStatement[];
}

const CASE_COLUMNS = `
  id, source_id, source_key, source_case_id, accepted_at, case_class, case_type, district,
  location_raw, location_normalized, dispatch_units_json, raw_status,
  normalized_status, listing_state, missing_streak, completed_at,
  telegram_chat_id, telegram_message_id,
  EXISTS (
    SELECT 1 FROM notification_outbox
    WHERE notification_outbox.case_id = cases.id
      AND notification_outbox.action = 'SEND'
  ) AS has_send_outbox
`;

function snapshot(observation: CaseObservation): string {
  return JSON.stringify(observation);
}

function statusValue(rawStatus: string | null, normalizedStatus: string): string {
  return JSON.stringify({ raw: rawStatus ?? "", normalized: normalizedStatus });
}

function eventStatement(
  db: D1Database,
  caseId: string,
  event: EventWrite,
  observedAt: string,
  rawSnapshot: string | null,
): D1PreparedStatement {
  return db.prepare(`
    INSERT INTO case_events (
      case_id, event_type, old_value, new_value, observed_at, raw_snapshot_json, created_at, event_key
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).bind(
    caseId,
    event.eventType,
    event.oldValue,
    event.newValue,
    observedAt,
    rawSnapshot,
    observedAt,
    event.eventKey,
  );
}

function eventWrites(events: PendingCaseEvent[]): EventWrite[] {
  return events.map((event) => ({ ...event, eventKey: crypto.randomUUID() }));
}

function outboxStatements(
  db: D1Database,
  caseId: string,
  action: "SEND" | "EDIT",
  events: EventWrite[],
  now: string,
): D1PreparedStatement[] {
  if (events.length === 0) return [];
  const workKey = `${action.toLowerCase()}:${caseId}`;
  const primaryEventKey = events[0]!.eventKey;
  const statements: D1PreparedStatement[] = [db.prepare(`
    INSERT INTO notification_outbox (
      case_id, case_event_id, action, payload_json, status, attempts,
      next_attempt_at, created_at, work_key, event_count
    ) VALUES (
      ?, (SELECT id FROM case_events WHERE event_key = ?), ?, ?,
      'PENDING', 0, ?, ?, ?, ?
    )
    ON CONFLICT(work_key) WHERE work_key IS NOT NULL DO UPDATE SET
      case_event_id = COALESCE(notification_outbox.case_event_id, excluded.case_event_id),
      event_count = notification_outbox.event_count + excluded.event_count,
      next_attempt_at = notification_outbox.next_attempt_at
  `).bind(
    caseId,
    primaryEventKey,
    action,
    JSON.stringify({ caseId, eventIds: [] }),
    now,
    now,
    workKey,
    events.length,
  )];

  for (const event of events) {
    statements.push(db.prepare(`
      INSERT OR IGNORE INTO notification_outbox_events (outbox_id, case_event_id, created_at)
      SELECT notification_outbox.id, case_events.id, ?
      FROM notification_outbox, case_events
      WHERE notification_outbox.work_key = ? AND case_events.event_key = ?
    `).bind(now, workKey, event.eventKey));
  }

  statements.push(db.prepare(`
    UPDATE notification_outbox
    SET payload_json = json_object(
      'caseId', case_id,
      'eventIds', json(COALESCE((
        SELECT json_group_array(case_event_id)
        FROM notification_outbox_events
        WHERE outbox_id = notification_outbox.id
      ), '[]'))
    )
    WHERE work_key = ?
  `).bind(workKey));
  return statements;
}

async function loadCasesBySourceKeys(db: D1Database, sourceKeys: string[]): Promise<CaseRow[]> {
  if (sourceKeys.length === 0) return [];
  const chunks: string[][] = [];
  for (let index = 0; index < sourceKeys.length; index += D1_BIND_CHUNK_SIZE) {
    chunks.push(sourceKeys.slice(index, index + D1_BIND_CHUNK_SIZE));
  }
  const results = await Promise.all(chunks.map(async (chunk) => {
    const placeholders = chunk.map(() => "?").join(", ");
    return db.prepare(`SELECT ${CASE_COLUMNS} FROM cases WHERE source_key IN (${placeholders})`)
      .bind(...chunk).all<CaseRow>();
  }));
  return results.flatMap((result) => result.results);
}

async function findSyntheticLocationCandidate(
  db: D1Database,
  observation: CaseObservation,
  sourceId: string,
): Promise<CaseRow[]> {
  if (observation.sourceCaseId) return [];
  const result = await db.prepare(`
    SELECT ${CASE_COLUMNS}
    FROM cases
    WHERE source_id = ?
      AND source_case_id IS NULL
      AND accepted_at = ?
      AND case_class = ?
      AND case_type IS ?
    ORDER BY created_at ASC
    LIMIT 3
  `).bind(sourceId, observation.acceptedAt, observation.caseClass, observation.caseType).all<CaseRow>();
  return result.results;
}

function insertNewCaseStatements(
  db: D1Database,
  item: ObservationWithIdentity,
  observedAt: string,
  ambiguityCandidateIds: string[] = [],
  notificationsEnabled = true,
  source: SourceDefinition = sourceDefinition(DEFAULT_SOURCE_ID),
): D1PreparedStatement[] {
  const observation = item.observation;
  const events = eventWrites([{
    eventType: "CASE_CREATED",
    oldValue: null,
    newValue: item.sourceKey,
  }, ...(
    ambiguityCandidateIds.length > 0
      ? [{
        eventType: "IDENTITY_AMBIGUITY" as const,
        oldValue: JSON.stringify(ambiguityCandidateIds),
        newValue: item.sourceKey,
      }]
      : []
  )]);
  const statements: D1PreparedStatement[] = [
    db.prepare(`
      INSERT INTO cases (
        id, source_id, jurisdiction_code, source_key, source_case_id, accepted_at, case_class, case_type, district,
        location_raw, location_normalized, dispatch_units_json, raw_status,
        normalized_status, listing_state, missing_streak, first_seen_at, last_seen_at,
        completed_at, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'ACTIVE', 0, ?, ?, ?, ?, ?)
    `).bind(
      item.caseId,
      source.id,
      source.jurisdictionCode,
      item.sourceKey,
      observation.sourceCaseId,
      observation.acceptedAt,
      observation.caseClass,
      observation.caseType,
      observation.district,
      observation.locationRaw,
      observation.locationNormalized,
      JSON.stringify(observation.dispatchUnits),
      observation.rawStatus,
      observation.normalizedStatus,
      observedAt,
      observedAt,
      observation.normalizedStatus === "RETURNED" ? observedAt : null,
      observedAt,
      observedAt,
    ),
    ...events.map((event) => eventStatement(db, item.caseId, event, observedAt, snapshot(observation))),
  ];
  if (notificationsEnabled) {
    statements.push(...outboxStatements(db, item.caseId, "SEND", events, observedAt));
  }
  return statements;
}

function changedEvents(existing: CaseRow, observation: CaseObservation): PendingCaseEvent[] {
  const events: PendingCaseEvent[] = [];
  if (existing.raw_status !== observation.rawStatus || existing.normalized_status !== observation.normalizedStatus) {
    events.push({
      eventType: "STATUS_CHANGED",
      oldValue: statusValue(existing.raw_status, existing.normalized_status),
      newValue: statusValue(observation.rawStatus, observation.normalizedStatus),
    });
  }
  const unitsJson = JSON.stringify(observation.dispatchUnits);
  if (existing.dispatch_units_json !== unitsJson) {
    events.push({ eventType: "UNITS_CHANGED", oldValue: existing.dispatch_units_json, newValue: unitsJson });
  }
  if (
    existing.location_raw !== observation.locationRaw ||
    existing.location_normalized !== observation.locationNormalized
  ) {
    events.push({
      eventType: "LOCATION_CHANGED",
      oldValue: JSON.stringify({ raw: existing.location_raw, normalized: existing.location_normalized }),
      newValue: JSON.stringify({ raw: observation.locationRaw, normalized: observation.locationNormalized }),
    });
  }
  if (existing.listing_state === "NOT_LISTED") {
    events.push({ eventType: "CASE_REAPPEARED", oldValue: "NOT_LISTED", newValue: "ACTIVE" });
  }
  return events;
}

function updateExistingCaseStatements(
  db: D1Database,
  existing: CaseRow,
  item: ObservationWithIdentity,
  observedAt: string,
  notificationsEnabled: boolean,
): { statements: D1PreparedStatement[]; changed: boolean; reappeared: boolean } {
  const observation = item.observation;
  const pendingEvents = changedEvents(existing, observation);
  const events = eventWrites(pendingEvents);
  const reappeared = events.some((event) => event.eventType === "CASE_REAPPEARED");
  const statements: D1PreparedStatement[] = [];
  if (events.length === 0) {
    statements.push(db.prepare(`
      UPDATE cases SET last_seen_at = ?, missing_streak = 0
      WHERE id = ?
    `).bind(observedAt, existing.id));
  } else {
    statements.push(db.prepare(`
      UPDATE cases SET
        source_key = ?, source_case_id = ?, case_class = ?, case_type = ?, district = ?,
        location_raw = ?, location_normalized = ?, dispatch_units_json = ?, raw_status = ?,
        normalized_status = ?, listing_state = 'ACTIVE', missing_streak = 0,
        last_seen_at = ?,
        completed_at = CASE WHEN completed_at IS NULL AND ? = 'RETURNED' THEN ? ELSE completed_at END,
        updated_at = ?
      WHERE id = ?
    `).bind(
      item.sourceKey,
      observation.sourceCaseId,
      observation.caseClass,
      observation.caseType,
      observation.district,
      observation.locationRaw,
      observation.locationNormalized,
      JSON.stringify(observation.dispatchUnits),
      observation.rawStatus,
      observation.normalizedStatus,
      observedAt,
      observation.normalizedStatus,
      observedAt,
      observedAt,
      existing.id,
    ));
  }
  for (const event of events) {
    statements.push(eventStatement(db, existing.id, event, observedAt, snapshot(observation)));
  }
  if (notificationsEnabled) {
    const alreadyHasSend = existing.has_send_outbox === 1 || Boolean(
      existing.telegram_chat_id && existing.telegram_message_id,
    );
    statements.push(...outboxStatements(db, existing.id, alreadyHasSend ? "EDIT" : "SEND", events, observedAt));
  }
  return { statements, changed: events.length > 0, reappeared };
}

function updateMissingCaseStatements(
  db: D1Database,
  activeCases: CaseRow[],
  seenCaseIds: ReadonlySet<string>,
  observedAt: string,
  threshold: number,
  notificationsEnabled: boolean,
): { statements: D1PreparedStatement[]; notListed: number } {
  const statements: D1PreparedStatement[] = [];
  let notListed = 0;
  for (const existing of activeCases) {
    if (seenCaseIds.has(existing.id)) continue;
    const nextStreak = existing.missing_streak + 1;
    if (nextStreak < threshold) {
      statements.push(db.prepare("UPDATE cases SET missing_streak = ?, updated_at = ? WHERE id = ?")
        .bind(nextStreak, observedAt, existing.id));
      continue;
    }
    const events = eventWrites([{
      eventType: "CASE_NOT_LISTED",
      oldValue: "ACTIVE",
      newValue: "NOT_LISTED",
    }]);
    statements.push(
      db.prepare(`
        UPDATE cases SET listing_state = 'NOT_LISTED', missing_streak = ?, updated_at = ?
        WHERE id = ? AND listing_state = 'ACTIVE'
      `).bind(nextStreak, observedAt, existing.id),
      eventStatement(db, existing.id, events[0]!, observedAt, null),
      ...(notificationsEnabled
        ? outboxStatements(
          db,
          existing.id,
          existing.has_send_outbox === 1 || Boolean(existing.telegram_chat_id && existing.telegram_message_id)
            ? "EDIT"
            : "SEND",
          events,
          observedAt,
        )
        : []),
    );
    notListed += 1;
  }
  return { statements, notListed };
}

function syntheticTuple(observation: CaseObservation): string {
  return JSON.stringify([observation.acceptedAt, observation.caseClass, observation.caseType ?? ""]);
}

export async function reconcileCases(
  db: D1Database,
  observations: CaseObservation[],
  observedAt: string,
  config: Pick<AppConfig, "missingThreshold"> & {
    telegramEnabled?: boolean;
    listingComplete?: boolean;
    source?: SourceDefinition;
  },
  transaction: ReconcileTransactionOptions = {},
): Promise<ReconcileResult> {
  const notificationsEnabled = config.telegramEnabled ?? true;
  const source = config.source ?? sourceDefinition(DEFAULT_SOURCE_ID);
  const identityNamespace = source.id === DEFAULT_SOURCE_ID ? "" : source.id;
  const identified = await Promise.all(observations.map(async (observation) => {
    const identity = await generateCaseIdentity(observation, identityNamespace);
    return { observation, caseId: identity.caseId, sourceKey: identity.sourceKey };
  }));

  // An identical synthetic key with different published content can represent
  // two distinct official rows.  Fail before any case write instead of letting
  // Map's last-row-wins behavior turn that ambiguity into a false merge.
  const syntheticContent = new Map<string, string>();
  for (const item of identified) {
    if (!item.sourceKey.startsWith("synthetic:")) continue;
    const content = JSON.stringify(item.observation);
    const previous = syntheticContent.get(item.sourceKey);
    if (previous !== undefined && previous !== content) {
      throw new Error("AMBIGUOUS_SYNTHETIC_IDENTITY_IN_SNAPSHOT");
    }
    syntheticContent.set(item.sourceKey, content);
  }
  // Deduplicate overlap between source pages before making any database mutations.
  const unique = [...new Map(identified.map((item) => [item.sourceKey, item])).values()];
  const [activeResult, exactCases] = await Promise.all([
    db.prepare(`SELECT ${CASE_COLUMNS} FROM cases WHERE source_id = ? AND listing_state = 'ACTIVE'`)
      .bind(source.id).all<CaseRow>(),
    loadCasesBySourceKeys(db, unique.map((item) => item.sourceKey)),
  ]);
  const activeCases = activeResult.results;
  const bySourceKey = new Map(exactCases.map((row) => [row.source_key, row]));
  for (const row of activeCases) bySourceKey.set(row.source_key, row);

  const seenCaseIds = new Set<string>();
  const statements: D1PreparedStatement[] = [...(transaction.before ?? [])];
  const currentTupleCounts = new Map<string, number>();
  for (const item of unique) {
    if (item.observation.sourceCaseId) continue;
    const tuple = syntheticTuple(item.observation);
    currentTupleCounts.set(tuple, (currentTupleCounts.get(tuple) ?? 0) + 1);
  }
  const result: ReconcileResult = {
    newCases: 0,
    updatedCases: 0,
    unchangedCases: 0,
    notListedCases: 0,
    reappearedCases: 0,
  };

  for (const item of unique) {
    let existing = bySourceKey.get(item.sourceKey);
    let ambiguityCandidateIds: string[] = [];
    if (!existing && !item.observation.sourceCaseId) {
      const candidates = (await findSyntheticLocationCandidate(db, item.observation, source.id))
        .filter((candidate) => !seenCaseIds.has(candidate.id));
      const tupleCollision = (currentTupleCounts.get(syntheticTuple(item.observation)) ?? 0) > 1;
      if (!tupleCollision && candidates.length === 1) existing = candidates[0];
      else if (tupleCollision || candidates.length > 1) {
        ambiguityCandidateIds = [...new Set([
          ...candidates.map((candidate) => candidate.id),
          ...unique
            .filter((candidate) =>
              candidate.caseId !== item.caseId &&
              !candidate.observation.sourceCaseId &&
              syntheticTuple(candidate.observation) === syntheticTuple(item.observation)
            )
            .map((candidate) => candidate.caseId),
        ])];
      }
    }

    if (!existing) {
      statements.push(...insertNewCaseStatements(
        db,
        item,
        observedAt,
        ambiguityCandidateIds,
        notificationsEnabled,
        source,
      ));
      seenCaseIds.add(item.caseId);
      result.newCases += 1;
      continue;
    }

    seenCaseIds.add(existing.id);
    const update = updateExistingCaseStatements(db, existing, item, observedAt, notificationsEnabled);
    statements.push(...update.statements);
    if (update.changed) result.updatedCases += 1;
    else result.unchangedCases += 1;
    if (update.reappeared) result.reappearedCases += 1;
  }

  // A bounded crawl may intentionally omit pages beyond the configured CPU
  // budget. It is still safe to upsert observed rows, but absence is not
  // evidence while the official listing was only partially observed.
  if (config.listingComplete ?? true) {
    const missing = updateMissingCaseStatements(
      db,
      activeCases,
      seenCaseIds,
      observedAt,
      config.missingThreshold,
      notificationsEnabled,
    );
    statements.push(...missing.statements);
    result.notListedCases = missing.notListed;
    result.updatedCases += result.notListedCases;
  }
  statements.push(...(transaction.after?.(result) ?? []));
  if (statements.length === 0) return result;
  if (statements.length > RECONCILE_MAX_STATEMENTS) {
    throw new Error(`Reconciliation requires ${statements.length} statements; maximum is ${RECONCILE_MAX_STATEMENTS}`);
  }
  await db.batch(statements);
  return result;
}
