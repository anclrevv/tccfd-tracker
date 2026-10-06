import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const diagnostic = JSON.parse(readFileSync(resolve("tpe-diagnostic/wrangler.jsonc"), "utf8"));
const production = JSON.parse(readFileSync(resolve("wrangler.production.jsonc"), "utf8"));
const binding = diagnostic.d1_databases?.[0];
const productionId = production.d1_databases?.find((item) => item.binding === "DB")?.database_id;
const validId = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu.test(binding?.database_id ?? "");
const checks = {
  separate_worker: diagnostic.name === "tccfd-tpe-diagnostic" && diagnostic.name !== production.name,
  separate_d1: binding?.database_name === "tccfd-tpe-diagnostic" && validId && binding.database_id !== productionId,
  no_public_route: diagnostic.workers_dev === false && diagnostic.preview_urls === false &&
    diagnostic.route === undefined && diagnostic.routes === undefined,
  cloudflare_cron_disabled: Array.isArray(diagnostic.triggers?.crons) && diagnostic.triggers.crons.length === 0,
  no_production_vars: diagnostic.vars === undefined && diagnostic.secrets === undefined,
  diagnostic_entry: diagnostic.main === "worker.ts",
  diagnostic_migrations: binding?.migrations_dir === "migrations",
};
for (const [key, passed] of Object.entries(checks)) console.log(`${key}: ${passed ? "PASS" : "FAIL"}`);
if (Object.values(checks).some((passed) => !passed)) process.exitCode = 1;
