// identity-research/pi-capture.ts
import { createHash as createHash2, randomUUID } from "node:crypto";
import { chmod as chmod2, mkdir as mkdir2, open as open2, readFile as readFile2, rename as rename2, rm, stat as stat2, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

// src/research/identity/analyzer.ts
var COMPARABLE_FIELDS = [
  "officialAcceptedTime",
  "caseClass",
  "caseType",
  "location",
  "dispatchUnits",
  "officialStatus",
  "existingSourceKey",
  "caseRecordId",
  "officialId",
  "rowPosition"
];
var canonicalUnits = (units) => JSON.stringify([...units].sort());
function fieldValue(row, field) {
  if (field === "dispatchUnits") return canonicalUnits(row.dispatchUnits);
  return row[field];
}
function pairId(before, after) {
  return `${before.sourceId}:${before.observationId}=>${after.observationId}`;
}
function candidateAnchor(before, after) {
  if (before.sourceId !== after.sourceId) return false;
  if (before.officialId && after.officialId) return before.officialId === after.officialId;
  if (before.existingSourceKey && after.existingSourceKey && before.existingSourceKey === after.existingSourceKey) return true;
  return before.officialAcceptedTime === after.officialAcceptedTime && before.caseClass === after.caseClass;
}
function classify(before, after, id, competitors, policy) {
  const supporting = [];
  const contradicting = [];
  const missing = [];
  const sameAccepted = before.officialAcceptedTime === after.officialAcceptedTime;
  const sameClass = before.caseClass === after.caseClass;
  const sameLocation = before.location === after.location;
  const sameType = before.caseType === after.caseType;
  const sameUnits = canonicalUnits(before.dispatchUnits) === canonicalUnits(after.dispatchUnits);
  const sameKey = Boolean(before.existingSourceKey && before.existingSourceKey === after.existingSourceKey);
  if (sameAccepted) supporting.push("official accepted time unchanged");
  if (sameClass) supporting.push("case class unchanged");
  if (sameLocation) supporting.push("location unchanged");
  if (sameUnits) supporting.push("dispatch units unchanged in observed pair");
  if (sameKey) supporting.push("existing source key unchanged");
  if (!sameType) supporting.push("case type changed between snapshots");
  if (!sameLocation) supporting.push("location changed between snapshots");
  if (competitors.length) contradicting.push("one or both rows have competing candidates");
  if (!before.officialId || !after.officialId) missing.push("official stable identifier unavailable");
  missing.push("raw upstream snapshot continuity is not independently proven");
  if (policy.confirmedDistinctPairs?.has(id)) return {
    classification: "CONFIRMED_DISTINCT_CASES",
    reason: "curated negative control proves simultaneous distinct cases",
    confidence: "HIGH: independent overlap evidence excludes a revision relationship",
    supporting,
    contradicting,
    missing
  };
  if (before.officialId && after.officialId && before.officialId !== after.officialId) return {
    classification: "CONFIRMED_DISTINCT_CASES",
    reason: "different official stable identifiers",
    confidence: "HIGH: official identifiers distinguish the incidents",
    supporting,
    contradicting,
    missing: missing.filter((item) => !item.includes("official stable"))
  };
  if (before.officialId && before.officialId === after.officialId || policy.confirmedRevisionPairs?.has(id)) return {
    classification: "CONFIRMED_REVISION",
    reason: before.officialId ? "same official stable identifier across snapshots" : "curated decisive revision evidence",
    confidence: "HIGH: independent identity evidence supports continuity",
    supporting,
    contradicting,
    missing: missing.filter((item) => !item.includes("official stable"))
  };
  if (competitors.length) return {
    classification: "AMBIGUOUS",
    reason: "many-to-many candidate set cannot exclude legal concurrent incidents",
    confidence: "LOW: similarity cannot select one candidate without false-merge risk",
    supporting,
    contradicting,
    missing
  };
  if (sameAccepted && sameClass && (sameKey || sameLocation || sameType)) return {
    classification: "POSSIBLE_REVISION",
    reason: "one-to-one continuity is plausible but lacks decisive identity evidence",
    confidence: "MEDIUM: suitable for research evidence, never automatic case merging",
    supporting,
    contradicting,
    missing
  };
  return {
    classification: "INSUFFICIENT_EVIDENCE",
    reason: "candidate shares too little immutable evidence",
    confidence: "LOW: keep observations separate",
    supporting,
    contradicting,
    missing
  };
}
function validateSnapshot(snapshot) {
  const blockers = [];
  if (snapshot.transportResult !== "SUCCESS") blockers.push("TRANSPORT_FAILURE");
  if (snapshot.parseResult !== "SUCCESS") blockers.push(snapshot.parseResult === "INCOMPLETE" ? "INCOMPLETE_SNAPSHOT" : "PARSE_FAILURE");
  if (!snapshot.complete) blockers.push("INCOMPLETE_SNAPSHOT");
  if (snapshot.rows.some((row) => row.sourceId !== snapshot.sourceId || row.snapshotId !== snapshot.snapshotId)) {
    blockers.push("SNAPSHOT_ROW_SCOPE_MISMATCH");
  }
  return [...new Set(blockers)];
}
function analyzeSnapshots(before, after, policy = {}) {
  const blockers = [...validateSnapshot(before), ...validateSnapshot(after)];
  if (before.sourceId !== after.sourceId) blockers.push("CROSS_SOURCE_COMPARISON_REJECTED");
  if (blockers.length) return {
    sourceId: before.sourceId,
    beforeSnapshotId: before.snapshotId,
    afterSnapshotId: after.snapshotId,
    safeToCompare: false,
    blockers: [...new Set(blockers)],
    relationships: [],
    appearedObservationIds: [],
    disappearedObservationIds: [],
    retainedSourceKeys: []
  };
  const edges = before.rows.flatMap((oldRow) => after.rows.filter((newRow) => candidateAnchor(oldRow, newRow)).map((newRow) => ({ oldRow, newRow, id: pairId(oldRow, newRow) })));
  const relationships = edges.map(({ oldRow, newRow, id }) => {
    const competingCandidates = edges.filter((edge) => edge.id !== id && (edge.oldRow.observationId === oldRow.observationId || edge.newRow.observationId === newRow.observationId)).map((edge) => edge.id).sort();
    const unchangedFields = COMPARABLE_FIELDS.filter((field) => fieldValue(oldRow, field) === fieldValue(newRow, field));
    const changedFields = COMPARABLE_FIELDS.filter((field) => !unchangedFields.includes(field));
    const result = classify(oldRow, newRow, id, competingCandidates, policy);
    return {
      candidatePairId: id,
      sourceId: before.sourceId,
      beforeObservationId: oldRow.observationId,
      afterObservationId: newRow.observationId,
      unchangedFields,
      changedFields,
      competingCandidates,
      supportingEvidence: result.supporting,
      contradictingEvidence: result.contradicting,
      missingEvidence: result.missing,
      classification: result.classification,
      classificationReason: result.reason,
      confidenceDescription: result.confidence
    };
  }).sort((a, b) => a.candidatePairId.localeCompare(b.candidatePairId));
  const matchedBefore = new Set(relationships.map((item) => item.beforeObservationId));
  const matchedAfter = new Set(relationships.map((item) => item.afterObservationId));
  const beforeKeys = new Set(before.rows.map((row) => row.existingSourceKey).filter((key) => Boolean(key)));
  const afterKeys = new Set(after.rows.map((row) => row.existingSourceKey).filter((key) => Boolean(key)));
  return {
    sourceId: before.sourceId,
    beforeSnapshotId: before.snapshotId,
    afterSnapshotId: after.snapshotId,
    safeToCompare: true,
    blockers: [],
    relationships,
    appearedObservationIds: after.rows.filter((row) => !matchedAfter.has(row.observationId)).map((row) => row.observationId),
    disappearedObservationIds: before.rows.filter((row) => !matchedBefore.has(row.observationId)).map((row) => row.observationId),
    retainedSourceKeys: [...beforeKeys].filter((key) => afterKeys.has(key)).sort()
  };
}
function buildImpactReport(analyses) {
  const relationships = analyses.flatMap((analysis) => analysis.relationships);
  const keySwitches = relationships.filter((item) => item.changedFields.includes("existingSourceKey") || item.changedFields.includes("caseRecordId"));
  const possible = keySwitches.filter((item) => item.classification === "POSSIBLE_REVISION");
  const confirmed = keySwitches.filter((item) => item.classification === "CONFIRMED_REVISION");
  const affected = new Set(keySwitches.flatMap((item) => [item.beforeObservationId, item.afterObservationId]));
  return {
    totalRelationships: relationships.length,
    suspectedRevisions: relationships.filter((item) => item.classification === "POSSIBLE_REVISION").length,
    confirmedRevisions: relationships.filter((item) => item.classification === "CONFIRMED_REVISION").length,
    ambiguousRelationships: relationships.filter((item) => item.classification === "AMBIGUOUS").length,
    confirmedDistinctCases: relationships.filter((item) => item.classification === "CONFIRMED_DISTINCT_CASES").length,
    insufficientEvidence: relationships.filter((item) => item.classification === "INSUFFICIENT_EVIDENCE").length,
    observedKeySwitches: keySwitches.length,
    potentialExtraCaseCreated: possible.length,
    confirmedExtraCaseCreated: confirmed.length,
    potentialContinuityBreakingNotListed: possible.length,
    confirmedContinuityBreakingNotListed: confirmed.length,
    affectedObservationIds: [...affected].sort()
  };
}

// src/research/identity/replay.ts
var DisjointSet = class {
  parent = /* @__PURE__ */ new Map();
  find(value) {
    const parent = this.parent.get(value) ?? value;
    if (parent === value) {
      this.parent.set(value, value);
      return value;
    }
    const root = this.find(parent);
    this.parent.set(value, root);
    return root;
  }
  union(a, b) {
    const left = this.find(a);
    const right = this.find(b);
    if (left !== right) this.parent.set(right, left);
  }
};
var currentKey = (row) => row.existingSourceKey ?? (row.caseRecordId ? `case-record:${row.caseRecordId}` : `observation:${row.observationId}`);
var noTypeKey = (row) => JSON.stringify([
  row.sourceId,
  row.officialAcceptedTime,
  row.caseClass,
  row.location
]);
function replayIdentityStrategy(observations, relationships, strategy) {
  const rows = new Map(observations.map((row) => [row.observationId, row]));
  const groups = /* @__PURE__ */ new Map();
  if (strategy === "CONFIRMED_REVISION_ONLY") {
    const set = new DisjointSet();
    for (const row of observations) set.find(row.observationId);
    for (const relationship of relationships) if (relationship.classification === "CONFIRMED_REVISION") {
      set.union(relationship.beforeObservationId, relationship.afterObservationId);
    }
    for (const row of observations) groups.set(row.observationId, set.find(row.observationId));
  } else {
    for (const row of observations) groups.set(
      row.observationId,
      strategy === "CURRENT" ? currentKey(row) : noTypeKey(row)
    );
  }
  const logicalCaseCount = new Set(groups.values()).size;
  let potentialFalseSplits = 0;
  let confirmedFalseSplits = 0;
  let potentialFalseMerges = 0;
  let confirmedFalseMerges = 0;
  let unresolvedRelationships = 0;
  let notListedTransitions = 0;
  for (const relationship of relationships) {
    if (!rows.has(relationship.beforeObservationId) || !rows.has(relationship.afterObservationId)) continue;
    const merged = groups.get(relationship.beforeObservationId) === groups.get(relationship.afterObservationId);
    if (!merged && ["POSSIBLE_REVISION", "AMBIGUOUS", "INSUFFICIENT_EVIDENCE"].includes(relationship.classification)) {
      potentialFalseSplits++;
    }
    if (!merged && relationship.classification === "CONFIRMED_REVISION") confirmedFalseSplits++;
    if (merged && ["POSSIBLE_REVISION", "AMBIGUOUS", "INSUFFICIENT_EVIDENCE"].includes(relationship.classification)) {
      potentialFalseMerges++;
    }
    if (merged && relationship.classification === "CONFIRMED_DISTINCT_CASES") confirmedFalseMerges++;
    if (["AMBIGUOUS", "INSUFFICIENT_EVIDENCE"].includes(relationship.classification)) unresolvedRelationships++;
    if (!merged && relationship.changedFields.includes("existingSourceKey")) notListedTransitions++;
  }
  return {
    strategy,
    observationCount: observations.length,
    logicalCaseCount,
    createdEvents: logicalCaseCount,
    notListedTransitions,
    potentialFalseSplits,
    confirmedFalseSplits,
    potentialFalseMerges,
    confirmedFalseMerges,
    unresolvedRelationships
  };
}

// src/crawler/identity.ts
function toHex(buffer) {
  return Array.from(new Uint8Array(buffer), (byte) => byte.toString(16).padStart(2, "0")).join("");
}
async function sha256(value) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return toHex(digest);
}
function syntheticIdentityMaterial(observation, sourceNamespace = "") {
  return [
    ...sourceNamespace ? [sourceNamespace] : [],
    observation.acceptedAt,
    observation.caseClass,
    observation.caseType ?? "",
    observation.locationNormalized
  ].join("|");
}
async function generateCaseIdentity(observation, sourceNamespace = "") {
  const officialId = observation.sourceCaseId?.trim();
  if (officialId) {
    const sourceKey = `official:${sourceNamespace ? `${sourceNamespace}:` : ""}${officialId}`;
    const caseIdDigest = await sha256(sourceKey);
    return { caseId: `case_${caseIdDigest.slice(0, 32)}`, sourceKey, strategy: "official" };
  }
  const digest = await sha256(syntheticIdentityMaterial(observation, sourceNamespace));
  return {
    caseId: `case_${digest.slice(0, 32)}`,
    sourceKey: `synthetic:${digest}`,
    strategy: "synthetic"
  };
}

