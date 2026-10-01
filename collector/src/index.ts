import { fetchCollectorSource } from "./fetch-source.ts";
import { readCollectorConfig } from "./config.ts";
import { submitObservation, submitStatus } from "./submit.ts";

const args = process.argv.slice(2);
const dryRun = args.includes("--dry-run");
const once = args.includes("--run-once");
const sourceIndex = args.indexOf("--source");
const sourceId = sourceIndex >= 0 ? args[sourceIndex + 1] : null;
const config = readCollectorConfig(process.env, dryRun);

async function runSource(id: string): Promise<void> {
  let result;
  try {
    result = await fetchCollectorSource(id);
  } catch (error) {
    const kind = error instanceof Error ? error.message.slice(0, 80) : "UNKNOWN";
    console.error(JSON.stringify({ event: "collector_fetch_failed", source_id: id, error_kind: kind }));
    if (!dryRun) await submitStatus(config, id, "FETCH_FAILURE", kind);
    throw error;
  }
  console.log(JSON.stringify({ event: "collector_fetch", source_id: id, status: result.httpStatus,
    duration_ms: result.durationMs, content_type: result.contentType,
    body_bytes: result.bodyBytes, body_sha256: result.bodySha256, dry_run: dryRun }));
  if (!dryRun) {
    await submitObservation(config, result);
    await submitStatus(config, id, "HEARTBEAT");
  }
}

if (sourceId) {
  if (!config.sourceIds.includes(sourceId)) throw new Error(`Source is not configured: ${sourceId}`);
  await runSource(sourceId);
} else if (once) {
  // One systemd timer invocation handles the current snapshot only; no replay
  // after downtime. Independent staggered tasks prevent one timeout delaying all.
  const cycle = config.sourceIds.map((id, index) => new Promise<void>((resolve, reject) => {
    setTimeout(() => { void runSource(id).then(resolve, reject); }, index * 8_000);
  }));
  const results = await Promise.allSettled(cycle);
  if (results.some((result) => result.status === "rejected")) throw new Error("One or more collector sources failed");
} else {
  throw new Error("Use --source <id> --dry-run, or --run-once");
}
