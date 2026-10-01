import { readFile } from "node:fs/promises";
import process from "node:process";
import { spawn } from "node:child_process";

function parseArgs(argv) {
  const args = { config: "wrangler.production.jsonc", remote: false, database: null };
  for (let index = 0; index < argv.length; index += 1) {
    const value = argv[index];
    if (value === "--remote") args.remote = true;
    else if (value === "--local") args.remote = false;
    else if (value === "--config" && argv[index + 1]) args.config = argv[++index];
    else if (value === "--database" && argv[index + 1]) args.database = argv[++index];
    else if (value === "--help") {
      console.log("Usage: pnpm source:quality [--remote|--local] [--config path] [--database name]");
      process.exit(0);
    }
  }
  return args;
}

function parseJsonc(text) {
  return JSON.parse(text
    .replace(/\/\*[\s\S]*?\*\//gu, "")
    .replace(/(^|\s)\/\/.*$/gmu, "$1"));
}

const SQL = `
WITH source_ids AS (
  SELECT source_id FROM crawler_runs WHERE source_id IS NOT NULL
  UNION SELECT source_id FROM cases WHERE source_id IS NOT NULL
  UNION SELECT source_id FROM geocode_cache WHERE source_id IS NOT NULL
),
metrics AS (
  SELECT
    s.source_id,
    (SELECT COUNT(*) FROM crawler_runs r WHERE r.source_id = s.source_id AND r.outcome != 'SKIPPED') AS crawler_runs,
    (SELECT COUNT(*) FROM crawler_runs r WHERE r.source_id = s.source_id AND r.outcome = 'COMPLETED') AS successful_runs,
    (SELECT COUNT(*) FROM crawler_runs r WHERE r.source_id = s.source_id AND r.outcome = 'FAILED') AS failed_runs,
    (SELECT COUNT(*) FROM crawler_runs r WHERE r.source_id = s.source_id AND r.error_type = 'ParserStructureError') AS parser_failures,
    (SELECT MAX(r.finished_at) FROM crawler_runs r WHERE r.source_id = s.source_id AND r.success = 1) AS last_successful_crawl,
    (SELECT r.row_count FROM crawler_runs r WHERE r.source_id = s.source_id AND r.success = 1 ORDER BY r.id DESC LIMIT 1) AS last_row_count,
    (SELECT AVG(r.duration_ms) FROM crawler_runs r WHERE r.source_id = s.source_id AND r.outcome = 'COMPLETED') AS average_duration_ms,
    (SELECT r.parser_version FROM crawler_runs r WHERE r.source_id = s.source_id ORDER BY r.id DESC LIMIT 1) AS parser_version,
    (SELECT r.adapter_id FROM crawler_runs r WHERE r.source_id = s.source_id ORDER BY r.id DESC LIMIT 1) AS adapter_id,
    (SELECT COUNT(*) FROM cases c WHERE c.source_id = s.source_id AND c.listing_state = 'ACTIVE') AS active_cases,
    (SELECT COUNT(*) FROM case_events e JOIN cases c ON c.id = e.case_id WHERE c.source_id = s.source_id AND e.event_type = 'CASE_CREATED') AS created_cases,
    (SELECT COUNT(*) FROM case_events e JOIN cases c ON c.id = e.case_id WHERE c.source_id = s.source_id AND e.event_type = 'STATUS_CHANGED') AS status_changes,
    (SELECT COUNT(*) FROM case_events e JOIN cases c ON c.id = e.case_id WHERE c.source_id = s.source_id AND e.event_type = 'CASE_NOT_LISTED') AS not_listed_events,
    (SELECT COUNT(*) FROM cases c WHERE c.source_id = s.source_id AND c.normalized_status = 'UNKNOWN') AS unknown_status_count,
    (SELECT group_concat(raw_status, ' | ') FROM (SELECT DISTINCT c.raw_status AS raw_status FROM cases c WHERE c.source_id = s.source_id AND c.normalized_status = 'UNKNOWN' AND c.raw_status IS NOT NULL ORDER BY c.raw_status LIMIT 20)) AS unknown_raw_statuses,
    (SELECT COUNT(*) FROM geocode_cache g WHERE g.source_id = s.source_id AND g.status = 'FOUND') AS geocode_found,
    (SELECT COUNT(*) FROM geocode_cache g WHERE g.source_id = s.source_id AND g.status = 'NOT_FOUND') AS geocode_not_found,
    (SELECT COUNT(*) FROM geocode_cache g WHERE g.source_id = s.source_id AND g.status = 'FAILED') AS geocode_failed
  FROM source_ids s
)
SELECT * FROM metrics ORDER BY source_id;
`;

const args = parseArgs(process.argv.slice(2));
const configText = await readFile(args.config, "utf8");
const config = parseJsonc(configText);
const database = args.database ?? config.d1_databases?.find((item) => item?.binding === "DB")?.database_name;
if (!database) {
  console.error("Could not determine a D1 database; pass --database explicitly.");
  process.exit(1);
}

const command = ["exec", "wrangler", "d1", "execute", database, "--config", args.config, args.remote ? "--remote" : "--local", "--json", "--yes", "--command", SQL];
const child = spawn("pnpm", command, { stdio: "inherit", env: process.env });
child.on("exit", (code, signal) => process.exit(code ?? (signal ? 1 : 0)));