// src/sources/registry.ts
var FULL = { fire: true, ems: true, rescue: "unknown" };
var NONE = { fire: false, ems: false, rescue: false };
var UNKNOWN = { fire: "unknown", ems: "unknown", rescue: "unknown" };
function make(seed) {
  const [west, south, east, north] = seed.bounds;
  return {
    id: seed.id,
    jurisdictionCode: seed.code,
    municipality: seed.municipality,
    displayName: seed.displayName,
    attribution: seed.attribution,
    sourceUrl: seed.url,
    fetchUrl: seed.fetchUrl ?? seed.url,
    allowedContentTypes: seed.allowedContentTypes ?? ["text/html", "application/xhtml+xml"],
    enabled: seed.enabled ?? false,
    availability: seed.availability,
    coverage: seed.coverage ?? FULL,
    adapterId: seed.adapterId,
    identityMode: seed.identityMode ?? "TRACKED",
    collectorEligible: seed.collectorEligible ?? false,
    transport: seed.transport ?? "DIRECT",
    timeZone: "Asia/Taipei",
    lastVerified: "2026-10-01",
    ...seed.notes ? { notes: seed.notes } : {},
    crawl: {
      intervalMinutes: seed.interval ?? 5,
      offsetMinutes: seed.offset ?? 0,
      maxPages: seed.maxPages ?? 1,
      timeoutMs: seed.timeoutMs ?? 15e3,
      maxResponseBytes: 1048576
    },
    map: { center: seed.center, zoom: seed.zoom ?? 10 },
    geocoding: {
      enabled: seed.geocoding ?? true,
      countryCode: "tw",
      viewbox: `${west},${north},${east},${south}`,
      latitudeRange: [south, north],
      longitudeRange: [west, east]
    }
  };
}
var SEEDS = [
  { id: "taipei-fire", code: "TPE", municipality: "\u81FA\u5317\u5E02", displayName: "\u81FA\u5317\u5E02119\u5373\u6642\u6848\u4EF6\u8CC7\u8A0A", attribution: "\u81FA\u5317\u5E02\u653F\u5E9C\u6D88\u9632\u5C40\u300C119\u5373\u6642\u6848\u4EF6\u8CC7\u8A0A\u7DB2\u300D", url: "https://service119.tfd.gov.tw/service119/accCase", fetchUrl: "https://service119.tfd.gov.tw/service119/citizenCase/caseList", allowedContentTypes: ["application/json"], adapterId: "taipei-json", identityMode: "LIVE_UNRESOLVED", collectorEligible: true, enabled: true, availability: "available", center: [25.0375, 121.5637], zoom: 12, bounds: [121.42, 24.95, 121.68, 25.22], notes: "\u5B98\u65B9\u5373\u6642\u5217\u4F7F\u7528\u901A\u7528 LIVE_UNRESOLVED \u5FEB\u7167\uFF1B\u4E0D\u5EFA\u7ACB\u6C38\u4E45\u6848\u4EF6\u6B77\u7A0B\u3002" },
  { id: "new-taipei-fire", code: "NWT", municipality: "\u65B0\u5317\u5E02", displayName: "\u65B0\u5317\u5E02\u6D88\u9632\u6551\u8B77\u8CC7\u8A0A", attribution: "\u65B0\u5317\u5E02\u653F\u5E9C\u6D88\u9632\u5C40\u516C\u958B\u6551\u63F4\u8CC7\u8A0A", url: "https://e.ntpc.gov.tw/news-info/rescue", adapterId: "new-taipei-map", availability: "unverified", coverage: UNKNOWN, center: [25.0169, 121.4628], bounds: [121.25, 24.65, 122.03, 25.33], notes: "JavaScript \u5730\u5716\u61C9\u7528\u4E14\u8F09\u5165 reCAPTCHA\uFF1B\u5C1A\u672A\u9A57\u8B49\u7A69\u5B9A\u516C\u958B\u6848\u4EF6 API\u3002" },
  { id: "keelung-fire", code: "KEL", municipality: "\u57FA\u9686\u5E02", displayName: "\u57FA\u9686\u5E02119\u5373\u6642\u6848\u4EF6\u8CC7\u8A0A", attribution: "\u57FA\u9686\u5E02\u6D88\u9632\u5C40\u300C119\u5373\u6642\u6848\u4EF6\u8CC7\u8A0A\u7DB2\u300D", url: "https://klc-dt.klfd.klcg.gov.tw/DTS/caselist/html", adapterId: "dts", collectorEligible: true, enabled: true, availability: "limited", center: [25.1276, 121.7392], zoom: 12, bounds: [121.6, 25.03, 121.9, 25.22], offset: 2, timeoutMs: 3e4, notes: "DIRECT \u8F2A\u8A62\u6709\u9593\u6B47\u6210\u529F\u8207\u5931\u6557\uFF1B\u672A\u4F86\u53EF\u7531 operator \u660E\u78BA\u5207\u63DB\u81F3 Collector\u3002" },
  { id: "taoyuan-fire", code: "TAO", municipality: "\u6843\u5712\u5E02", displayName: "\u6843\u5712\u5E02\u6D88\u9632\u5C40\u5373\u6642\u707D\u60C5", attribution: "\u6843\u5712\u5E02\u653F\u5E9C\u6D88\u9632\u5C40\u300C\u5373\u6642\u707D\u60C5\u300D", url: "https://www.tyfd.gov.tw/cht/index.php?act=caselist", allowedContentTypes: ["text/html", "application/xhtml+xml", "application/vnd.tccfd.taoyuan-snapshot+json"], adapterId: "taoyuan-html", enabled: true, collectorEligible: true, availability: "limited", coverage: { fire: true, ems: true, rescue: true }, center: [24.9937, 121.301], bounds: [120.95, 24.55, 121.52, 25.16], maxPages: 10, timeoutMs: 3e4, notes: "Server-rendered six-column listing using verified GET ?act=caselist&page=N pagination. Collector must submit one validated complete multi-page bundle; unknown empty remains fail-closed and production remains Shadow." },
  { id: "hsinchu-city-fire", code: "HSZ", municipality: "\u65B0\u7AF9\u5E02", displayName: "\u65B0\u7AF9\u5E02119\u5373\u6642\u6848\u4EF6", attribution: "\u65B0\u7AF9\u5E02\u6D88\u9632\u5C40119\u5373\u6642\u6848\u4EF6", url: "https://119.hcfd.gov.tw/DTS/caselist/html", adapterId: "dts", collectorEligible: true, enabled: true, availability: "limited", center: [24.8138, 120.9675], zoom: 12, bounds: [120.82, 24.68, 121.07, 24.89], offset: 1, timeoutMs: 3e4, notes: "DTS feed \u7121\u6848\u5225\u6B04\uFF1BDIRECT \u8F2A\u8A62\u7DAD\u6301\u73FE\u6CC1\uFF0CCollector \u53EF\u65BC\u672A\u4F86\u660E\u78BA\u5207\u63DB\u3002" },
  { id: "hsinchu-county-fire", code: "HSQ", municipality: "\u65B0\u7AF9\u7E23", displayName: "\u65B0\u7AF9\u7E23\u6D88\u9632\u516C\u958B\u8CC7\u8A0A", attribution: "\u65B0\u7AF9\u7E23\u653F\u5E9C\u6D88\u9632\u5C40", url: "https://fire.hsinchu.gov.tw/", adapterId: "none", availability: "unavailable", coverage: NONE, center: [24.7033, 121.1252], bounds: [120.9, 24.4, 121.48, 24.97], geocoding: false, notes: "\u672A\u78BA\u8A8D\u6709\u516C\u958B\u9010\u6848\u5373\u6642 feed\u3002" },
  { id: "miaoli-fire", code: "MIA", municipality: "\u82D7\u6817\u7E23", displayName: "\u82D7\u6817\u7E23119\u5373\u6642\u6848\u4EF6", attribution: "\u82D7\u6817\u7E23\u653F\u5E9C\u6D88\u9632\u5C40119\u5373\u6642\u6848\u4EF6", url: "https://119mlfire.mlfd.gov.tw/DTS/caselist/html", adapterId: "dts", collectorEligible: true, enabled: true, availability: "limited", center: [24.5602, 120.8214], bounds: [120.57, 24.27, 121.31, 24.78], offset: 2, timeoutMs: 3e4, notes: "DTS feed \u7121\u6848\u5225\u6B04\uFF1BDIRECT \u8F2A\u8A62\u7DAD\u6301\u73FE\u6CC1\uFF0CCollector \u53EF\u65BC\u672A\u4F86\u660E\u78BA\u5207\u63DB\u3002" },
  { id: "taichung-fire", code: "TXG", municipality: "\u81FA\u4E2D\u5E02", displayName: "\u81FA\u4E2D\u5E02\u6D88\u9632\u5C40\u5373\u6642\u707D\u60C5", attribution: "\u81FA\u4E2D\u5E02\u653F\u5E9C\u6D88\u9632\u5C40\u300C\u5373\u6642\u707D\u60C5\u300D", url: "https://www.fire.taichung.gov.tw/caselist/index.asp?Parser=99,8,226", adapterId: "taichung-list", enabled: true, availability: "available", center: [24.1477, 120.6736], zoom: 11, bounds: [120.4, 23.8, 121.6, 24.6], interval: 1, maxPages: 5 },
  { id: "changhua-fire", code: "CHA", municipality: "\u5F70\u5316\u7E23", displayName: "\u5F70\u5316\u7E23\u6D88\u9632\u5C40\u5373\u6642\u707D\u60C5", attribution: "\u5F70\u5316\u7E23\u6D88\u9632\u5C40\u300C\u5373\u6642\u707D\u60C5\u300D", url: "https://www.chfd.gov.tw/RealInfo/index.aspx?Parser=99,3,29", adapterId: "changhua-list", enabled: true, availability: "available", center: [24.0756, 120.544], bounds: [120.2, 23.77, 120.7, 24.24], notes: "\u4E03\u6B04\u7368\u7ACB adapter\uFF1B2026-10-02 read-only gate \u672A\u898B\u5206\u9801\u4E14 identity \u7A69\u5B9A\u3002\u771F\u5BE6\u7A7A\u6E05\u55AE\u4ECD\u672A\u9A57\u8B49\uFF0Cruntime zero-row fail closed\uFF1B\u50C5\u80FD\u7531\u660E\u78BA INGEST_SOURCE_IDS \u555F\u7528 Shadow\u3002" },
  { id: "nantou-fire", code: "NAN", municipality: "\u5357\u6295\u7E23", displayName: "\u5357\u6295\u7E23119\u8A0A\u606F", attribution: "\u5357\u6295\u7E23\u653F\u5E9C\u6D88\u9632\u5C40\u300C119\u8A0A\u606F\u300D", url: "https://www.ntfd.gov.tw/index.php?act=caselist", adapterId: "nantou-html", enabled: true, availability: "available", center: [23.9609, 120.9719], zoom: 9, bounds: [120.55, 23.4, 121.38, 24.28], notes: "DIRECT Shadow canary\uFF1A\u76EE\u524D HTML \u70BA\u7121 pagination \u7684\u5B8C\u6574\u8868\u683C\uFF1B\u5B98\u65B9\u771F\u5BE6\u7A7A\u9801\u5C1A\u672A\u9A57\u8B49\uFF0Czero-row runtime fail closed\u3002" },
  { id: "yunlin-fire", code: "YUN", municipality: "\u96F2\u6797\u7E23", displayName: "\u96F2\u6797\u7E23119\u5373\u6642\u6848\u4EF6", attribution: "\u96F2\u6797\u7E23\u653F\u5E9C\u6D88\u9632\u5C40119\u5373\u6642\u6848\u4EF6", url: "https://119.ylfire.gov.tw/DTS/caselist/html", adapterId: "dts", collectorEligible: true, enabled: true, availability: "limited", center: [23.7092, 120.4313], bounds: [120.1, 23.46, 120.7, 23.86], offset: 3, timeoutMs: 3e4 },
  { id: "chiayi-city-fire", code: "CYI", municipality: "\u5609\u7FA9\u5E02", displayName: "\u5609\u7FA9\u5E02\u706B\u8B66\u6848\u4EF6\u5373\u6642\u707D\u60C5", attribution: "\u5609\u7FA9\u5E02\u653F\u5E9C\u6D88\u9632\u5C40\u300C\u706B\u8B66\u6848\u4EF6\u5373\u6642\u707D\u60C5\u300D", url: "https://cyfd.chiayi.gov.tw/DisasterPrevent.aspx?n=12579&sms=0", fetchUrl: "https://cyfd.chiayi.gov.tw/Common/Getfdcaselist.ashx?mode=Page", allowedContentTypes: ["text/html", "application/xhtml+xml", "text/plain"], adapterId: "chiayi-city-html", enabled: true, collectorEligible: true, availability: "limited", coverage: { fire: true, ems: false, rescue: "unknown" }, center: [23.48, 120.4491], zoom: 12, bounds: [120.34, 23.38, 120.56, 23.57], notes: "Only fire coverage. Official HTML-fragment empty contract verified; Collector staging and active-row observation remain required." },
  { id: "chiayi-county-fire", code: "CYQ", municipality: "\u5609\u7FA9\u7E23", displayName: "\u5609\u7FA9\u7E23\u5373\u6642\u707D\u60C5", attribution: "\u5609\u7FA9\u7E23\u6D88\u9632\u5C40\u300C\u5373\u6642\u707D\u60C5\u300D", url: "https://cycfb.cyhg.gov.tw/DisasterPrevent.aspx?n=5F10482409025004&sms=ED4E0CDDC2EA92E6", adapterId: "chiayi-county-html", enabled: true, collectorEligible: true, availability: "limited", coverage: UNKNOWN, center: [23.4518, 120.2555], zoom: 9, bounds: [120, 23.18, 121, 23.67], notes: "Live rows/schema and Pi signed-ingest staging verified; zero-row remains fail-closed. Production Shadow observation is required before any public promotion." },
  { id: "tainan-fire", code: "TNN", municipality: "\u81FA\u5357\u5E02", displayName: "\u81FA\u5357\u5E02119\u5373\u6642\u6848\u4EF6", attribution: "\u81FA\u5357\u5E02\u653F\u5E9C\u6D88\u9632\u5C40119\u5373\u6642\u6848\u4EF6", url: "https://119dts.tncfd.gov.tw/DTS/caselist/html", adapterId: "dts", collectorEligible: true, enabled: true, availability: "limited", center: [22.9999, 120.227], zoom: 9, bounds: [119.97, 22.8, 120.7, 23.45], offset: 4, timeoutMs: 3e4, notes: "EMS \u5730\u9EDE\u53EA\u516C\u958B\u81F3\u884C\u653F\u5340\uFF1B\u986F\u793A\u7DE8\u865F\u4E0D\u4F5C\u5168\u57DF\u5B98\u65B9 ID\u3002DIRECT \u8F2A\u8A62\u7DAD\u6301\u73FE\u6CC1\uFF1BCollector \u5C1A\u672A\u5207\u63DB\u3002" },
  { id: "kaohsiung-fire", code: "KHH", municipality: "\u9AD8\u96C4\u5E02", displayName: "\u9AD8\u96C4\u5E02119\u5373\u6642\u6848\u4EF6", attribution: "\u9AD8\u96C4\u5E02\u653F\u5E9C\u6D88\u9632\u5C40119\u5373\u6642\u6848\u4EF6", url: "https://119dts.fdkc.gov.tw/DTS/caselist/html", adapterId: "dts", collectorEligible: true, enabled: true, availability: "limited", center: [22.6273, 120.3014], zoom: 9, bounds: [120.12, 22.44, 121.1, 23.52] },
  { id: "pingtung-fire", code: "PIF", municipality: "\u5C4F\u6771\u7E23", displayName: "\u5C4F\u6771\u7E23119\u6D88\u606F", attribution: "\u5C4F\u6771\u7E23\u653F\u5E9C\u6D88\u9632\u5C40\u300C119\u6D88\u606F\u300D", url: "https://pteoc.pthg.gov.tw/News119", adapterId: "pingtung-html", availability: "available", center: [22.5519, 120.5488], zoom: 9, bounds: [120.29, 21.82, 121.03, 22.91], notes: "\u4E94\u6B04\u9010\u6848 table prototype\uFF1B\u6642\u9593\u50C5\u5206\u9418\u7CBE\u5EA6\uFF0C\u6709 identity \u6B67\u7FA9\uFF0C\u7DAD\u6301 disabled\u3002" },
  { id: "yilan-fire", code: "ILA", municipality: "\u5B9C\u862D\u7E23", displayName: "\u5B9C\u862D\u7E23119\u5373\u6642\u6848\u4EF6", attribution: "\u5B9C\u862D\u7E23\u653F\u5E9C\u6D88\u9632\u5C40119\u5373\u6642\u6848\u4EF6", url: "https://nfa119.e-land.gov.tw/DTS/caselist/html", adapterId: "dts", collectorEligible: true, enabled: true, availability: "limited", center: [24.7021, 121.7378], bounds: [121.25, 24.25, 122.08, 25.02], offset: 1, timeoutMs: 3e4, notes: "\u9A57\u8B49\u6642\u70BA\u5408\u6CD5\u7A7A\u6E05\u55AE\uFF1BDIRECT \u8F2A\u8A62\u7DAD\u6301\u73FE\u6CC1\uFF0CCollector \u53EF\u65BC\u672A\u4F86\u660E\u78BA\u5207\u63DB\u3002" },
  { id: "hualien-fire", code: "HUA", municipality: "\u82B1\u84EE\u7E23", displayName: "\u82B1\u84EE\u7E23\u6D88\u9632\u516C\u958B\u8CC7\u8A0A", attribution: "\u82B1\u84EE\u7E23\u6D88\u9632\u5C40", url: "https://www.hlcfd.gov.tw/", adapterId: "none", availability: "unavailable", coverage: NONE, center: [23.9911, 121.6112], zoom: 9, bounds: [120.94, 23, 121.82, 24.68], geocoding: false, notes: "\u672A\u78BA\u8A8D\u6709\u516C\u958B\u9010\u6848\u5373\u6642 feed\u3002" },
  { id: "taitung-fire", code: "TTT", municipality: "\u81FA\u6771\u7E23", displayName: "\u81FA\u6771\u7E23119\u6848\u4EF6\u5206\u4EAB\u5E73\u53F0", attribution: "\u81FA\u6771\u7E23\u6D88\u9632\u5C40\u300C119\u6848\u4EF6\u5206\u4EAB\u5E73\u53F0\u300D", url: "https://dt.ttfd.gov.tw/DTS/caselist/html", adapterId: "dts", enabled: true, collectorEligible: true, availability: "limited", coverage: { fire: true, ems: true, rescue: "unknown" }, center: [22.7554, 121.15], zoom: 9, bounds: [120.69, 21.87, 121.63, 23.48], offset: 4, timeoutMs: 3e4, notes: "\u5B98\u65B9\u6D88\u9632\u5C40\u9996\u9801\u76F4\u63A5\u9023\u7D50\u7684 DTS \u516D\u6B04\u6E05\u55AE\uFF1B2026-10-04 Mac/Pi \u53D6\u5F97 HTTP 200\u3002\u7121\u6848\u5225\u6B04\u8207\u5DF2\u8B49\u5BE6 real-empty contract\uFF0C\u5FC5\u9808\u5148\u7D93 Collector staging \u8207 production Shadow\u3002" },
  { id: "penghu-fire", code: "PEN", municipality: "\u6F8E\u6E56\u7E23", displayName: "\u6F8E\u6E56\u7E23\u5373\u6642\u707D\u60C5\u8A0A\u606F", attribution: "\u6F8E\u6E56\u7E23\u653F\u5E9C\u6D88\u9632\u5C40\u300C\u5373\u6642\u707D\u60C5\u8A0A\u606F\u300D", url: "https://www.penghu.gov.tw/phfd/", adapterId: "none", availability: "unverified", coverage: UNKNOWN, center: [23.5712, 119.5793], bounds: [119.27, 23.12, 119.78, 23.83], geocoding: false, notes: "\u5B98\u65B9\u5165\u53E3\u9023\u5230\u660E\u6587 HTTP IP:8080 DTS\uFF0C\u672A\u63A1\u7528\u4E0D\u5B89\u5168 endpoint\u3002" },
  { id: "kinmen-fire", code: "KIN", municipality: "\u91D1\u9580\u7E23", displayName: "\u91D1\u9580\u7E23\u6D88\u9632\u516C\u958B\u8CC7\u8A0A", attribution: "\u91D1\u9580\u7E23\u6D88\u9632\u5C40", url: "https://www.kinmen.gov.tw/", adapterId: "none", availability: "unavailable", coverage: NONE, center: [24.4368, 118.3186], zoom: 11, bounds: [118.15, 24.3, 118.53, 24.56], geocoding: false, notes: "\u672A\u78BA\u8A8D\u6709\u516C\u958B\u9010\u6848\u5373\u6642 feed\u3002" },
  { id: "lienchiang-fire", code: "LIE", municipality: "\u9023\u6C5F\u7E23", displayName: "\u9023\u6C5F\u7E23\u6D88\u9632\u516C\u958B\u8CC7\u8A0A", attribution: "\u9023\u6C5F\u7E23\u6D88\u9632\u5C40", url: "https://www.matsu.gov.tw/", adapterId: "none", availability: "unavailable", coverage: NONE, center: [26.1605, 119.9517], bounds: [119.85, 25.88, 120.58, 26.42], geocoding: false, notes: "\u672A\u78BA\u8A8D\u6709\u516C\u958B\u9010\u6848\u5373\u6642 feed\u3002" }
];
var SOURCES = SEEDS.map(make);
var BY_ID = new Map(SOURCES.map((item) => [item.id, item]));
var DEFAULT_SOURCE_ID = "taichung-fire";
function sourceDefinition(sourceId) {
  const result = BY_ID.get(sourceId);
  if (!result) throw new Error(`SOURCE_ID is not registered: ${sourceId}`);
  return result;
}

