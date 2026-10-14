/**
 * Small runtime orchestration boundary for operational alert delivery.
 *
 * Policy evaluation stays outside this module. The runtime only persists the
 * supplied observations and, when explicitly enabled with a token-free
 * sender, drains due outbox work. Feature-off runs still persist observations
 * so bootstrap state is durable and enabling delivery later does not page for
 * an outage that pre-dates the feature.
 */

import type { OperationalAlert } from "../monitoring/alert-policy";
import {
  enqueueOperationalAlerts,
  processOperationalAlertOutbox,
  type EnqueueOperationalAlertsOptions,
  type EnqueueOperationalAlertsResult,
  type ProcessOperationalAlertOutboxOptions,
  type ProcessOperationalAlertOutboxResult,
} from "./outbox";

export interface OperationalAlertRuntimeOptions
  extends Omit<EnqueueOperationalAlertsOptions, "externalDeliveryEnabled"> {
  /** Delivery is opt-in; the default is false. */
  enabled?: boolean;
  sender?: ProcessOperationalAlertOutboxOptions["sender"];
  destination?: string;
  /** Persist only when false; otherwise drain due work when a sender exists. */
  process?: boolean;
  processing?: Omit<ProcessOperationalAlertOutboxOptions, "sender" | "destination" | "externalDeliveryEnabled">;
}

export interface OperationalAlertRuntimeResult {
  externalDeliveryEnabled: boolean;
  enqueue: EnqueueOperationalAlertsResult;
  processing: ProcessOperationalAlertOutboxResult | null;
}

/** Persist observations and optionally process the token-free outbox. */
export async function runOperationalAlertRuntime(
  db: D1Database,
  alerts: readonly OperationalAlert[],
  options: OperationalAlertRuntimeOptions = {},
): Promise<OperationalAlertRuntimeResult> {
  const enabled = options.enabled === true;
  const enqueueOptions: EnqueueOperationalAlertsOptions = { externalDeliveryEnabled: enabled };
  if (options.now !== undefined) enqueueOptions.now = options.now;
  if (options.cooldownMs !== undefined) enqueueOptions.cooldownMs = options.cooldownMs;
  if (options.bootstrap !== undefined) enqueueOptions.bootstrap = options.bootstrap;
  if (options.retryBaseMs !== undefined) enqueueOptions.retryBaseMs = options.retryBaseMs;
  if (options.retryMaxMs !== undefined) enqueueOptions.retryMaxMs = options.retryMaxMs;
  const enqueue = await enqueueOperationalAlerts(db, alerts, enqueueOptions);

  if (!enabled || options.process === false || !options.sender || !options.destination) {
    return { externalDeliveryEnabled: enabled, enqueue, processing: null };
  }

  const processing = await processOperationalAlertOutbox(db, {
    ...options.processing,
    sender: options.sender,
    destination: options.destination,
    externalDeliveryEnabled: true,
  });
  return { externalDeliveryEnabled: true, enqueue, processing };
}

export const executeOperationalAlertRuntime = runOperationalAlertRuntime;
