import { readFileSync } from "node:fs";

const path = process.argv[2];
const allowPlaceholder = process.argv.includes("--allow-placeholder");
if (!path) throw new Error("Pass the staging Wrangler config path");
const config = JSON.parse(readFileSync(path, "utf8"));
const vars = config.vars ?? {};
const db = config.d1_databases?.[0];
if (config.name !== "tcfd-tracker-collector-staging" || config.main !== "src/index.ts") throw new Error("Not the collector staging Worker");
if (config.routes || config.route || config.triggers?.crons?.length) throw new Error("Staging must have no production route or Cron");
if (!db || config.d1_databases.length !== 1 || db.binding !== "DB" || db.database_name !== "tcfd-tracker-collector-staging") {
  throw new Error("Staging requires exactly its isolated D1 binding");
}
if (!allowPlaceholder && db.database_id === "11111111-1111-1111-1111-111111111111") {
  throw new Error("Replace the staging-only D1 placeholder before remote deployment");
}
if (db.database_id === "00000000-0000-0000-0000-000000000000") throw new Error("Local/production placeholder is not a staging D1");
if (vars.ENVIRONMENT !== "collector-staging" || vars.PUBLIC_SOURCE_IDS !== "none" ||
    vars.TELEGRAM_ENABLED !== "false" || vars.COLLECTOR_ENABLED !== "true" ||
    vars.INGEST_SOURCE_IDS !== "tainan-fire" || vars.COLLECTOR_SOURCE_IDS !== "tainan-fire") {
  throw new Error("Staging canary must ingest only TNN, expose no public source and disable Telegram");
}
if (config.workers_dev !== true || config.preview_urls !== false) throw new Error("Staging endpoint policy changed");
console.log(JSON.stringify({ staging_config: "valid", worker: config.name, d1_name: db.database_name,
  collector_source_ids: vars.COLLECTOR_SOURCE_IDS, public_source_ids: vars.PUBLIC_SOURCE_IDS,
  telegram_enabled: vars.TELEGRAM_ENABLED, placeholder: allowPlaceholder }));
