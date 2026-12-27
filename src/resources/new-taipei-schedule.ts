import { sha256Hex } from "../collector/protocol";
import { fetchNwtOfficialResource, NwtResourceError } from "./new-taipei";
import { persistNwtSnapshot } from "./new-taipei-ingest";

export async function collectNwtIfDue(
  env: Pick<Env, "DB"> & { NWT_RESOURCE_CRON_ENABLED?: string },
  scheduledTime: Date,
  fetcher: typeof fetch = fetch,
): Promise<void> {
  if (env.NWT_RESOURCE_CRON_ENABLED !== "true" || scheduledTime.getUTCMinutes() % 5 !== 0) return;
  const event = "nwt_resource_collection";
  try {
    const { snapshot, raw } = await fetchNwtOfficialResource(fetcher, Date.now());
    const digest = await sha256Hex(new TextEncoder().encode(raw));
    const result = await persistNwtSnapshot(env.DB, snapshot, digest, Date.now());
    console.info({ event, result: result.results.length ? "stored" : "superseded",
      observed_at: snapshot.observed_at, hospitals: snapshot.hospitals.length });
  } catch (error) {
    console.warn({ event, failure: error instanceof NwtResourceError ? error.kind : "PERSISTENCE" });
  }
}
