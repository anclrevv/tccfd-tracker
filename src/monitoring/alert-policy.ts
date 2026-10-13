/**
 * Pure operational alert policy.
 *
 * This module turns already-collected monitoring projections into alert
 * records.  It deliberately does not fetch, persist, send, or mutate
 * anything.  A caller may use the returned state to persist deduplication
 * metadata, but persistence and notification delivery remain outside the
 * policy boundary (and are disabled here).
 */

import {
  evaluateSourceHealth,
  type HealthTimestamp,
  type SourceHealthResult,
  type SourceHealthSample,
} from "./source-health";
import type { TaoyuanCanaryReport } from "./taoyuan-multipage-canary";

export type AlertSeverity = "INFO" | "WARNING" | "CRITICAL" | "RECOVERED";
export type AlertLevel = AlertSeverity;
export type AlertState = "ACTIVE" | "RECOVERED";
export type OperationalAlertKind =
  | "COLLECTOR_STALE"
  | "INGESTION_FAILURE"
  | "PARSER_FAILURE_REPEAT"
  | "SCHEMA_FAILURE_REPEAT"
  | "TAO_MULTIPAGE_CANARY"
  | "PI_DISK"
  | "TIMER_INACTIVE"
  | "QUALITY_WARNING";

export interface AlertPolicyClock {
  now?: HealthTimestamp;
}

export interface AlertPolicySource extends SourceHealthSample {
  /** A precomputed result may be supplied when the caller already evaluated it. */
  result?: SourceHealthResult;
}

export interface CollectorAlertInput {
  id?: string;
  sourceId?: string;
  source_id?: string;
  lastSeenAt?: HealthTimestamp | null;
  last_seen_at?: HealthTimestamp | null;
  /** Whether the collector currently reports a heartbeat/healthy state. */
  status?: string | null;
  active?: boolean | null;
  stale?: boolean | null;
  staleAfterMinutes?: number;
  stale_after_minutes?: number;
  consecutiveFailures?: number;
  consecutive_failures?: number;
  ingestionFailures?: number;
  ingestion_failures?: number;
  error?: string | null;
}

export interface IngestionAlertInput {
  id?: string;
  sourceId?: string;
  source_id?: string;
  failed?: boolean;
  status?: string | null;
  outcome?: string | null;
  consecutiveFailures?: number;
  consecutive_failures?: number;
  parserFailures?: number;
  parser_failures?: number;
  schemaFailures?: number;
  schema_failures?: number;
  error?: string | null;
}

export interface PiDiskAlertInput {
  id?: string;
  freePercent?: number | null;
  free_percent?: number | null;
  warningBelowPercent?: number;
  warning_below_percent?: number;
  criticalBelowPercent?: number;
  critical_below_percent?: number;
  status?: string | null;
}

export interface TimerAlertInput {
  id?: string;
  name?: string;
  active?: boolean | null;
  enabled?: boolean | null;
  lastTriggerAt?: HealthTimestamp | null;
  last_trigger_at?: HealthTimestamp | null;
  lastTrigger?: HealthTimestamp | null;
  lastRunAt?: HealthTimestamp | null;
  last_run_at?: HealthTimestamp | null;
  intervalMinutes?: number;
  interval_minutes?: number;
  inactiveAfterMinutes?: number;
  inactive_after_minutes?: number;
  /** Some systemd snapshots expose inactivity directly. */
  inactive?: boolean | null;
}

export interface AlertPolicySuppression {
  enabled?: boolean;
  /** Exact dedupe keys, alert kinds, or source ids to suppress. */
  keys?: readonly string[];
  kinds?: readonly string[];
  sourceIds?: readonly string[];
  source_ids?: readonly string[];
}

export interface AlertPolicyStateEntry {
  key: string;
  severity?: AlertSeverity;
  firstSeenAt?: string | null;
  lastSeenAt?: string | null;
  lastEmittedAt?: string | null;
}

