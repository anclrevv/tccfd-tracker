import { readFile } from "node:fs/promises";
import process from "node:process";

const configPath = process.argv[2] ?? "wrangler.production.jsonc";

function fail(message) {
  console.error(`Production config check failed: ${message}`);
  process.exitCode = 1;
}

let config;
try {
  config = JSON.parse(await readFile(configPath, "utf8"));
} catch (error) {
  const detail = error instanceof Error ? error.message : String(error);
  fail(`cannot read ${configPath}: ${detail}`);
  process.exit();
}

const vars = config.vars ?? {};
const databases = Array.isArray(config.d1_databases) ? config.d1_databases : [];
const database = databases.find((candidate) => candidate?.binding === "DB");
const databaseId = database?.database_id ?? "";
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;

if (config.name !== "tcfd-tracker") fail("name must be tcfd-tracker");
if (vars.ENVIRONMENT !== "production") fail("ENVIRONMENT must be production");
const reviewedIngestOrder = [
  "taichung-fire", "changhua-fire", "keelung-fire", "hsinchu-city-fire", "miaoli-fire", "nantou-fire",
  "yunlin-fire", "tainan-fire", "kaohsiung-fire", "yilan-fire", "chiayi-city-fire", "chiayi-county-fire",
  "taitung-fire", "taoyuan-fire", "taipei-fire", "penghu-fire",
];
const currentIngestCount = 13;
const ingestSourceIds = (vars.INGEST_SOURCE_IDS ?? "").split(",").map((source) => source.trim()).filter(Boolean);
const expectedIngestPrefix = reviewedIngestOrder.slice(0, ingestSourceIds.length);
if (ingestSourceIds.length < currentIngestCount || ingestSourceIds.join(",") !== expectedIngestPrefix.join(",")) {
  fail(`INGEST_SOURCE_IDS must be a reviewed cumulative shadow prefix: ${reviewedIngestOrder.join(",")}`);
}
const reviewedCollectorOrder = [
  "tainan-fire", "kaohsiung-fire", "yilan-fire", "keelung-fire", "hsinchu-city-fire",
  "miaoli-fire", "yunlin-fire", "chiayi-city-fire", "chiayi-county-fire", "taitung-fire",
  "taoyuan-fire", "taipei-fire", "penghu-fire",
];
const currentCollectorCount = 10;
const collectorSourceIds = (vars.COLLECTOR_SOURCE_IDS ?? "").split(",").map((source) => source.trim()).filter(Boolean);
const expectedCollectorPrefix = reviewedCollectorOrder.slice(0, collectorSourceIds.length);
if (vars.COLLECTOR_ENABLED !== "true") fail("COLLECTOR_ENABLED must preserve the reviewed production collector rollout");
if (collectorSourceIds.length < currentCollectorCount || collectorSourceIds.join(",") !== expectedCollectorPrefix.join(",")) {
  fail(`COLLECTOR_SOURCE_IDS must be a reviewed cumulative Collector prefix: ${reviewedCollectorOrder.join(",")}`);
}
// Promotions are deliberately cumulative and ordered. This keeps the deployment
// guard fail-closed while allowing a reviewed source to be made public without
// weakening the production configuration check for arbitrary registry entries.
const reviewedPublicPromotionOrder = [
  "taichung-fire", "nantou-fire", "changhua-fire", "tainan-fire",
  "kaohsiung-fire", "yilan-fire", "keelung-fire", "hsinchu-city-fire",
  "miaoli-fire", "yunlin-fire", "chiayi-county-fire", "taitung-fire", "taipei-fire",
  "taoyuan-fire", "chiayi-city-fire", "penghu-fire",
];
const publicSourceIds = (vars.PUBLIC_SOURCE_IDS ?? "").split(",").map((source) => source.trim()).filter(Boolean);
const expectedPublicPrefix = reviewedPublicPromotionOrder.slice(0, publicSourceIds.length);
if (publicSourceIds.length < 2 || publicSourceIds.join(",") !== expectedPublicPrefix.join(",")) {
  fail(`PUBLIC_SOURCE_IDS must be a reviewed cumulative promotion prefix: ${reviewedPublicPromotionOrder.join(",")}`);
}
if (publicSourceIds.some((source) => !ingestSourceIds.includes(source))) fail("Public sources must also be ingest-enabled");
if (publicSourceIds.includes("taipei-fire") && !collectorSourceIds.includes("taipei-fire")) {
  fail("Public Taipei requires the reviewed Collector transport");
}
for (const source of ["taoyuan-fire", "chiayi-city-fire", "penghu-fire"]) {
  if (publicSourceIds.includes(source) && !collectorSourceIds.includes(source)) {
    fail(`Public ${source} requires the reviewed Collector transport`);
  }
}
if (!/^\d+$/u.test(vars.MAX_SOURCES_PER_INVOCATION ?? "") || Number(vars.MAX_SOURCES_PER_INVOCATION) > 3) {
  fail("MAX_SOURCES_PER_INVOCATION must be a bounded integer no greater than 3");
}
if (vars.CRAWL_MAX_PAGES !== "5") fail("CRAWL_MAX_PAGES must use the paid-plan five-page bounded budget");
if (vars.CRAWL_TIMEOUT_MS !== "30000") fail("CRAWL_TIMEOUT_MS must be 30000ms for the reviewed DTS shadow egress budget");
if (!Number.isInteger(config.limits?.cpu_ms) || config.limits.cpu_ms < 100 || config.limits.cpu_ms > 1_000) {
  fail("limits.cpu_ms must be an explicit 100-1000ms production safety ceiling");
}
if (vars.TELEGRAM_ENABLED !== "false") fail("TELEGRAM_ENABLED must remain false for this deployment phase");
if (vars.MONITORING_EVALUATION_ENABLED !== undefined && !["true", "false"].includes(vars.MONITORING_EVALUATION_ENABLED)) {
  fail("MONITORING_EVALUATION_ENABLED must be true or false when configured");
}
if (vars.ARCHIVE_LOGIN_ENABLED !== undefined && vars.ARCHIVE_LOGIN_ENABLED !== "false" && vars.ARCHIVE_LOGIN_ENABLED !== "true") {
  fail("ARCHIVE_LOGIN_ENABLED must be true or false when configured");
}
if (vars.ARCHIVE_LOGIN_ENABLED === "true" && !/^[a-zA-Z0-9_.-]{3,64}$/u.test(vars.ARCHIVE_LOGIN_USERNAME ?? "")) {
  fail("ARCHIVE_LOGIN_USERNAME must be a reviewed account name");
}
if (Object.hasOwn(vars, "ARCHIVE_LOGIN_PASSWORD_HASH") || Object.hasOwn(vars, "ARCHIVE_LOGIN_PEPPER_KEY") || Object.hasOwn(vars, "ARCHIVE_LOGIN_RATE_KEY")) {
  fail("Archive password verifier, pepper key and rate key must be Wrangler Secrets, not vars");
}
if (!['ROAD', 'DISTRICT'].includes(vars.PUBLIC_LOCATION_PRECISION)) {
  fail("PUBLIC_LOCATION_PRECISION must be ROAD or DISTRICT for the public deployment baseline");
}
if (!database) fail("a D1 binding named DB is required");
if (!uuidPattern.test(databaseId) || databaseId === "00000000-0000-0000-0000-000000000000") {
  fail("replace the D1 database_id placeholder with the real production database UUID");
}
if (!database?.database_name || database.database_name === "tcfd-tracker-local") {
  fail("use a dedicated production D1 database name");
}
if (!Array.isArray(config.triggers?.crons) || !config.triggers.crons.includes("* * * * *")) {
  fail("the one-minute Cron Trigger is missing");
}
if (Object.hasOwn(vars, "TELEGRAM_BOT_TOKEN") || Object.hasOwn(vars, "TELEGRAM_CHANNEL_ID")) {
  fail("Telegram credentials must never be stored in vars");
}

if (process.exitCode) process.exit();

console.log(JSON.stringify({
  status: "ready_for_dry_run",
  worker: config.name,
  environment: vars.ENVIRONMENT,
  database: database.database_name,
  telegram_enabled: false,
  public_location_precision: vars.PUBLIC_LOCATION_PRECISION,
  cron: config.triggers.crons,
}));