// src/crawler/normalize.ts
var STATUS_MAP = {
  \u5DF2\u51FA\u52D5: "DISPATCHED",
  \u5DF2\u5230\u9054: "ARRIVED_SCENE",
  \u9001\u91AB\u4E2D: "TRANSPORTING",
  \u5DF2\u96E2\u9662: "LEFT_HOSPITAL",
  \u8FD4\u968A\u4E2D: "RETURNING",
  \u5DF2\u8FD4\u968A: "RETURNED",
  \u5DF2\u6D3E\u9063: "DISPATCHED",
  \u5DF2\u51FA\u52E4: "DISPATCHED",
  \u5230\u9054\u73FE\u5834: "ARRIVED_SCENE",
  \u9001\u5F80\u91AB\u9662: "TRANSPORTING",
  \u5DF2\u6B78\u968A: "RETURNED"
};
function normalizeWhitespace(value) {
  return value.normalize("NFKC").replace(/[\s\u00a0\u3000]+/gu, " ").trim();
}
function normalizeAcceptedAt(value) {
  const normalized = normalizeWhitespace(value);
  const match = /^(\d{4})[/-](\d{2})[/-](\d{2}) (\d{2}):(\d{2}):(\d{2})$/u.exec(normalized);
  if (!match) {
    throw new Error(`Invalid accepted time: ${normalized}`);
  }
  const parts = match.slice(1).map(Number);
  const [year, month, day, hour, minute, second] = parts;
  if (year === void 0 || month === void 0 || day === void 0 || hour === void 0 || minute === void 0 || second === void 0 || month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59 || second > 59) {
    throw new Error(`Invalid accepted time: ${normalized}`);
  }
  const utcMillis = Date.UTC(year, month - 1, day, hour - 8, minute, second);
  const date = new Date(utcMillis);
  const taipeiCheck = new Date(utcMillis + 8 * 60 * 60 * 1e3);
  if (taipeiCheck.getUTCFullYear() !== year || taipeiCheck.getUTCMonth() !== month - 1 || taipeiCheck.getUTCDate() !== day || taipeiCheck.getUTCHours() !== hour || taipeiCheck.getUTCMinutes() !== minute || taipeiCheck.getUTCSeconds() !== second) {
    throw new Error(`Invalid accepted time: ${normalized}`);
  }
  return date.toISOString();
}
function municipalityAliases(municipality) {
  return [.../* @__PURE__ */ new Set([municipality, municipality.replace(/^臺/u, "\u53F0"), municipality.replace(/^台/u, "\u81FA")])];
}
function normalizeLocation(value, source = sourceDefinition(DEFAULT_SOURCE_ID)) {
  let normalized = normalizeWhitespace(value);
  for (const prefix of municipalityAliases(source.municipality)) {
    if (normalized.startsWith(prefix)) {
      normalized = normalized.slice(prefix.length).trim();
      break;
    }
  }
  return normalized;
}
function normalizeUnits(value) {
  const seen = /* @__PURE__ */ new Set();
  const units = [];
  const separated = normalizeWhitespace(value).replaceAll("\uFF0C", ",").replaceAll("\u3001", ",").replaceAll("\uFF1B", ";");
  for (const part of separated.split(/[;,]+/u)) {
    const unit = normalizeWhitespace(part);
    if (unit && !seen.has(unit)) {
      seen.add(unit);
      units.push(unit);
    }
  }
  return units;
}
function normalizeStatus(value, _source) {
  return STATUS_MAP[normalizeWhitespace(value)] ?? "UNKNOWN";
}
function extractDistrict(locationNormalized) {
  const match = /^([^\d\s,，、;；\[\]]{1,6}(?:區|鄉|鎮|市))/u.exec(locationNormalized);
  return match?.[1] ?? null;
}
function normalizeObservation(raw, source = sourceDefinition(DEFAULT_SOURCE_ID)) {
  const locationNormalized = normalizeLocation(raw.locationRaw, source);
  const rawStatus = normalizeWhitespace(raw.rawStatus);
  return {
    acceptedAt: normalizeAcceptedAt(raw.acceptedAtRaw),
    caseClass: normalizeWhitespace(raw.caseClassRaw),
    caseType: normalizeWhitespace(raw.caseTypeRaw) || null,
    district: extractDistrict(locationNormalized),
    locationRaw: normalizeWhitespace(raw.locationRaw),
    locationNormalized,
    dispatchUnits: normalizeUnits(raw.dispatchUnitsRaw),
    rawStatus,
    normalizedStatus: normalizeStatus(rawStatus, source),
    sourceCaseId: raw.sourceCaseId
  };
}