export interface AlertPolicyState {
  active?: readonly AlertPolicyStateEntry[] | Record<string, AlertPolicyStateEntry>;
  /** Alias accepted for callers that persist a map under activeAlerts. */
  activeAlerts?: readonly AlertPolicyStateEntry[] | Record<string, AlertPolicyStateEntry>;
  emittedAt?: Record<string, string>;
}

export interface OperationalAlertPolicyInput extends AlertPolicyClock {
  source?: AlertPolicySource | SourceHealthResult | null;
  sourceHealth?: AlertPolicySource | SourceHealthResult | null;
  sources?: readonly (AlertPolicySource | SourceHealthResult)[];
  collector?: CollectorAlertInput | readonly CollectorAlertInput[] | null;
  ingestion?: IngestionAlertInput | readonly IngestionAlertInput[] | null;
  taoyuanCanary?: TaoyuanCanaryReport | null;
  /** Alias for callers that use the shorter canary name. */
  canary?: TaoyuanCanaryReport | null;
  pi?: { disk?: PiDiskAlertInput | null; timers?: readonly TimerAlertInput[] } | null;
  disk?: PiDiskAlertInput | null;
  timers?: readonly TimerAlertInput[];
  previous?: AlertPolicyState | null;
  state?: AlertPolicyState | null;
  suppression?: AlertPolicySuppression | null;
  suppress?: boolean;
  cooldownMinutes?: number;
  /** Repeated parser/schema failures needed for a quality alert. */
  repeatedFailureThreshold?: number;
}

export interface OperationalAlert {
  key: string;
  dedupeKey: string;
  kind: OperationalAlertKind;
  state: AlertState;
  severity: AlertSeverity;
  /** Alias for integrations that call severity a level. */
  level: AlertSeverity;
  sourceId: string | null;
  outage: boolean;
  qualityWarning: boolean;
  summary: string;
  observedAt: string;
  reasons: readonly string[];
  suppressed: boolean;
  deduplicated: boolean;
}

export interface OperationalAlertPolicyResult {
  /** All active and recovery records produced by this evaluation. */
  alerts: readonly OperationalAlert[];
  /** Records that are eligible for an internal hand-off. Always no external delivery. */
  emittedAlerts: readonly OperationalAlert[];
  /** Alias useful to callers that call alert records notifications. */
  notifications: readonly OperationalAlert[];
  activeAlerts: readonly OperationalAlert[];
  recoveredAlerts: readonly OperationalAlert[];
  state: AlertPolicyState;
  externalNotificationsEnabled: false;
  notificationsEnabled: false;
  externalNotificationEnabled: false;
  suppressedCount: number;
  deduplicatedCount: number;
}

const DEFAULT_COOLDOWN_MINUTES = 15;
const DEFAULT_REPEATED_FAILURE_THRESHOLD = 3;
const DEFAULT_DISK_WARNING_PERCENT = 15;
const DEFAULT_DISK_CRITICAL_PERCENT = 5;

