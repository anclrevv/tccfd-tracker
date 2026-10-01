import type { AppConfig } from "../config";
import type { SourceDefinition } from "./types";

// Registry transport describes a verified capability. This explicit runtime
// allowlist is the cutover switch; until then the existing direct schedule is
// preserved, even for a collector-capable source.
export function activeTransport(config: AppConfig, source: SourceDefinition): "DIRECT" | "COLLECTOR" {
  return config.collectorEnabled && config.collectorSourceIds.includes(source.id) ? "COLLECTOR" : "DIRECT";
}

export function isSourceScheduled(source: SourceDefinition, scheduledTime: Date): boolean {
  const minute = Math.floor(scheduledTime.getTime() / 60_000);
  return minute % source.crawl.intervalMinutes === source.crawl.offsetMinutes;
}

export function scheduledSources(config: AppConfig, scheduledTime: Date): readonly SourceDefinition[] {
  const due = config.ingestSources
    .filter((source) => activeTransport(config, source) === "DIRECT" && isSourceScheduled(source, scheduledTime))
    .sort((left, right) => left.crawl.intervalMinutes - right.crawl.intervalMinutes || left.id.localeCompare(right.id));
  if (due.length <= config.maxSourcesPerInvocation) return due;

  // Keep every-minute sources on cadence, then rotate the remaining due
  // sources. A plain sorted slice would permanently starve later source IDs.
  const everyMinute = due.filter((source) => source.crawl.intervalMinutes === 1);
  const selected = everyMinute.slice(0, config.maxSourcesPerInvocation);
  const capacity = config.maxSourcesPerInvocation - selected.length;
  if (capacity <= 0) return selected;

  const rotating = due.filter((source) => source.crawl.intervalMinutes !== 1);
  const epochMinute = Math.floor(scheduledTime.getTime() / 60_000);
  const start = rotating.length === 0 ? 0 : epochMinute % rotating.length;
  for (let index = 0; index < Math.min(capacity, rotating.length); index += 1) {
    selected.push(rotating[(start + index) % rotating.length]!);
  }
  return selected;
}
