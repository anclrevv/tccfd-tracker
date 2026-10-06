class DiagnosticContractError extends Error {
  constructor(code) {
    super(code);
    this.code = code;
  }
  code;
}
const REQUIRED_STRING = ["inTime", "dpKdid", "csKindName", "csCodeName", "caseStatus", "csPlaceFuzzy", "fuzzyAble"];
const REQUIRED_NUMBER = ["fuzzyX", "fuzzyY"];
const PAGINATION_KEYS = /* @__PURE__ */ new Set(["page", "pages", "pageSize", "limit", "offset", "recordsTotal", "next", "nextPage", "hasNext"]);
const ID_KEYS = /^(?:id|case_?(?:id|no|number|seq)|seq|serial_?no|event_?(?:id|no)|accept_?no|dispatch_?no|task_?id|uuid|key|pk|sn|fid|gid|oid|object_?id)$/iu;
const isObject = (value) => typeof value === "object" && value !== null && !Array.isArray(value);
function parseTaipeiResponse(body) {
  if (new TextEncoder().encode(body).length > 524288) throw new DiagnosticContractError("BODY_LIMIT");
  let value;
  try {
    value = JSON.parse(body);
  } catch {
    throw new DiagnosticContractError("INVALID_JSON");
  }
  if (!isObject(value) || !Number.isSafeInteger(value.total) || Number(value.total) < 0 || !Array.isArray(value.rows) || value.rows.length > 200) throw new DiagnosticContractError("SCHEMA_DRIFT");
  const rowKeys = /* @__PURE__ */ new Set();
  for (const row of value.rows) {
    if (!isObject(row) || REQUIRED_STRING.some((key) => typeof row[key] !== "string") || ["inTime", "dpKdid", "csKindName", "csPlaceFuzzy"].some((key) => typeof row[key] !== "string" || !row[key].trim()) || REQUIRED_NUMBER.some((key) => typeof row[key] !== "number" || !Number.isFinite(row[key])) || row.csPlace !== void 0 && typeof row.csPlace !== "string" || ["csX", "csY"].some((key) => row[key] !== void 0 && (typeof row[key] !== "number" || !Number.isFinite(row[key]))) || Object.values(row).some((field) => typeof field === "object" && field !== null)) {
      throw new DiagnosticContractError("SCHEMA_DRIFT");
    }
    for (const key of Object.keys(row)) rowKeys.add(key);
  }
  const topKeys = Object.keys(value).sort();
  return {
    total: Number(value.total),
    rows: value.rows,
    topKeys,
    rowKeys: [...rowKeys].sort(),
    complete: value.total === value.rows.length,
    paginationClue: topKeys.some((key) => PAGINATION_KEYS.has(key) || !["total", "rows"].includes(key))
  };
}
function candidate(row, level) {
  const parts = [row.inTime, row.dpKdid, row.csKindName, row.csCodeName, row.csPlaceFuzzy];
  return JSON.stringify(parts.slice(0, [0, 1, 2, 4, 5][level]));
}
function collisionGroups(rows, level) {
  const counts = /* @__PURE__ */ new Map();
  for (const row of rows) {
    const key = candidate(row, level);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return new Map([...counts].filter(([, count]) => count > 1));
}
function sameSecondPairs(rows) {
  return [...collisionGroups(rows, 1).values()].reduce((sum, count) => sum + count * (count - 1) / 2, 0);
}
function officialIdFields(snapshot) {
  return snapshot.rowKeys.filter((key) => ID_KEYS.test(key));
}
function uniqueRows(rows, level) {
  const collisions = collisionGroups(rows, level);
  return new Map(rows.filter((row) => !collisions.has(candidate(row, level))).map((row) => [candidate(row, level), row]));
}
function diagnoseSnapshot(previous, current, previouslyAbsent = /* @__PURE__ */ new Map()) {
  const signals = [];
  for (const level of [1, 2, 3, 4]) {
    for (const [key, count] of collisionGroups(current.rows, level)) {
      signals.push({ kind: "DIAG_COLLISION", candidate: key, details: { level, count } });
    }
  }
  if (sameSecondPairs(current.rows)) signals.push({
    kind: "SAME_SECOND_GROUP",
    candidate: null,
    details: { pairs: sameSecondPairs(current.rows) }
  });
  if (!current.rows.length) signals.push({
    kind: "TPE_VALID_EMPTY_CANDIDATE",
    candidate: null,
    details: { total: current.total }
  });
  if (current.paginationClue || !current.complete) signals.push({
    kind: "TPE_CONTRACT_CHANGED",
    candidate: null,
    details: { total: current.total, rows: current.rows.length, pagination_clue: Number(current.paginationClue) }
  });
  const newIds = officialIdFields(current).filter((field) => !previous?.rowKeys.includes(field));
  for (const field of newIds) signals.push({
    kind: "TPE_OFFICIAL_ID_CANDIDATE",
    candidate: null,
    details: { field }
  });
  if (previous && (JSON.stringify(previous.topKeys) !== JSON.stringify(current.topKeys) || JSON.stringify(previous.rowKeys) !== JSON.stringify(current.rowKeys))) {
    signals.push({ kind: "TPE_SCHEMA_CHANGED", candidate: null, details: {
      old_top: previous.topKeys.join(","),
      new_top: current.topKeys.join(","),
      old_row: previous.rowKeys.join(","),
      new_row: current.rowKeys.join(",")
    } });
  }
  if (!previous) {
    for (const key of uniqueRows(current.rows, 4).keys()) signals.push({ kind: "DIAG_APPEARED", candidate: key, details: {} });
    return signals;
  }
  if (!previous.complete || !current.complete || previous.paginationClue || current.paginationClue || !current.rows.length) return signals;
  const before = uniqueRows(previous.rows, 4);
  const after = uniqueRows(current.rows, 4);
  for (const [key, row] of after) {
    const old = before.get(key);
    if (!old) {
      const absentAt = previouslyAbsent.get(key);
      signals.push({
        kind: absentAt ? "DIAG_REAPPEARED_CANDIDATE" : "DIAG_APPEARED",
        candidate: key,
        details: absentAt ? { last_absent_at: absentAt } : {}
      });
    } else {
      if (old.caseStatus !== row.caseStatus) signals.push({
        kind: "DIAG_STATUS_CHANGED",
        candidate: key,
        details: { before: old.caseStatus, after: row.caseStatus }
      });
      if (old.csPlace !== row.csPlace || old.fuzzyX !== row.fuzzyX || old.fuzzyY !== row.fuzzyY || old.csX !== row.csX || old.csY !== row.csY) {
        signals.push({ kind: "DIAG_LOCATION_CHANGED", candidate: key, details: {
          before: old.csPlace ?? null,
          after: row.csPlace ?? null
        } });
      }
    }
  }
  for (const key of before.keys()) if (!after.has(key)) {
    signals.push({ kind: "DIAG_DISAPPEARED", candidate: key, details: {} });
  }
  const oldC3 = uniqueRows(previous.rows, 3);
  const newC3 = uniqueRows(current.rows, 3);
  for (const [key, row] of newC3) {
    const old = oldC3.get(key);
    if (old && old.csPlaceFuzzy !== row.csPlaceFuzzy) signals.push({
      kind: "LOCATION_MUTATION_CANDIDATE",
      candidate: key,
      details: { before: old.csPlaceFuzzy, after: row.csPlaceFuzzy }
    });
  }
  return signals;
}
export {
  DiagnosticContractError,
  candidate,
  collisionGroups,
  diagnoseSnapshot,
  officialIdFields,
  parseTaipeiResponse,
  sameSecondPairs
};