function asFinite(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function asNonNegative(value: unknown): number {
  const number = asFinite(value);
  return number === null ? 0 : Math.max(0, number);
}

function asTimestamp(value: HealthTimestamp | null | undefined, fallback?: Date): string | null {
  if (value === null || value === undefined) return fallback ? fallback.toISOString() : null;
  const date = value instanceof Date ? new Date(value.getTime()) : new Date(value);
  if (!Number.isFinite(date.getTime())) return null;
  return date.toISOString();
}

function requireNow(value: HealthTimestamp | undefined): string {
  const now = asTimestamp(value, new Date());
  if (!now) throw new Error("now must be a valid timestamp");
  return now;
}

function finiteThreshold(value: unknown, fallback: number): number {
  const number = asFinite(value);
  return number !== null && number >= 0 ? number : fallback;
}

function bool(value: unknown): boolean | null {
  if (value === true || value === 1 || value === "true") return true;
  if (value === false || value === 0 || value === "false") return false;
  return null;
}

function list<T>(value: T | readonly T[] | null | undefined): readonly T[] {
  if (value === null || value === undefined) return [];
  return Array.isArray(value) ? value as readonly T[] : [value as T];
}

function sourceResult(source: AlertPolicySource | SourceHealthResult): SourceHealthResult {
  if ("status" in source && "operational" in source && "historical" in source && "freshness" in source) {
    return source as SourceHealthResult;
  }
  return evaluateSourceHealth(source as SourceHealthSample);
}

function sourceIdOf(source: AlertPolicySource | SourceHealthResult): string | null {
  if ("sourceId" in source && typeof source.sourceId === "string") return source.sourceId;
  return null;
}

function activeStateEntries(state: AlertPolicyState | null | undefined): readonly AlertPolicyStateEntry[] {
  const value = state?.active ?? state?.activeAlerts;
  if (!value) return [];
  if (Array.isArray(value)) return value;
  return Object.entries(value).map(([key, entry]) => ({ ...entry, key }));
}

function text(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function reasonSource(result: SourceHealthResult): string {
  const reasons = result.operational.reasons.length ? result.operational.reasons.join(", ") : result.status;
  return reasons;
}

interface Candidate {
  kind: OperationalAlertKind;
  sourceId: string | null;
  severity: Exclude<AlertSeverity, "RECOVERED">;
  outage: boolean;
  qualityWarning: boolean;
  summary: string;
  reasons: readonly string[];
}

function candidateKey(candidate: Candidate): string {
  return `${candidate.kind}:${candidate.sourceId ?? "global"}`;
}

function pushCandidate(candidates: Candidate[], candidate: Candidate): void {
  const key = candidateKey(candidate);
  if (!candidates.some((existing) => candidateKey(existing) === key)) candidates.push(candidate);
}

function inspectSource(candidates: Candidate[], source: AlertPolicySource | SourceHealthResult, threshold: number, observedAt: string): void {
  const result = "result" in source && source.result
    ? source.result
    : sourceResult("status" in source
      ? source
      : { ...(source as AlertPolicySource), now: (source as AlertPolicySource).now ?? observedAt });
  const id = sourceIdOf(result) ?? sourceIdOf(source);
  const parser = result.failureCounts.parser;
  const schema = result.failureCounts.schema;
  if (parser >= threshold) {
    pushCandidate(candidates, { kind: "PARSER_FAILURE_REPEAT", sourceId: id, severity: "WARNING", outage: false,
      qualityWarning: true, summary: `${id ?? "source"} has repeated parser failures (${parser}).`, reasons: ["PARSER_FAILURE"] });
  }
  if (schema >= threshold) {
    pushCandidate(candidates, { kind: "SCHEMA_FAILURE_REPEAT", sourceId: id, severity: "WARNING", outage: false,
      qualityWarning: true, summary: `${id ?? "source"} has repeated schema failures (${schema}).`, reasons: ["SCHEMA_FAILURE"] });
  }
  if (result.status === "CURRENT_OPERATIONAL_FAILURE") {
    if (result.operational.reasons.includes("COLLECTOR_OFFLINE")) {
      pushCandidate(candidates, { kind: "COLLECTOR_STALE", sourceId: id, severity: "CRITICAL", outage: true,
        qualityWarning: false, summary: `${id ?? "collector"} heartbeat is stale or inactive.`, reasons: ["COLLECTOR_OFFLINE"] });
    }
    pushCandidate(candidates, { kind: "INGESTION_FAILURE", sourceId: id, severity: "CRITICAL", outage: true,
      qualityWarning: false, summary: `${id ?? "source"} is currently unavailable: ${reasonSource(result)}.`,
      reasons: result.operational.reasons });
  } else if (result.status === "HISTORICAL_QUALITY_WARNING" && result.historical.warnings.length > 0 && parser < threshold && schema < threshold) {
    // Preserve quality visibility, but never promote it to an outage.
    pushCandidate(candidates, { kind: "QUALITY_WARNING", sourceId: id, severity: "WARNING", outage: false,
      qualityWarning: true, summary: `${id ?? "source"} has historical quality warnings.`, reasons: result.historical.warnings });
  }
}

function inspectCollector(candidates: Candidate[], input: CollectorAlertInput, nowMs: number, failureThreshold: number): void {
  const id = text(input.sourceId ?? input.source_id ?? input.id);
  const staleFlag = bool(input.stale) === true;
  const status = text(input.status)?.toUpperCase();
  const active = bool(input.active);
  const lastSeen = asTimestamp(input.lastSeenAt ?? input.last_seen_at);
  const threshold = finiteThreshold(input.staleAfterMinutes ?? input.stale_after_minutes, 10);
  const staleByTime = Boolean(lastSeen && nowMs - Date.parse(lastSeen) > threshold * 60_000);
  const stale = staleFlag || status === "STALE" || status === "OFFLINE" || active === false || staleByTime;
  if (stale) {
    pushCandidate(candidates, { kind: "COLLECTOR_STALE", sourceId: id, severity: "CRITICAL", outage: true,
      qualityWarning: false, summary: `${id ?? "collector"} heartbeat is stale or inactive.`, reasons: ["COLLECTOR_STALE"] });
  }
  const failures = Math.max(asNonNegative(input.consecutiveFailures ?? input.consecutive_failures), asNonNegative(input.ingestionFailures ?? input.ingestion_failures));
  if (failures >= failureThreshold) {
    pushCandidate(candidates, { kind: "INGESTION_FAILURE", sourceId: id, severity: "CRITICAL", outage: true,
      qualityWarning: false, summary: `${id ?? "collector"} reports ingestion failure${failures > 1 ? "s" : ""}.`, reasons: ["INGESTION_FAILURE"] });
  }
}

function inspectIngestion(candidates: Candidate[], input: IngestionAlertInput, failureThreshold: number): void {
  const id = text(input.sourceId ?? input.source_id ?? input.id);
  const status = text(input.status ?? input.outcome)?.toUpperCase();
  const failed = input.failed === true || status === "FAILED" || status === "FAILURE";
  const failures = Math.max(asNonNegative(input.consecutiveFailures ?? input.consecutive_failures), failed ? 1 : 0);
  if (failures >= failureThreshold) {
    pushCandidate(candidates, { kind: "INGESTION_FAILURE", sourceId: id, severity: "CRITICAL", outage: true,
      qualityWarning: false, summary: `${id ?? "ingestion"} reports ${failures} ingestion failure${failures > 1 ? "s" : ""}.`, reasons: ["INGESTION_FAILURE"] });
  }
}

function inspectCanary(candidates: Candidate[], report: TaoyuanCanaryReport | null | undefined): void {
  if (!report) return;
  const failClosed = report.status === "MULTIPAGE_FAIL_CLOSED";
  const pending = report.status === "NATURAL_MULTIPAGE_PENDING";
  const status = failClosed ? "CRITICAL" : "INFO";
  pushCandidate(candidates, { kind: "TAO_MULTIPAGE_CANARY", sourceId: report.source_id ?? "taoyuan-fire",
    severity: status, outage: failClosed, qualityWarning: !failClosed,
    summary: failClosed ? "Taoyuan multipage canary is fail-closed." : pending ? "Taoyuan multipage canary is pending confirmation." : "Taoyuan natural multipage canary succeeded.",
    reasons: report.reasons });
}

function inspectDisk(candidates: Candidate[], input: PiDiskAlertInput | null | undefined): void {
  if (!input) return;
  const free = asFinite(input.freePercent ?? input.free_percent);
  if (free === null) return;
  const warning = finiteThreshold(input.warningBelowPercent ?? input.warning_below_percent, DEFAULT_DISK_WARNING_PERCENT);
  const critical = finiteThreshold(input.criticalBelowPercent ?? input.critical_below_percent, DEFAULT_DISK_CRITICAL_PERCENT);
  if (free <= critical) {
    pushCandidate(candidates, { kind: "PI_DISK", sourceId: text(input.id) ?? "pi", severity: "CRITICAL", outage: true,
      qualityWarning: false, summary: `Pi disk free space is critically low (${free}%).`, reasons: ["PI_DISK_CRITICAL"] });
  } else if (free <= warning) {
    pushCandidate(candidates, { kind: "PI_DISK", sourceId: text(input.id) ?? "pi", severity: "WARNING", outage: false,
      qualityWarning: false, summary: `Pi disk free space is low (${free}%).`, reasons: ["PI_DISK_WARNING"] });
  }
}

function inspectTimers(candidates: Candidate[], timers: readonly TimerAlertInput[], nowMs: number): void {
  for (const timer of timers) {
    const id = text(timer.name ?? timer.id) ?? "timer";
    const inactive = bool(timer.inactive) === true || bool(timer.active) === false || bool(timer.enabled) === false;
    const trigger = asTimestamp(timer.lastTriggerAt ?? timer.last_trigger_at ?? timer.lastTrigger ?? timer.lastRunAt ?? timer.last_run_at);
    const threshold = finiteThreshold(timer.inactiveAfterMinutes ?? timer.inactive_after_minutes,
      finiteThreshold(timer.intervalMinutes ?? timer.interval_minutes, 10) * 2);
    const stale = Boolean(trigger && nowMs - Date.parse(trigger) > threshold * 60_000);
    if (inactive || stale || (!trigger && timer.active === true)) {
      pushCandidate(candidates, { kind: "TIMER_INACTIVE", sourceId: id, severity: "CRITICAL", outage: true,
        qualityWarning: false, summary: `${id} is inactive or has not run recently.`, reasons: ["TIMER_INACTIVE"] });
    }
  }
}

function isSuppressed(candidate: Candidate, key: string, input: OperationalAlertPolicyInput): boolean {
  if (input.suppress === true || input.suppression?.enabled === true) return true;
  const suppression = input.suppression;
  if (!suppression) return false;
  const keys = [...(suppression.keys ?? [])];
  const kinds = [...(suppression.kinds ?? [])];
  const sourceIds = [...(suppression.sourceIds ?? suppression.source_ids ?? [])];
  return keys.includes(key) || kinds.includes(candidate.kind) || (candidate.sourceId !== null && sourceIds.includes(candidate.sourceId));
}

function priorEntry(entries: readonly AlertPolicyStateEntry[], key: string): AlertPolicyStateEntry | undefined {
  return entries.find((entry) => entry.key === key);
}

/** Evaluate operational alerts without any external notification side effect. */
export function evaluateOperationalAlertPolicy(input: OperationalAlertPolicyInput = {}): OperationalAlertPolicyResult {
  const observedAt = requireNow(input.now);
  const nowMs = Date.parse(observedAt);
  const repeatedThreshold = Math.max(1, Math.floor(finiteThreshold(input.repeatedFailureThreshold, DEFAULT_REPEATED_FAILURE_THRESHOLD)));
  const cooldownMinutes = finiteThreshold(input.cooldownMinutes, DEFAULT_COOLDOWN_MINUTES);
  const candidates: Candidate[] = [];
  const sources = [...list(input.sources), ...list(input.source), ...list(input.sourceHealth)];
  for (const source of sources) {
    try { inspectSource(candidates, source, repeatedThreshold, observedAt); } catch {
      // A malformed source must not prevent independent collector/Pi signals.
    }
  }
  for (const collector of list(input.collector)) inspectCollector(candidates, collector, nowMs, repeatedThreshold);
  for (const ingestion of list(input.ingestion)) inspectIngestion(candidates, ingestion, repeatedThreshold);
  inspectCanary(candidates, input.taoyuanCanary ?? input.canary);
  inspectDisk(candidates, input.disk ?? input.pi?.disk);
  inspectTimers(candidates, input.timers ?? input.pi?.timers ?? [], nowMs);

  const previous = input.previous ?? input.state;
  const priorEntries = activeStateEntries(previous);
  const alerts: OperationalAlert[] = [];
  const emittedAlerts: OperationalAlert[] = [];
  const nextEntries: AlertPolicyStateEntry[] = [];
  const emittedAt: Record<string, string> = { ...(previous?.emittedAt ?? {}) };
  for (const candidate of candidates) {
    const key = candidateKey(candidate);
    const prior = priorEntry(priorEntries, key);
    const lastEmittedAt = prior?.lastEmittedAt ?? emittedAt[key] ?? null;
    const withinCooldown = Boolean(lastEmittedAt && nowMs - Date.parse(lastEmittedAt) < cooldownMinutes * 60_000);
    const suppressed = isSuppressed(candidate, key, input);
    const deduplicated = Boolean(prior && withinCooldown && prior.severity === candidate.severity);
    const shouldEmit = !suppressed && !deduplicated;
    const alert: OperationalAlert = { key, dedupeKey: key, kind: candidate.kind, state: "ACTIVE", severity: candidate.severity, level: candidate.severity,
      sourceId: candidate.sourceId, outage: candidate.outage, qualityWarning: candidate.qualityWarning, summary: candidate.summary,
      observedAt, reasons: candidate.reasons, suppressed, deduplicated };
    alerts.push(alert);
    nextEntries.push({ key, severity: candidate.severity, firstSeenAt: prior?.firstSeenAt ?? observedAt, lastSeenAt: observedAt,
      lastEmittedAt: shouldEmit ? observedAt : lastEmittedAt });
    if (shouldEmit) {
      emittedAlerts.push(alert);
      emittedAt[key] = observedAt;
    }
  }
  for (const prior of priorEntries) {
    if (candidates.some((candidate) => candidateKey(candidate) === prior.key)) continue;
    const key = prior.key;
    const keyParts = prior.key.split(":");
    const kind = keyParts[0] as OperationalAlertKind;
    const sourceId = keyParts.slice(1).join(":") === "global" ? null : keyParts.slice(1).join(":");
    const recoveryCandidate: Candidate = { kind, sourceId, severity: "INFO", outage: kind !== "PARSER_FAILURE_REPEAT" && kind !== "SCHEMA_FAILURE_REPEAT" && kind !== "QUALITY_WARNING",
      qualityWarning: kind === "PARSER_FAILURE_REPEAT" || kind === "SCHEMA_FAILURE_REPEAT" || kind === "QUALITY_WARNING",
      summary: `${sourceId ?? "monitor"} recovered from ${kind.toLowerCase().replaceAll("_", " ")}.`, reasons: ["RECOVERY"] };
    const suppressed = isSuppressed(recoveryCandidate, key, input);
    const recovered: OperationalAlert = { key, dedupeKey: key, kind, state: "RECOVERED", severity: "RECOVERED", level: "RECOVERED", sourceId,
      outage: recoveryCandidate.outage, qualityWarning: recoveryCandidate.qualityWarning, summary: recoveryCandidate.summary,
      observedAt, reasons: recoveryCandidate.reasons, suppressed, deduplicated: false };
    alerts.push(recovered);
    if (!suppressed) emittedAlerts.push(recovered);
    delete emittedAt[key];
  }
  return {
    alerts,
    emittedAlerts,
    notifications: [],
    activeAlerts: alerts.filter((alert) => alert.state === "ACTIVE"),
    recoveredAlerts: alerts.filter((alert) => alert.state === "RECOVERED"),
    state: { active: nextEntries, emittedAt },
    externalNotificationsEnabled: false,
    notificationsEnabled: false,
    externalNotificationEnabled: false,
    suppressedCount: alerts.filter((alert) => alert.suppressed).length,
    deduplicatedCount: alerts.filter((alert) => alert.deduplicated).length,
  };
}

export const evaluateOperationalAlerts = evaluateOperationalAlertPolicy;
export const buildOperationalAlertPolicy = evaluateOperationalAlertPolicy;
export const evaluateAlertPolicy = evaluateOperationalAlertPolicy;
export const evaluateOperationalAlert = evaluateOperationalAlertPolicy;
export type AlertPolicyInput = OperationalAlertPolicyInput;
export type AlertPolicyResult = OperationalAlertPolicyResult;
