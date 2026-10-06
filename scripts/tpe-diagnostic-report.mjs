import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const remote = !process.argv.includes("--local");
const config = resolve(root, "tpe-diagnostic/wrangler.jsonc");
const wrangler = resolve(root, "node_modules/wrangler/bin/wrangler.js");

function query(sql) {
  const result = spawnSync(process.execPath, [wrangler, "d1", "execute", "tccfd-tpe-diagnostic",
    "--config", config, remote ? "--remote" : "--local", "--json", "--command", sql],
  { cwd: root, encoding: "utf8", maxBuffer: 4_000_000 });
  if (result.status !== 0) throw new Error(result.stderr || result.stdout || "Wrangler D1 query failed");
  const parsed = JSON.parse(result.stdout);
  if (parsed.some((item) => !item.success)) throw new Error("D1 report query failed");
  return parsed.flatMap((item) => item.results ?? []);
}

const observations = query(`SELECT MIN(fetched_at) first_at,MAX(fetched_at) last_at,COUNT(*) observations,
  COALESCE(SUM(CASE WHEN outcome='VALID_RESPONSE' THEN 1 ELSE 0 END),0) valid,
  COALESCE(SUM(CASE WHEN outcome='FAILED' THEN 1 ELSE 0 END),0) failures,
  COALESCE(SUM(CASE WHEN outcome='CONTRACT_CHANGED' THEN 1 ELSE 0 END),0) contract_changed,
  COALESCE(SUM(CASE WHEN row_count>0 AND outcome='VALID_RESPONSE' THEN 1 ELSE 0 END),0) non_empty,
  COALESCE(SUM(row_count),0) row_instances,
  COALESCE(SUM(CASE WHEN total=0 AND row_count=0 THEN 1 ELSE 0 END),0) valid_empty_candidates
  FROM observations`)[0];
const daily = query(`SELECT substr(fetched_at,1,10) day,COUNT(*) observations,
  SUM(CASE WHEN outcome='VALID_RESPONSE' THEN 1 ELSE 0 END) valid,
  SUM(CASE WHEN outcome='FAILED' THEN 1 ELSE 0 END) failures,
  COALESCE(SUM(row_count),0) row_instances FROM observations GROUP BY day ORDER BY day`);
const kinds = query(`SELECT kind,COUNT(*) count FROM diagnostic_signals GROUP BY kind ORDER BY kind`);
const collisionLevels = query(`SELECT json_extract(details_json,'$.level') candidate_level,COUNT(*) collision_groups,
  SUM(json_extract(details_json,'$.count')) colliding_rows
  FROM diagnostic_signals WHERE kind='DIAG_COLLISION' GROUP BY candidate_level ORDER BY candidate_level`);
const errors = query(`SELECT error_code,COUNT(*) count FROM observations WHERE error_code IS NOT NULL GROUP BY error_code ORDER BY count DESC`);
const fingerprints = query(`SELECT schema_fingerprint,MIN(fetched_at) first_at,MAX(fetched_at) last_at,COUNT(*) observations,
  MAX(top_keys_json) top_keys_json,MAX(row_keys_json) row_keys_json
  FROM observations WHERE schema_fingerprint IS NOT NULL GROUP BY schema_fingerprint ORDER BY first_at`);
const distinct = query(`SELECT COUNT(*) distinct_c4_candidates FROM candidate_state`)[0];
const pinned = query(`SELECT kind,COUNT(*) count FROM pinned_evidence GROUP BY kind ORDER BY kind`);
const transitions = query(`SELECT json_extract(details_json,'$.before') from_status,
  json_extract(details_json,'$.after') to_status,COUNT(*) count FROM diagnostic_signals
  WHERE kind='DIAG_STATUS_CHANGED' GROUP BY from_status,to_status ORDER BY count DESC`);
const signal = Object.fromEntries(kinds.map((item) => [item.kind, item.count]));
const c4Collision = collisionLevels.find((item) => item.candidate_level === 4)?.collision_groups ?? 0;
const verdict = c4Collision ? "TPE_COMPOSITE_REJECTED" : signal.TPE_OFFICIAL_ID_CANDIDATE
  ? "TPE_OFFICIAL_ID_DISCOVERED" : "TPE_IDENTITY_STILL_BLOCKED";
const candidateVerdicts = Object.fromEntries([1, 2, 3, 4].map((level) => [
  `C${level}`, collisionLevels.some((item) => item.candidate_level === level)
    ? "REJECTED_COLLISION_OBSERVED" : "UNPROVEN_NO_OBSERVED_COLLISION",
]));

console.log(JSON.stringify({ mode: remote ? "remote" : "local", observer: "TPE_DIAGNOSTIC_OBSERVER",
  observations: { ...observations, duration_hours: observations?.first_at && observations?.last_at
    ? Math.round((Date.parse(observations.last_at) - Date.parse(observations.first_at)) / 36_000) / 100 : 0 },
  distinct_c4_candidates: distinct?.distinct_c4_candidates ?? 0,
  candidate_collisions: collisionLevels, candidate_verdicts: candidateVerdicts,
  signals: kinds, status_transitions: transitions, errors, schema_fingerprints: fingerprints.map((item) => ({
    ...item, top_keys: JSON.parse(item.top_keys_json), row_keys: JSON.parse(item.row_keys_json),
    top_keys_json: undefined, row_keys_json: undefined })), pinned_evidence: pinned, daily, verdict,
  note: "Diagnostic candidates are not approved production case identities; acceptance requires manual evidence review." }, null, 2));