// src/crawler/parser.ts
function compileAttributePattern(name) {
  const escapedName = name.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
  return new RegExp(
    `\\b${escapedName}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`,
    "iu"
  );
}
var ATTRIBUTE_PATTERNS = new Map([
  "class",
  "data-case-id",
  "data-caseid",
  "data-case-no",
  "type",
  "name",
  "value",
  "href"
].map((name) => [name, compileAttributePattern(name)]));
var ParserStructureError = class extends Error {
  name = "ParserStructureError";
};

// src/sources/adapters/chiayi.ts
var CHIAYI_HEADERS = ["\u53D7\u7406\u6642\u9593", "\u6848\u985E-\u7D30\u9805", "\u6848\u767C\u5730\u9EDE", "\u6D3E\u9063\u5206\u968A", "\u6848\u4EF6\u72C0\u614B"];
function decodeEntities(value) {
  return value.replace(/&(#(?:x[0-9a-f]+|\d+)|amp|lt|gt|quot|nbsp|apos);/giu, (entity, body) => {
    if (!body.startsWith("#")) return { amp: "&", lt: "<", gt: ">", quot: '"', nbsp: " ", apos: "'" }[body.toLowerCase()] ?? entity;
    const hex = body[1]?.toLowerCase() === "x";
    const point = Number.parseInt(body.slice(hex ? 2 : 1), hex ? 16 : 10);
    return Number.isInteger(point) && point > 0 && point <= 1114111 ? String.fromCodePoint(point) : "\uFFFD";
  });
}
function text(value) {
  return normalizeWhitespace(decodeEntities(value.replace(/<[^>]*>/gu, " ")));
}
function gregorianTimestamp(value) {
  const normalized = normalizeWhitespace(value);
  const gregorian = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}:\d{2}:\d{2})$/u.exec(normalized);
  if (gregorian) return normalized;
  const roc = /^(\d{3})-(\d{2})-(\d{2}) (\d{2}:\d{2}:\d{2})$/u.exec(normalized);
  if (!roc) throw new ParserStructureError(`Invalid Chiayi acceptance time: ${normalized}`);
  const year = Number(roc[1]) + 1911;
  if (year < 2e3 || year > 2200) throw new ParserStructureError(`Invalid Chiayi ROC year: ${normalized}`);
  return `${year}-${roc[2]}-${roc[3]} ${roc[4]}`;
}
function classAndType(value) {
  const normalized = normalizeWhitespace(value);
  const delimiter = /[-－]/u.exec(normalized);
  if (!delimiter || delimiter.index === void 0) return { caseClassRaw: normalized, caseTypeRaw: "" };
  return {
    caseClassRaw: normalizeWhitespace(normalized.slice(0, delimiter.index)),
    caseTypeRaw: normalizeWhitespace(normalized.slice(delimiter.index + delimiter[0].length))
  };
}
function table(html) {
  const tables = [...html.matchAll(/<table\b(?=[^>]*\bclass=["'][^"']*\bdisaster_form\b[^"']*["'])[^>]*>[\s\S]*?<\/table>/giu)];
  if (tables.length !== 1) throw new ParserStructureError(`Chiayi expected one .disaster_form table; found ${tables.length}`);
  return tables[0][0];
}
function parseTable(html, allowVerifiedEmpty) {
  const sourceTable = table(html);
  const headerRow = /<tr\b[^>]*>([\s\S]*?<th\b[\s\S]*?)<\/tr>/iu.exec(sourceTable)?.[1];
  if (!headerRow) throw new ParserStructureError("Chiayi table header missing");
  const headers = [...headerRow.matchAll(/<th\b[^>]*>([\s\S]*?)<\/th>/giu)].map((cell) => text(cell[1]));
  if (headers.length !== CHIAYI_HEADERS.length || headers.some((header, index) => header !== CHIAYI_HEADERS[index])) {
    throw new ParserStructureError(`Unexpected Chiayi headers: ${JSON.stringify(headers)}`);
  }
  const rows = [...sourceTable.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/giu)].slice(1);
  const officialEmptyRow = rows.length === 1 && [...rows[0][1].matchAll(/<td\b([^>]*)>([\s\S]*?)<\/td>/giu)].some((cell) => {
    const colspan = /\bcolspan\s*=\s*["']?5["']?/iu.test(cell[1] ?? "");
    return colspan && text(cell[2] ?? "") === "\u7121\u76F8\u95DC\u8CC7\u8A0A";
  });
  const validEmpty = allowVerifiedEmpty && (rows.length === 0 || officialEmptyRow);
  if ((!rows.length || officialEmptyRow) && !validEmpty) {
    throw new ParserStructureError("Chiayi zero-row listing has no verified official empty contract");
  }
  if (/<(?:a|button|nav)\b[^>]*(?:class=["'][^"']*(?:pagination|pager)|href=["'][^"']*(?:page|p=))/iu.test(sourceTable)) {
    throw new ParserStructureError("Chiayi pagination requires separate verification");
  }
  const observations = validEmpty ? [] : rows.map((row, index) => {
    const cells = [...row[1].matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/giu)].map((cell) => text(cell[1]));
    if (cells.length !== CHIAYI_HEADERS.length) throw new ParserStructureError(`Chiayi row ${index + 1} has ${cells.length} cells`);
    const [acceptedAtRaw, classTypeRaw, locationRaw, dispatchUnitsRaw, rawStatus] = cells;
    const { caseClassRaw, caseTypeRaw } = classAndType(classTypeRaw ?? "");
    if (!caseClassRaw || !locationRaw) throw new ParserStructureError(`Chiayi row ${index + 1} lacks identity fields`);
    return {
      acceptedAtRaw: gregorianTimestamp(acceptedAtRaw ?? ""),
      caseClassRaw,
      caseTypeRaw,
      locationRaw,
      dispatchUnitsRaw: dispatchUnitsRaw ?? "",
      rawStatus: rawStatus ?? "",
      sourceCaseId: null
    };
  });
  return { observations, headers, validEmpty };
}
function parseChiayiCityHtml(html) {
  return parseTable(html, true);
}

// src/sources/adapters/taoyuan-contract.ts
var ParserStructureError2 = class extends Error {
  name = "ParserStructureError";
};
var SourceFetchError = class extends Error {
  name = "SourceFetchError";
  httpStatus;
  kind;
  constructor(message, httpStatus = null, kind = "NETWORK") {
    super(message);
    this.httpStatus = httpStatus;
    this.kind = kind;
  }
};
function normalizeWhitespace2(value) {
  return value.normalize("NFKC").replace(/[\s\u00a0\u3000]+/gu, " ").trim();
}
var TAOYUAN_BUNDLE_MEDIA_TYPE = "application/vnd.tccfd.taoyuan-snapshot+json";
var TAOYUAN_BUNDLE_FORMAT = "tccfd-taoyuan-multipage-v1";
var TAOYUAN_HEADERS = ["\u767C\u751F\u6642\u9593", "\u6848\u985E", "\u6848\u5225", "\u767C\u751F\u5730\u9EDE", "\u6D3E\u9063\u5206\u968A", "\u6848\u4EF6\u72C0\u614B"];
var TAOYUAN_HEADERS_WITH_UPDATE = [...TAOYUAN_HEADERS, "\u66F4\u65B0\u6642\u9593"];
var EMPTY_MARKERS = ["\u76EE\u524D\u7121\u6848\u4EF6\u8CC7\u6599", "\u76EE\u524D\u7121\u8CC7\u6599", "\u67E5\u7121\u8CC7\u6599"];
var MAX_REDIRECTS = 3;
var USER_AGENT = "TCFD-Collector/0.1 (public safety open data)";
function classList(openingTag) {
  const raw = /\bclass\s*=\s*["']([^"']*)["']/iu.exec(openingTag)?.[1] ?? "";
  return raw.split(/\s+/u).filter(Boolean);
}
function balancedDiv(html, start) {
  const tags = /<\/?div\b[^>]*>/giu;
  tags.lastIndex = start;
  let depth = 0;
  for (let match = tags.exec(html); match; match = tags.exec(html)) {
    if (match.index === start && match[0].startsWith("</")) throw new ParserStructureError2("Expected an opening div");
    depth += match[0].startsWith("</") ? -1 : 1;
    if (depth === 0) return html.slice(start, tags.lastIndex);
  }
  throw new ParserStructureError2("Unclosed Taoyuan div");
}
function divsWithClasses(html, required) {
  const result = [];
  const tags = /<div\b[^>]*>/giu;
  for (let match = tags.exec(html); match; match = tags.exec(html)) {
    const classes = classList(match[0]);
    if (!required.every((value) => classes.includes(value))) continue;
    result.push(balancedDiv(html, match.index));
  }
  return result;
}
function decodeEntities2(value) {
  return value.replace(/&(#(?:x[0-9a-f]+|\d+)|amp|lt|gt|quot|nbsp|apos);/giu, (entity, body) => {
    if (!body.startsWith("#")) return { amp: "&", lt: "<", gt: ">", quot: '"', nbsp: " ", apos: "'" }[body.toLowerCase()] ?? entity;
    const hex = body[1]?.toLowerCase() === "x";
    const point = Number.parseInt(body.slice(hex ? 2 : 1), hex ? 16 : 10);
    return Number.isInteger(point) && point > 0 && point <= 1114111 ? String.fromCodePoint(point) : "\uFFFD";
  });
}
function text2(value) {
  return normalizeWhitespace2(decodeEntities2(value.replace(/<[^>]*>/gu, " ")));
}
function cellValue(cell) {
  return text2(cell.replace(/<span\b[^>]*\bclass\s*=\s*["'][^"']*\btitle\b[^"']*["'][^>]*>[\s\S]*?<\/span>/giu, ""));
}
function firstDate(cell) {
  const match = /<date\b[^>]*>([\s\S]*?)<\/date>/iu.exec(cell);
  return match?.[1] ? text2(match[1]) : null;
}
function isVerifiedTaoyuanEmpty(_html) {
  return false;
}
function canonicalPageUrl(candidate, sourceUrl) {
  const source = new URL(sourceUrl);
  const parsed = new URL(decodeEntities2(candidate), source);
  if (!(/* @__PURE__ */ new Set(["http:", "https:"])).has(parsed.protocol) || parsed.host !== source.host || parsed.pathname !== source.pathname) {
    throw new ParserStructureError2("Taoyuan pagination left the verified official endpoint");
  }
  const keys = [...parsed.searchParams.keys()].sort();
  if (keys.join(",") !== "act,page" || parsed.searchParams.get("act") !== "caselist") {
    throw new ParserStructureError2("Taoyuan pagination contains unknown parameters");
  }
  const rawPage = parsed.searchParams.get("page") ?? "";
  if (!/^[1-9]\d*$/u.test(rawPage)) throw new ParserStructureError2("Taoyuan pagination page is invalid");
  parsed.protocol = "https:";
  parsed.hash = "";
  parsed.search = `?act=caselist&page=${rawPage}`;
  return { url: parsed.href, page: Number.parseInt(rawPage, 10) };
}
function anchorAttributes(anchor) {
  return {
    title: /\btitle\s*=\s*["']([^"']*)["']/iu.exec(anchor)?.[1]?.trim() ?? "",
    href: /\bhref\s*=\s*["']([^"']*)["']/iu.exec(anchor)?.[1]?.trim() ?? ""
  };
}
function parsePagination(document, expectedPage, sourceUrl) {
  const containers = divsWithClasses(document, ["pagination-area"]);
  if (containers.length !== 1) {
    throw new ParserStructureError2(`Taoyuan expected one pagination container; found ${containers.length}`);
  }
  const pagination = containers[0];
  const activeItems = [...pagination.matchAll(/<li\b[^>]*\bclass\s*=\s*["'][^"']*\bactive\b[^"']*["'][^>]*>([\s\S]*?)<\/li>/giu)];
  if (activeItems.length !== 1) throw new ParserStructureError2("Taoyuan pagination must expose one active page");
  const activeTitle = /\btitle\s*=\s*["']第(\d+)頁["']/iu.exec(activeItems[0][1] ?? "");
  const pageNumber = activeTitle ? Number.parseInt(activeTitle[1], 10) : 0;
  if (pageNumber !== expectedPage) {
    throw new ParserStructureError2(`Taoyuan pagination expected active page ${expectedPage}; found ${pageNumber || "none"}`);
  }
  const anchors = [...pagination.matchAll(/<a\b[^>]*>[\s\S]*?<\/a>/giu)].map((match) => anchorAttributes(match[0]));
  if (!anchors.length || anchors.some((anchor) => !anchor.title || !anchor.href)) {
    throw new ParserStructureError2("Taoyuan pagination contains an unlabelled link");
  }
  const paginationUrls = [];
  let nextUrl = null;
  for (const anchor of anchors) {
    const numberMatch = /^第(\d+)頁$/u.exec(anchor.title);
    const navigation = anchor.title === "\u4E0A\u4E00\u9801" || anchor.title === "\u4E0B\u4E00\u9801";
    if (!numberMatch && !navigation) throw new ParserStructureError2(`Taoyuan pagination has unknown control: ${anchor.title}`);
    if (anchor.href === "#") {
      if (numberMatch && Number.parseInt(numberMatch[1], 10) !== expectedPage) {
        throw new ParserStructureError2("Taoyuan non-current page uses an inert link");
      }
      continue;
    }
    const safe = canonicalPageUrl(anchor.href, sourceUrl);
    paginationUrls.push(safe.url);
    if (numberMatch && safe.page !== Number.parseInt(numberMatch[1], 10)) {
      throw new ParserStructureError2("Taoyuan pagination label and URL disagree");
    }
    if (anchor.title === "\u4E0A\u4E00\u9801" && safe.page !== expectedPage - 1) {
      throw new ParserStructureError2("Taoyuan previous-page ordering changed");
    }
    if (anchor.title === "\u4E0B\u4E00\u9801") {
      if (safe.page !== expectedPage + 1 || nextUrl) {
        throw new ParserStructureError2("Taoyuan next-page ordering changed or loops");
      }
      nextUrl = safe.url;
    }
  }
  return { pageNumber, nextUrl, paginationUrls: [...new Set(paginationUrls)] };
}
function parseTaoyuanPageHtml(html, expectedPage = 1, sourceUrl = "https://www.tyfd.gov.tw/cht/index.php?act=caselist") {
  const document = html.replace(/<!--[\s\S]*?-->/gu, "");
  const pagination = parsePagination(document, expectedPage, sourceUrl);
  const tables = divsWithClasses(document, ["table-content", "table-classic", "has-state"]);
  if (tables.length !== 1) throw new ParserStructureError2(`Taoyuan expected one live table container; found ${tables.length}`);
  const rows = divsWithClasses(tables[0], ["tr"]);
  if (rows.length < 1) throw new ParserStructureError2("Taoyuan table has no header row");
  const headers = divsWithClasses(rows[0], ["th"]).map(text2);
  const knownHeaderVariant = [TAOYUAN_HEADERS, TAOYUAN_HEADERS_WITH_UPDATE].some((variant) => headers.length === variant.length && headers.every((header, index) => header === variant[index]));
  if (!knownHeaderVariant) throw new ParserStructureError2(`Unexpected Taoyuan headers: ${JSON.stringify(headers)}`);
  const dataRows = rows.slice(1);
  const validEmpty = dataRows.length === 0 && EMPTY_MARKERS.some((marker) => text2(tables[0]).includes(marker));
  if (!dataRows.length && !validEmpty) throw new ParserStructureError2("Taoyuan zero rows without a recognized empty marker");
  const observations = validEmpty ? [] : dataRows.map((row, index) => {
    const cells = divsWithClasses(row, ["td"]);
    if (cells.length !== headers.length) throw new ParserStructureError2(`Taoyuan row ${index + 1} has ${cells.length} cells`);
    const acceptedAtMinute = firstDate(cells[0]);
    const [, caseClassRaw, caseTypeRaw, locationRaw, dispatchUnitsRaw, rawStatus] = cells.map(cellValue);
    if (!acceptedAtMinute || !/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/u.test(acceptedAtMinute) || !caseClassRaw || !locationRaw) {
      throw new ParserStructureError2(`Taoyuan row ${index + 1} lacks identity fields`);
    }
    return {
      acceptedAtRaw: `${acceptedAtMinute}:00`,
      caseClassRaw,
      caseTypeRaw: caseTypeRaw ?? "",
      locationRaw,
      dispatchUnitsRaw: dispatchUnitsRaw ?? "",
      rawStatus: rawStatus ?? "",
      sourceCaseId: null
    };
  });
  const update = /最後更新日期[：:]\s*(\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2})/u.exec(text2(document))?.[1] ?? null;
  return { ...pagination, observations, headers, validEmpty, sourceLastModifiedRaw: update };
}
function observationKey(row) {
  return JSON.stringify([row.acceptedAtRaw, row.caseClassRaw, row.caseTypeRaw, row.locationRaw]);
}
function combinePages(pages, source) {
  if (!pages.length || pages.length > source.crawl.maxPages) throw new ParserStructureError2("Taoyuan snapshot page count is outside bounds");
  const parsed = pages.map((page, index) => {
    if (page.page !== index + 1 || typeof page.url !== "string" || typeof page.html !== "string") {
      throw new ParserStructureError2("Taoyuan snapshot pages are missing or out of order");
    }
    if (index === 0) {
      const first = new URL(page.url);
      const sourceUrl = new URL(source.fetchUrl);
      if (first.protocol !== "https:" || first.origin !== sourceUrl.origin || first.pathname !== sourceUrl.pathname || first.searchParams.get("act") !== "caselist" || [...first.searchParams.keys()].some((key) => !["act", "page"].includes(key)) || first.searchParams.has("page") && first.searchParams.get("page") !== "1") {
        throw new ParserStructureError2("Taoyuan first page URL is invalid");
      }
    } else if (page.url !== canonicalPageUrl(page.url, source.fetchUrl).url) {
      throw new ParserStructureError2("Taoyuan page URL is not canonical");
    }
    return parseTaoyuanPageHtml(page.html, index + 1, source.fetchUrl);
  });
  for (let index = 0; index < parsed.length; index += 1) {
    const expectedNext = index + 1 < parsed.length ? canonicalPageUrl(pages[index + 1].url, source.fetchUrl).url : null;
    if (parsed[index].nextUrl !== expectedNext) throw new ParserStructureError2("Taoyuan snapshot does not terminate at the declared last page");
  }
  const updates = new Set(parsed.map((page) => page.sourceLastModifiedRaw));
  if (pages.length > 1 && (updates.size !== 1 || updates.has(null))) {
    throw new ParserStructureError2("Taoyuan pages were not captured from one official update");
  }
  const seen = /* @__PURE__ */ new Map();
  for (let pageIndex = 0; pageIndex < parsed.length; pageIndex += 1) {
    for (const row of parsed[pageIndex].observations) {
      const key = observationKey(row);
      const earlier = seen.get(key);
      if (earlier !== void 0 && earlier !== pageIndex) throw new ParserStructureError2("Taoyuan duplicate incident spans multiple pages");
      seen.set(key, pageIndex);
    }
  }
  const observations = parsed.flatMap((page) => page.observations);
  const validEmpty = parsed.length === 1 && parsed[0].validEmpty;
  if (!observations.length && !validEmpty) throw new ParserStructureError2("Taoyuan snapshot has no verified rows");
  return {
    observations,
    headers: parsed[0].headers,
    paginationUrls: [...new Set(parsed.flatMap((page) => page.paginationUrls))],
    pageCount: parsed.length,
    sourceLastModifiedRaw: parsed[0].sourceLastModifiedRaw,
    validEmpty
  };
}
function isBundle(value) {
  if (!value || typeof value !== "object") return false;
  const item = value;
  return item.format === TAOYUAN_BUNDLE_FORMAT && item.source_id === "taoyuan-fire" && item.listing_complete === true && Array.isArray(item.pages);
}
function parseTaoyuanSnapshotBody(body, source) {
  if (!body.trimStart().startsWith("{")) {
    const page = parseTaoyuanPageHtml(body, 1, source.fetchUrl);
    if (page.nextUrl) throw new ParserStructureError2("Taoyuan multi-page listing requires a complete validated snapshot bundle");
    if (page.validEmpty && !isVerifiedTaoyuanEmpty(body)) throw new ParserStructureError2("Taoyuan zero-row listing has no verified official empty contract");
    return {
      observations: page.observations,
      headers: page.headers,
      paginationUrls: page.paginationUrls,
      pageCount: 1,
      sourceLastModifiedRaw: page.sourceLastModifiedRaw,
      validEmpty: page.validEmpty
    };
  }
  let value;
  try {
    value = JSON.parse(body);
  } catch {
    throw new ParserStructureError2("Invalid Taoyuan snapshot bundle JSON");
  }
  if (!isBundle(value)) throw new ParserStructureError2("Invalid Taoyuan snapshot bundle contract");
  const parsed = combinePages(value.pages, source);
  if (value.source_last_modified_raw !== parsed.sourceLastModifiedRaw) {
    throw new ParserStructureError2("Taoyuan snapshot update metadata does not match its pages");
  }
  if (parsed.validEmpty && !isVerifiedTaoyuanEmpty(value.pages[0].html)) {
    throw new ParserStructureError2("Taoyuan zero-row listing has no verified official empty contract");
  }
  return parsed;
}
async function readResponse(response, remainingBytes) {
  const declared = Number(response.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > remainingBytes) throw new SourceFetchError("Taoyuan snapshot exceeds size limit", response.status, "SIZE");
  if (!response.body) throw new SourceFetchError("Taoyuan response has no body", response.status);
  const chunks = [];
  let bytes = 0;
  for await (const chunk of response.body) {
    bytes += chunk.byteLength;
    if (bytes > remainingBytes) throw new SourceFetchError("Taoyuan snapshot exceeds size limit", response.status, "SIZE");
    chunks.push(chunk);
  }
  const data = new Uint8Array(bytes);
  let offset = 0;
  for (const chunk of chunks) {
    data.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return { html: new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(data), bytes };
}
async function fetchOfficialPage(url, source, signal, remainingBytes, fetcher) {
  const approved = new URL(source.fetchUrl);
  let current = new URL(url);
  if (current.protocol !== "https:" || current.origin !== approved.origin) throw new SourceFetchError("Taoyuan page left approved origin", null, "REDIRECT");
  for (let redirects = 0; redirects <= MAX_REDIRECTS; redirects += 1) {
    const response = await fetcher(current, {
      method: "GET",
      redirect: "manual",
      signal,
      headers: { Accept: "text/html,application/xhtml+xml", "User-Agent": USER_AGENT }
    });
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      const location = response.headers.get("location");
      if (!location || redirects === MAX_REDIRECTS) throw new SourceFetchError("Taoyuan redirect limit", response.status, "REDIRECT");
      const next = new URL(location, current);
      if (next.protocol !== "https:" || next.origin !== approved.origin) throw new SourceFetchError("Taoyuan redirect left approved origin", response.status, "REDIRECT");
      await response.body?.cancel();
      current = next;
      continue;
    }
    if (!response.ok) throw new SourceFetchError(`Taoyuan page returned HTTP ${response.status}`, response.status, "HTTP");
    const contentType = response.headers.get("content-type")?.toLowerCase() ?? "";
    if (!["text/html", "application/xhtml+xml"].some((allowed) => contentType.includes(allowed))) {
      throw new SourceFetchError(`Unexpected Taoyuan content type: ${contentType || "missing"}`, response.status, "CONTENT_TYPE");
    }
    return { ...await readResponse(response, remainingBytes), response, finalUrl: current.href };
  }
  throw new SourceFetchError("Taoyuan redirect limit", null, "REDIRECT");
}
function pageFingerprint(page) {
  return JSON.stringify({
    observations: page.observations,
    nextUrl: page.nextUrl,
    sourceLastModifiedRaw: page.sourceLastModifiedRaw
  });
}
async function sha256Hex(value) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}
async function fetchTaoyuanSnapshot(source, fetcher = fetch) {
  const started = Date.now();
  const signal = AbortSignal.timeout(source.crawl.timeoutMs);
  const pages = [];
  let nextUrl = source.fetchUrl;
  let totalBytes = 0;
  let firstResponse = null;
  const visited = /* @__PURE__ */ new Set();
  while (nextUrl) {
    if (pages.length >= source.crawl.maxPages) throw new SourceFetchError("Taoyuan page limit exceeded", null, "PAGINATION");
    if (visited.has(nextUrl)) throw new SourceFetchError("Taoyuan pagination loop", null, "PAGINATION");
    visited.add(nextUrl);
    const fetched = await fetchOfficialPage(nextUrl, source, signal, source.crawl.maxResponseBytes - totalBytes, fetcher);
    firstResponse ??= fetched.response;
    totalBytes += fetched.bytes;
    const pageNumber = pages.length + 1;
    const parsed = parseTaoyuanPageHtml(fetched.html, pageNumber, source.fetchUrl);
    pages.push({ page: pageNumber, url: pageNumber === 1 ? source.fetchUrl : nextUrl, html: fetched.html });
    nextUrl = parsed.nextUrl;
  }
  if (pages.length > 1) {
    const check = await fetchOfficialPage(source.fetchUrl, source, signal, source.crawl.maxResponseBytes - totalBytes, fetcher);
    totalBytes += check.bytes;
    const before = parseTaoyuanPageHtml(pages[0].html, 1, source.fetchUrl);
    const after = parseTaoyuanPageHtml(check.html, 1, source.fetchUrl);
    if (pageFingerprint(before) !== pageFingerprint(after)) {
      throw new SourceFetchError("Taoyuan listing changed during pagination", firstResponse?.status ?? null, "PAGINATION");
    }
  }
  const preliminary = combinePages(pages, source);
  if (preliminary.validEmpty && !isVerifiedTaoyuanEmpty(pages[0].html)) {
    throw new ParserStructureError2("Taoyuan zero-row listing has no verified official empty contract");
  }
  const bundle = {
    format: TAOYUAN_BUNDLE_FORMAT,
    source_id: "taoyuan-fire",
    listing_complete: true,
    source_last_modified_raw: preliminary.sourceLastModifiedRaw,
    pages
  };
  const body = JSON.stringify(bundle);
  const bodyBytes = new TextEncoder().encode(body).byteLength;
  if (bodyBytes > source.crawl.maxResponseBytes) throw new SourceFetchError("Taoyuan bundle exceeds size limit", firstResponse?.status ?? null, "SIZE");
  return {
    body,
    bodyBytes,
    bodySha256: await sha256Hex(body),
    fetchedAt: (/* @__PURE__ */ new Date()).toISOString(),
    finalUrl: source.fetchUrl,
    httpStatus: firstResponse?.status ?? 0,
    contentType: TAOYUAN_BUNDLE_MEDIA_TYPE,
    durationMs: Date.now() - started,
    parsed: preliminary
  };
}

// identity-research/capture.mjs
import { createHash } from "node:crypto";
import {
  chmod,
  mkdir,
  open,
  readdir,
  readFile,
  rename,
  stat,
  unlink
} from "node:fs/promises";
import { basename, join } from "node:path";
var IDENTITY_EVIDENCE_TRIGGERS = Object.freeze([
  "CASE_KEY_CHANGE_CANDIDATE",
  "CASE_TYPE_MUTATION",
  "LOCATION_MUTATION",
  "IDENTITY_AMBIGUITY",
  "SCHEMA_DRIFT",
  "PAGINATION_DRIFT",
  "UNEXPECTED_EMPTY"
]);
var DEFAULT_RETENTION_MS = 21 * 24 * 60 * 60 * 1e3;
var DEFAULT_MAX_FILES = 200;
var DEFAULT_MAX_BYTES = 20 * 1024 * 1024;
var PROVENANCE = /* @__PURE__ */ new Set([
  "REAL_OFFICIAL_OBSERVATION",
  "SANITIZED_REAL_EVIDENCE",
  "SYNTHETIC_TEST_FIXTURE",
  "RECONSTRUCTED_CANONICAL_EVIDENCE"
]);
var FILE_PATTERN = /^evidence-[0-9TZ.-]+-[a-f0-9]{16}\.json$/;
var FORBIDDEN_KEYS = /^(authorization|cookie|credential|password|secret|token|rawHtml|rawBody|body)$/i;
var queues = /* @__PURE__ */ new Map();
function queueFor(directory, operation) {
  const previous = queues.get(directory) ?? Promise.resolve();
  const next = previous.catch(() => void 0).then(operation);
  const tracked = next.finally(() => {
    if (queues.get(directory) === tracked) queues.delete(directory);
  });
  queues.set(directory, tracked);
  return next;
}
function assertSafeValue(value, path = "evidence") {
  if (Array.isArray(value)) {
    value.forEach((item, index) => assertSafeValue(item, `${path}[${index}]`));
    return;
  }
  if (!value || typeof value !== "object") return;
  for (const [key, nested] of Object.entries(value)) {
    if (FORBIDDEN_KEYS.test(key)) {
      throw new Error(`unsafe diagnostic field: ${path}.${key}`);
    }
    assertSafeValue(nested, `${path}.${key}`);
  }
}
function canonicalize(value) {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value).sort(([left], [right]) => left.localeCompare(right)).map(([key, nested]) => [key, canonicalize(nested)])
  );
}
function validateRecord(record) {
  if (!record || typeof record !== "object" || Array.isArray(record)) {
    throw new Error("diagnostic evidence must be an object");
  }
  if (!IDENTITY_EVIDENCE_TRIGGERS.includes(record.trigger_type)) {
    throw new Error(`unsupported diagnostic trigger: ${record.trigger_type ?? "missing"}`);
  }
  for (const field of ["source_id", "captured_at", "snapshot_before_id", "snapshot_after_id"]) {
    if (typeof record[field] !== "string" || record[field].length === 0) {
      throw new Error(`missing diagnostic field: ${field}`);
    }
  }
  if (!Number.isFinite(Date.parse(record.captured_at))) {
    throw new Error("captured_at must be an ISO timestamp");
  }
  if (!PROVENANCE.has(record.provenance)) {
    throw new Error(`unsupported evidence provenance: ${record.provenance ?? "missing"}`);
  }
  assertSafeValue(record);
}
function normalizedRecord(record) {
  validateRecord(record);
  const withoutHash = canonicalize({
    version: 2,
    source_id: record.source_id,
    provenance: record.provenance,
    captured_at: record.captured_at,
    trigger_type: record.trigger_type,
    snapshot_before_id: record.snapshot_before_id,
    snapshot_after_id: record.snapshot_after_id,
    schema_fingerprint: record.schema_fingerprint ?? null,
    row_count_before: record.row_count_before ?? null,
    row_count_after: record.row_count_after ?? null,
    candidate_count: record.candidate_count ?? null,
    changed_fields: record.changed_fields ?? [],
    research_classification: record.research_classification ?? "UNCLASSIFIED",
    before_observation_id: record.before_observation_id ?? null,
    after_observation_id: record.after_observation_id ?? null,
    before_time: record.before_time ?? null,
    after_time: record.after_time ?? null,
    old_source_key: record.old_source_key ?? null,
    new_source_key: record.new_source_key ?? null,
    competing_candidates: record.competing_candidates ?? [],
    evidence: record.evidence ?? null
  });
  const evidenceHash = createHash("sha256").update(JSON.stringify(withoutHash)).digest("hex");
  return { ...withoutHash, evidence_hash: evidenceHash };
}
async function safeEntries(directory) {
  const entries = await readdir(directory, { withFileTypes: true });
  return entries.filter((entry) => entry.isFile() && FILE_PATTERN.test(entry.name));
}
async function removeFile(path, errors, remove = unlink) {
  try {
    await remove(path);
    return true;
  } catch (error) {
    errors.push({ file: basename(path), error: String(error) });
    return false;
  }
}
async function cleanupIdentityEvidence(directory, options = {}) {
  const now = options.now ?? Date.now();
  const retentionMs = options.retentionMs ?? DEFAULT_RETENTION_MS;
  const maxFiles = options.maxFiles ?? DEFAULT_MAX_FILES;
  const maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES;
  const remove = options.remove ?? unlink;
  const errors = [];
  const removed = [];
  await mkdir(directory, { recursive: true, mode: 448 });
  await chmod(directory, 448);
  const directoryEntries = await readdir(directory, { withFileTypes: true });
  for (const entry of directoryEntries) {
    if (entry.isFile() && entry.name.startsWith(".partial-")) {
      if (await removeFile(join(directory, entry.name), errors, remove)) removed.push(entry.name);
    }
  }
  const retained = [];
  for (const entry of await safeEntries(directory)) {
    const path = join(directory, entry.name);
    try {
      const fileStat = await stat(path);
      const parsed = JSON.parse(await readFile(path, "utf8"));
      if (typeof parsed.evidence_hash !== "string") throw new Error("missing evidence_hash");
      if (now - Date.parse(parsed.captured_at) > retentionMs) {
        if (await removeFile(path, errors, remove)) removed.push(entry.name);
        continue;
      }
      retained.push({ name: entry.name, path, size: fileStat.size, capturedAt: Date.parse(parsed.captured_at) });
    } catch (error) {
      if (await removeFile(path, errors, remove)) removed.push(entry.name);
      errors.push({ file: entry.name, error: `corrupt evidence removed: ${String(error)}` });
    }
  }
  retained.sort((left, right) => left.capturedAt - right.capturedAt || left.name.localeCompare(right.name));
  let totalBytes = retained.reduce((sum, item) => sum + item.size, 0);
  while (retained.length > maxFiles || totalBytes > maxBytes) {
    const oldest = retained.shift();
    if (!oldest) break;
    if (await removeFile(oldest.path, errors, remove)) {
      removed.push(oldest.name);
      totalBytes -= oldest.size;
    } else {
      break;
    }
  }
  return { retained: retained.length, totalBytes, removed, errors };
}
async function captureIdentityEvidence(directory, record, options = {}) {
  return queueFor(directory, async () => {
    let partialPath;
    try {
      const normalized = normalizedRecord(record);
      await mkdir(directory, { recursive: true, mode: 448 });
      await chmod(directory, 448);
      for (const entry of await safeEntries(directory)) {
        try {
          const existing = JSON.parse(await readFile(join(directory, entry.name), "utf8"));
          if (existing.evidence_hash === normalized.evidence_hash) {
            return { status: "DUPLICATE", evidenceHash: normalized.evidence_hash, file: entry.name };
          }
        } catch {
        }
      }
      const timestamp = normalized.captured_at.replace(/[:]/g, "-");
      const name = `evidence-${timestamp}-${normalized.evidence_hash.slice(0, 16)}.json`;
      const finalPath = join(directory, name);
      partialPath = join(directory, `.partial-${process.pid}-${normalized.evidence_hash.slice(0, 16)}`);
      const handle = await open(partialPath, "wx", 384);
      try {
        await handle.writeFile(`${JSON.stringify(normalized, null, 2)}
`, "utf8");
        await handle.sync();
      } finally {
        await handle.close();
      }
      if (options.beforeRename) await options.beforeRename(partialPath, finalPath);
      await rename(partialPath, finalPath);
      partialPath = void 0;
      await chmod(finalPath, 384);
      const cleanup = await cleanupIdentityEvidence(directory, options);
      return { status: "CAPTURED", evidenceHash: normalized.evidence_hash, file: name, cleanup };
    } catch (error) {
      if (partialPath) await unlink(partialPath).catch(() => void 0);
      return { status: "FAILED", error: String(error) };
    }
  });
}
async function summarizeIdentityEvidence(directory) {
  const summary = { files: 0, bytes: 0, triggers: {}, sources: {}, corrupt: 0 };
  try {
    for (const entry of await safeEntries(directory)) {
      try {
        const path = join(directory, entry.name);
        const [fileStat, parsed] = await Promise.all([
          stat(path),
          readFile(path, "utf8").then(JSON.parse)
        ]);
        summary.files += 1;
        summary.bytes += fileStat.size;
        summary.triggers[parsed.trigger_type] = (summary.triggers[parsed.trigger_type] ?? 0) + 1;
        summary.sources[parsed.source_id] = (summary.sources[parsed.source_id] ?? 0) + 1;
      } catch {
        summary.corrupt += 1;
      }
    }
  } catch (error) {
    if (error?.code !== "ENOENT") throw error;
  }
  return summary;
}

// identity-research/pi-capture.ts
var TARGETS = ["taoyuan-fire", "chiayi-city-fire"];
var MAX_BYTES = 1048576;
var RETENTION_MS = 21 * 864e5;
var MAX_FILES = 200;
var MAX_STORAGE_BYTES = 20 * 1024 * 1024;
var DEFAULT_DIR = resolve(process.env.IDENTITY_CAPTURE_DATA_DIR ?? resolve(process.env.HOME ?? ".", ".local/state/tccfd-identity-capture"));
var hash = (value) => createHash2("sha256").update(value).digest("hex");
var emptyStats = () => ({
  attempts: 0,
  validSnapshots: 0,
  failedSnapshots: 0,
  lastAttemptAt: null,
  lastValidAt: null,
  lastFailure: null,
  candidateRevisions: 0,
  confirmedRevisions: 0,
  ambiguousRelationships: 0,
  potentialFalseSplits: 0,
  potentialFalseMerges: 0,
  identityCollisions: 0
});
var initialState = () => ({ version: 1, previous: {}, stats: {
  "taoyuan-fire": emptyStats(),
  "chiayi-city-fire": emptyStats()
}, lastRunAt: null });
async function ensurePrivate(path) {
  await mkdir2(path, { recursive: true, mode: 448 });
  await chmod2(path, 448);
  if ((await stat2(path)).mode & 63) throw new Error("INSECURE_DATA_DIRECTORY");
}
async function atomicJson(path, value) {
  const temporary = `${path}.${process.pid}.${randomUUID()}.tmp`;
  await writeFile(temporary, `${JSON.stringify(value, null, 2)}
`, { flag: "wx", mode: 384 });
  await rename2(temporary, path);
  await chmod2(path, 384);
}
async function loadState(path) {
  try {
    return JSON.parse(await readFile2(path, "utf8"));
  } catch (error) {
    if (error.code === "ENOENT") return initialState();
    throw error;
  }
}
async function boundedBody(response) {
  if (!response.body) throw new Error("EMPTY_BODY");
  const chunks = [];
  let bytes = 0;
  for await (const chunk of response.body) {
    bytes += chunk.byteLength;
    if (bytes > MAX_BYTES) throw new Error("BODY_LIMIT");
    chunks.push(chunk);
  }
  const data = Buffer.concat(chunks);
  return { text: new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(data), bytes };
}
function contentTypeAllowed(sourceId, contentType) {
  if (sourceId === "chiayi-city-fire") return /^(?:text\/html|text\/plain|application\/xhtml\+xml)(?:\s*;|\s*$)/iu.test(contentType);
  return /^(?:text\/html|application\/xhtml\+xml)(?:\s*;|\s*$)/iu.test(contentType);
}
async function fetchSnapshot(sourceId, at, fetchImpl) {
  const source = sourceDefinition(sourceId);
  if (sourceId === "taoyuan-fire") {
    const fetched = await fetchTaoyuanSnapshot(source, fetchImpl);
    const parsed2 = parseTaoyuanSnapshotBody(fetched.body, source);
    if (parsed2.observations.length === 0) throw new Error("UNEXPECTED_EMPTY");
    return researchSnapshot(sourceId, at, fetched.body, fetched.contentType, parsed2, source);
  }
  const url = sourceId === "chiayi-city-fire" ? source.fetchUrl : source.sourceUrl;
  const response = await fetchImpl(url, {
    method: "GET",
    redirect: "manual",
    signal: AbortSignal.timeout(2e4),
    headers: { Accept: sourceId === "chiayi-city-fire" ? "text/plain,text/html;q=0.9" : "text/html" }
  });
  if (response.status >= 300 && response.status < 400) throw new Error("REDIRECT_CHANGE");
  if (!response.ok) throw new Error(`HTTP_FAILURE_${response.status}`);
  const contentType = response.headers.get("content-type") ?? "";
  if (!contentTypeAllowed(sourceId, contentType)) throw new Error("CONTENT_TYPE_DRIFT");
  const declared = Number(response.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > MAX_BYTES) throw new Error("BODY_LIMIT");
  const body = await boundedBody(response);
  const parsed = parseChiayiCityHtml(body.text);
  return researchSnapshot(sourceId, at, body.text, contentType, { ...parsed, pageCount: 1 }, source);
}
async function researchSnapshot(sourceId, at, raw, contentType, parsed, source) {
  const schemaFingerprint = hash(JSON.stringify({
    headers: parsed.headers,
    pageCount: parsed.pageCount,
    contentType: contentType.split(";", 1)[0]?.trim().toLowerCase()
  }));
  const snapshotId = `${sourceId}:${at}:${hash(raw).slice(0, 16)}`;
  const rows = [];
  for (let index = 0; index < parsed.observations.length; index += 1) {
    const normalized = normalizeObservation(parsed.observations[index], source);
    const identity = await generateCaseIdentity(normalized, sourceId);
    rows.push({
      sourceId,
      observationId: `${snapshotId}:row:${index}`,
      observationTime: at,
      officialAcceptedTime: normalized.acceptedAt,
      caseClass: normalized.caseClass,
      caseType: normalized.caseType,
      location: normalized.locationNormalized,
      dispatchUnits: normalized.dispatchUnits,
      officialStatus: normalized.rawStatus,
      existingSourceKey: identity.sourceKey,
      caseRecordId: null,
      officialId: normalized.sourceCaseId,
      snapshotId,
      rowPosition: index,
      transportResult: "SUCCESS",
      parseResult: "SUCCESS",
      schemaFingerprint
    });
  }
  return {
    sourceId,
    snapshotId,
    observedAt: at,
    complete: true,
    transportResult: "SUCCESS",
    parseResult: "SUCCESS",
    schemaFingerprint,
    rows
  };
}
function triggerFor(relationship) {
  const triggers = [];
  if (relationship.changedFields.includes("existingSourceKey")) triggers.push("CASE_KEY_CHANGE_CANDIDATE");
  if (relationship.changedFields.includes("caseType")) triggers.push("CASE_TYPE_MUTATION");
  if (relationship.changedFields.includes("location")) triggers.push("LOCATION_MUTATION");
  if (relationship.classification === "AMBIGUOUS") triggers.push("IDENTITY_AMBIGUITY");
  return triggers;
}
async function captureRelationship(evidenceDir, before, after, relationship, trigger) {
  const oldRow = before.rows.find((row) => row.observationId === relationship.beforeObservationId);
  const newRow = after.rows.find((row) => row.observationId === relationship.afterObservationId);
  return captureIdentityEvidence(evidenceDir, {
    source_id: before.sourceId,
    provenance: "REAL_OFFICIAL_OBSERVATION",
    captured_at: after.observedAt,
    trigger_type: trigger,
    snapshot_before_id: before.snapshotId,
    snapshot_after_id: after.snapshotId,
    before_observation_id: oldRow.observationId,
    after_observation_id: newRow.observationId,
    before_time: before.observedAt,
    after_time: after.observedAt,
    old_source_key: oldRow.existingSourceKey,
    new_source_key: newRow.existingSourceKey,
    schema_fingerprint: after.schemaFingerprint,
    row_count_before: before.rows.length,
    row_count_after: after.rows.length,
    candidate_count: 1 + relationship.competingCandidates.length,
    changed_fields: relationship.changedFields,
    competing_candidates: relationship.competingCandidates,
    research_classification: relationship.classification,
    evidence: {
      candidate_pair_id: relationship.candidatePairId,
      before: {
        accepted_at: oldRow.officialAcceptedTime,
        case_class: oldRow.caseClass,
        case_type: oldRow.caseType,
        location: oldRow.location,
        dispatch_units: oldRow.dispatchUnits,
        official_status: oldRow.officialStatus,
        row_position: oldRow.rowPosition
      },
      after: {
        accepted_at: newRow.officialAcceptedTime,
        case_class: newRow.caseClass,
        case_type: newRow.caseType,
        location: newRow.location,
        dispatch_units: newRow.dispatchUnits,
        official_status: newRow.officialStatus,
        row_position: newRow.rowPosition
      },
      supporting: relationship.supportingEvidence,
      contradicting: relationship.contradictingEvidence,
      missing: relationship.missingEvidence
    }
  }, { retentionMs: RETENTION_MS, maxFiles: MAX_FILES, maxBytes: MAX_STORAGE_BYTES });
}
function errorCode(error) {
  if (error instanceof Error && error.name === "TimeoutError") return "TIMEOUT";
  const message = error instanceof Error ? error.message : "UNKNOWN";
  if (/Taoyuan zero-row listing has no verified official empty contract/iu.test(message)) return "UNEXPECTED_EMPTY";
  const http = /(?:HTTP_FAILURE_|HTTP )(\d{3})/u.exec(message);
  if (http) return `HTTP_FAILURE_${http[1]}`;
  if (/pagination/iu.test(message)) return "PAGINATION_DRIFT";
  if (/^(?:UNEXPECTED_EMPTY|HTTP_FAILURE_\d{3}|REDIRECT_CHANGE|CONTENT_TYPE_DRIFT|BODY_LIMIT|EMPTY_BODY)$/u.test(message)) return message;
  if (/fetch/iu.test(message) || error instanceof TypeError) return "FETCH_FAILURE";
  return "SCHEMA_DRIFT";
}
async function captureFailure(evidenceDir, sourceId, at, previous, code, error) {
  if (!["PAGINATION_DRIFT", "UNEXPECTED_EMPTY", "SCHEMA_DRIFT"].includes(code)) return null;
  const trigger = code === "PAGINATION_DRIFT" ? "PAGINATION_DRIFT" : code === "UNEXPECTED_EMPTY" ? "UNEXPECTED_EMPTY" : "SCHEMA_DRIFT";
  return captureIdentityEvidence(evidenceDir, {
    source_id: sourceId,
    provenance: "REAL_OFFICIAL_OBSERVATION",
    captured_at: at,
    trigger_type: trigger,
    snapshot_before_id: previous?.snapshotId ?? "NO_PREVIOUS_VALID_SNAPSHOT",
    snapshot_after_id: `${sourceId}:failed:${at}`,
    schema_fingerprint: previous?.schemaFingerprint ?? null,
    row_count_before: previous?.rows.length ?? null,
    row_count_after: null,
    candidate_count: 0,
    changed_fields: [],
    research_classification: "INSUFFICIENT_EVIDENCE",
    evidence: {
      error_code: code,
      error_class: error instanceof Error ? error.name : "UNKNOWN",
      failure_is_empty: false
    }
  }, { retentionMs: RETENTION_MS, maxFiles: MAX_FILES, maxBytes: MAX_STORAGE_BYTES });
}
async function runCapture({
  dataDir = DEFAULT_DIR,
  fetchImpl = fetch,
  now = () => /* @__PURE__ */ new Date(),
  targets = TARGETS
} = {}) {
  await ensurePrivate(dataDir);
  const lockPath = resolve(dataDir, ".run.lock");
  let lock;
  try {
    lock = await open2(lockPath, "wx", 384);
  } catch (error) {
    if (error.code === "EEXIST") return { skipped: "RUN_IN_PROGRESS" };
    throw error;
  }
  const statePath = resolve(dataDir, "state.json");
  const evidenceDir = resolve(dataDir, "evidence");
  try {
    const state = await loadState(statePath);
    const at = now().toISOString();
    const results = {};
    for (const sourceId of targets) {
      const stats = state.stats[sourceId] ??= emptyStats();
      stats.attempts += 1;
      stats.lastAttemptAt = at;
      try {
        const current = await fetchSnapshot(sourceId, at, fetchImpl);
        const previous = state.previous[sourceId];
        const captures = [];
        let impact = null;
        let replay = null;
        if (previous) {
          const analysis = analyzeSnapshots(previous, current);
          impact = buildImpactReport([analysis]);
          const observations = [...previous.rows, ...current.rows];
          replay = ["CURRENT", "CONFIRMED_REVISION_ONLY", "DROP_CASE_TYPE"].map((strategy) => replayIdentityStrategy(
            observations,
            analysis.relationships,
            strategy
          ));
          for (const relationship of analysis.relationships) for (const trigger of triggerFor(relationship)) {
            captures.push(await captureRelationship(evidenceDir, previous, current, relationship, trigger));
          }
          stats.candidateRevisions += impact.suspectedRevisions;
          stats.confirmedRevisions += impact.confirmedRevisions;
          stats.ambiguousRelationships += impact.ambiguousRelationships;
          stats.potentialFalseSplits += impact.potentialExtraCaseCreated;
          stats.potentialFalseMerges += replay.find((item) => item.strategy === "DROP_CASE_TYPE")?.potentialFalseMerges ?? 0;
        }
        state.previous[sourceId] = current;
        stats.validSnapshots += 1;
        stats.lastValidAt = at;
        stats.lastFailure = null;
        results[sourceId] = {
          outcome: "VALID_SNAPSHOT",
          rows: current.rows.length,
          snapshotId: current.snapshotId,
          captures,
          impact,
          replay
        };
      } catch (error) {
        const code = errorCode(error);
        const repeatedFailure = stats.lastFailure === code;
        stats.failedSnapshots += 1;
        stats.lastFailure = code;
        const capture = repeatedFailure ? { status: "SUPPRESSED_REPEATED_FAILURE" } : await captureFailure(evidenceDir, sourceId, at, state.previous[sourceId], code, error);
        results[sourceId] = { outcome: "FAILED", errorCode: code, failureIsEmpty: false, capture };
      }
    }
    state.lastRunAt = at;
    await atomicJson(statePath, state);
    const cleanup = await cleanupIdentityEvidence(
      evidenceDir,
      { retentionMs: RETENTION_MS, maxFiles: MAX_FILES, maxBytes: MAX_STORAGE_BYTES }
    );
    return { at, results, cleanup };
  } finally {
    await lock?.close();
    await rm(lockPath, { force: true });
  }
}
async function captureReport(dataDir = DEFAULT_DIR) {
  await ensurePrivate(dataDir);
  const state = await loadState(resolve(dataDir, "state.json"));
  const evidence = await summarizeIdentityEvidence(resolve(dataDir, "evidence"));
  return {
    generatedAt: (/* @__PURE__ */ new Date()).toISOString(),
    observer: "TAO_CYI_IDENTITY_CAPTURE",
    productionWrites: false,
    retention: { days: 21, maxFiles: MAX_FILES, maxBytes: MAX_STORAGE_BYTES },
    scheduleRecommendation: "5 minutes",
    stats: state.stats,
    evidence,
    verdict: state.lastRunAt ? "IDENTITY_CAPTURE_ACTIVE" : "NO_OBSERVATIONS"
  };
}
if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  const mode = process.argv[2] ?? "once";
  try {
    if (mode === "once") console.log(JSON.stringify(await runCapture()));
    else if (mode === "report") console.log(JSON.stringify(await captureReport(), null, 2));
    else throw new Error("Usage: pi-capture.bundle.mjs [once|report]");
  } catch (error) {
    console.error(error instanceof Error ? error.message : "UNKNOWN");
    process.exitCode = 1;
  }
}
export {
  captureReport,
  runCapture
};
