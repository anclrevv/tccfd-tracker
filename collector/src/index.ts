import { networkErrorKind } from "../../src/collector/network-error.ts";
import { fetchCollectorSource } from "./fetch-source.ts";
import { COLLECTOR_SOURCE_IDS, readCollectorConfig } from "./config.ts";
import { submitObservation, submitStatus } from "./submit.ts";
import { runStaggered } from "./scheduler.ts";
import { isPenghuUnverifiedEmpty } from "./penghu-empty.ts";

const args = process.argv.slice(2);
const dryRun = args.includes("--dry-run");
const once = args.includes("--run-once");
const all = args.includes("--all");
const sourceIndex = args.indexOf("--source");
const sourceId = sourceIndex >= 0 ? args[sourceIndex + 1] : null;
if (all && (!dryRun || sourceId)) throw new Error("--all is available only with --dry-run and without --source");
const config = readCollectorConfig(process.env, dryRun,
  sourceId ? [sourceId] : all ? COLLECTOR_SOURCE_IDS : undefined);

async function runSource(id: string): Promise<void> {
  let result;
  try {
    result = await fetchCollectorSource(id);
  } catch (error) {
    const kind = (id === "taitung-fire" || id === "keelung-fire") && error instanceof TypeError && error.message === "fetch failed"
      ? networkErrorKind(error)
      : error instanceof Error ? error.message.slice(0, 80) : "UNKNOWN";
    console.error(JSON.stringify({ event: "collector_fetch_failed", source_id: id, error_kind: kind }));
    if (!dryRun) await submitStatus(config, id, "FETCH_FAILURE", kind);
    throw error;
  }
  console.log(JSON.stringify({ event: "collector_fetch", source_id: id, status: result.httpStatus,
    duration_ms: result.durationMs, content_type: result.contentType,
    final_url: result.finalUrl, body_bytes: result.bodyBytes, body_sha256: result.bodySha256,
    dry_run: dryRun }));
  if (id === "penghu-fire" && isPenghuUnverifiedEmpty(result.body)) {
    console.log(JSON.stringify({ event: "collector_empty_unverified", source_id: id }));
    return;
  }
  if (!dryRun) {
    await submitObservation(config, result);
    await submitStatus(config, id, "HEARTBEAT");
  }
}

if (sourceId) {
  if (!config.sourceIds.includes(sourceId)) throw new Error(`Source is not configured: ${sourceId}`);
  await runSource(sourceId);
} else if (once || all) {
  // One systemd timer invocation handles the current snapshot only; no replay
  // after downtime. Independent staggered tasks prevent one timeout delaying all.
  const results = await runStaggered(config.sourceIds, runSource);
  if (results.some((result) => result.status === "rejected")) throw new Error("One or more collector sources failed");
} else {
  throw new Error("Use --source <id> --dry-run, or --run-once");
}
