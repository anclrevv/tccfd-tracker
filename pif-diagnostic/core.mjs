// Diagnostic-only comparison. None of these candidates is a case source key.
export class DiagnosticContractError extends Error {
  constructor(code, safeDetails = null) { super(code); this.code = code; this.safeDetails = safeDetails; }
}

const HEADERS = ["案類", "發生地點", "派遣分隊", "執行狀況", "受理時間"];
const ID_NAME = /(?:^|[-_])(?:case|incident|event|dispatch|task|record)?(?:id|no|seq|serial|guid|uuid)(?:$|[-_])/iu;
const MAX_HTML_BYTES = 524_288;

function decodeText(html) {
  return html.replace(/<[^>]*>/gu, " ")
    .replace(/&#(x[0-9a-f]+|\d+);/giu, (_, digits) => {
      const hex = digits[0]?.toLowerCase() === "x";
      const point = Number.parseInt(hex ? digits.slice(1) : digits, hex ? 16 : 10);
      return Number.isInteger(point) && point > 0 && point <= 0x10ffff
        ? String.fromCodePoint(point) : "�";
    })
    .replace(/&(?:nbsp|amp|lt|gt|quot|#39);/giu, (entity) => ({
      "&nbsp;": " ", "&amp;": "&", "&lt;": "<", "&gt;": ">", "&quot;": '"', "&#39;": "'",
    })[entity.toLowerCase()] ?? entity)
    .replace(/\s+/gu, " ").trim();
}

function attributeNames(tag) {
  return [...tag.matchAll(/\s([a-z][\w:-]*)\s*(?:=|(?=>))/giu)].map((match) => match[1].toLowerCase());
}

function namedAttributes(html, tagName) {
  return [...html.matchAll(new RegExp(`<${tagName}\\b[^>]*>`, "giu"))]
    .flatMap((match) => attributeNames(match[0])).sort();
}

export function parsePingtungDiagnosticHtml(html) {
  if (new TextEncoder().encode(html).length > MAX_HTML_BYTES) throw new DiagnosticContractError("BODY_LIMIT");
  const tables = [...html.matchAll(/<table\b(?=[^>]*\bclass=["'][^"']*\bnews-table\b)[^>]*>[\s\S]*?<\/table>/giu)];
  if (tables.length !== 1) throw new DiagnosticContractError("SCHEMA_DRIFT");
  const table = tables[0][0];
  const head = /<thead\b[^>]*>([\s\S]*?)<\/thead>/iu.exec(table)?.[1];
  const body = /<tbody\b[^>]*>([\s\S]*?)<\/tbody>/iu.exec(table)?.[1];
  if (head === undefined || body === undefined) throw new DiagnosticContractError("SCHEMA_DRIFT");
  const headers = [...head.matchAll(/<th\b[^>]*>([\s\S]*?)<\/th>/giu)].map((match) => decodeText(match[1]));
  if (headers.length !== HEADERS.length || headers.some((name, index) => name !== HEADERS[index])) {
    throw new DiagnosticContractError("SCHEMA_DRIFT");
  }
  const rowHtml = [...body.matchAll(/<tr\b[^>]*>[\s\S]*?<\/tr>/giu)].map((match) => match[0]);
  if (rowHtml.length > 200) throw new DiagnosticContractError("ROW_LIMIT");
  const rows = rowHtml.map((markup, index) => {
    const cells = [...markup.matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/giu)].map((match) => decodeText(match[1]));
    if (cells.length !== HEADERS.length || !cells[0] || !cells[1] ||
      !/^\d{4}\/\d{2}\/\d{2} \d{2}:\d{2}$/u.test(cells[4] ?? "")) {
      throw new DiagnosticContractError(`SCHEMA_DRIFT_ROW_${index + 1}`, {
        row_index: index + 1,
        cell_count: cells.length,
        empty_cell_indexes: cells.map((value, cellIndex) => value ? null : cellIndex).filter((value) => value !== null),
        timestamp_shape: cells[4] ? cells[4].replace(/\d/gu, "#") : null,
        row_attribute_names: [...new Set(namedAttributes(markup, "tr"))],
        cell_attribute_names: [...new Set(namedAttributes(markup, "td"))],
      });
    }
    return { caseClass: cells[0], caseType: "", location: cells[1], dispatchUnits: cells[2],
      status: cells[3], acceptedMinute: cells[4], rowHtml: markup };
  });
  const rowMarkup = rowHtml.join("\n");
  const hiddenInputs = [...html.matchAll(/<input\b(?=[^>]*\btype=["']hidden["'])[^>]*>/giu)].map((match) => match[0]);
  const hiddenNames = hiddenInputs.flatMap((tag) => [...tag.matchAll(/\bname=["']([^"']+)["']/giu)].map((match) => match[1]));
  const rowAttributes = namedAttributes(rowMarkup, "tr");
  const cellAttributes = namedAttributes(rowMarkup, "td");
  const rowLinkAttributes = namedAttributes(rowMarkup, "a");
  const rowInputAttributes = namedAttributes(rowMarkup, "input");
  const scripts = [...html.matchAll(/<script\b[^>]*\bsrc=["']([^"']+)["'][^>]*>/giu)].map((match) => match[1]).sort();
  const paginationClue = /<a\b[^>]*href=["'][^"']*(?:News119)?\?[^"']*(?:page(?:index)?|p)=/iu.test(html) ||
    /<form\b[^>]*>[\s\S]*?<input\b[^>]*name=["'](?:page(?:index)?|p)["']/iu.test(html);
  const schema = { headers, rowAttributes: [...new Set(rowAttributes)], cellAttributes: [...new Set(cellAttributes)],
    rowLinkAttributes: [...new Set(rowLinkAttributes)], rowInputAttributes: [...new Set(rowInputAttributes)],
    hiddenNames: [...new Set(hiddenNames)].sort(), scripts };
  const officialIdCandidates = [...new Set([...rowAttributes, ...cellAttributes, ...rowLinkAttributes,
    ...rowInputAttributes, ...hiddenNames].filter((name) => ID_NAME.test(name)))].sort();
  const secondPrecisionCandidates = rowHtml.some((markup) => /\d{4}\/\d{2}\/\d{2} \d{2}:\d{2}:\d{2}/u.test(markup));
  return { rows, schema, paginationClue, officialIdCandidates, secondPrecisionCandidates,
    emptyUnverified: rows.length === 0 };
}

export function candidate(row, level) {
  const parts = [row.acceptedMinute, row.caseClass, row.caseType, row.location, row.dispatchUnits];
  return JSON.stringify(parts.slice(0, level));
}

export function collisionGroups(rows, level) {
  const counts = new Map();
  for (const row of rows) {
    const key = candidate(row, level);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return new Map([...counts].filter(([, count]) => count > 1));
}

function uniqueRows(rows, level) {
  const collisions = collisionGroups(rows, level);
  return new Map(rows.map((row, index) => [candidate(row, level), { row, index }])
    .filter(([key]) => !collisions.has(key)));
}

export function diagnoseSnapshot(previous, current, absent = new Map()) {
  const signals = [];
  for (const level of [1, 2, 3, 4, 5]) {
    for (const [key, count] of collisionGroups(current.rows, level)) {
      signals.push({ kind: "DIAG_COLLISION", candidate: key, details: { level, count } });
    }
  }
  if (current.emptyUnverified) signals.push({ kind: "PIF_EMPTY_UNVERIFIED", candidate: null, details: {} });
  if (current.paginationClue) signals.push({ kind: "PIF_COMPLETENESS_CHANGED", candidate: null, details: {} });
  if (current.secondPrecisionCandidates) signals.push({ kind: "PIF_SECOND_PRECISION_CANDIDATE", candidate: null, details: {} });
  for (const name of current.officialIdCandidates.filter((item) => !previous?.officialIdCandidates.includes(item))) {
    signals.push({ kind: "PIF_OFFICIAL_ID_CANDIDATE", candidate: null, details: { name } });
  }
  if (previous && JSON.stringify(previous.schema) !== JSON.stringify(current.schema)) {
    signals.push({ kind: "PIF_SCHEMA_CHANGED", candidate: null,
      details: { before: previous.schema, after: current.schema } });
  }
  if (!previous || previous.emptyUnverified || current.emptyUnverified ||
    previous.paginationClue || current.paginationClue) return signals;
  const before = uniqueRows(previous.rows, 4);
  const after = uniqueRows(current.rows, 4);
  for (const [key, { row, index }] of after) {
    const prior = before.get(key);
    if (!prior) {
      signals.push({ kind: absent.has(key) ? "DIAG_REAPPEARED_CANDIDATE" : "DIAG_APPEARED",
        candidate: key, details: absent.has(key) ? { last_absent_at: absent.get(key) } : {} });
      continue;
    }
    if (prior.row.status !== row.status) signals.push({ kind: "DIAG_STATUS_CHANGED", candidate: key,
      details: { before: prior.row.status, after: row.status } });
    if (prior.row.dispatchUnits !== row.dispatchUnits) signals.push({ kind: "DIAG_DISPATCH_CHANGED",
      candidate: key, details: { before: prior.row.dispatchUnits, after: row.dispatchUnits } });
    if (prior.index !== index) signals.push({ kind: "DIAG_ROW_REORDERED", candidate: key,
      details: { before: prior.index, after: index } });
  }
  for (const key of before.keys()) if (!after.has(key)) {
    signals.push({ kind: "DIAG_DISAPPEARED", candidate: key, details: {} });
  }
  // C3 is only minute + class here: the official table has no case-type field.
  const beforeC3 = uniqueRows(previous.rows, 3);
  const afterC3 = uniqueRows(current.rows, 3);
  for (const [key, { row }] of afterC3) {
    const prior = beforeC3.get(key);
    if (prior && prior.row.location !== row.location) {
      signals.push({ kind: "LOCATION_MUTATION_CANDIDATE", candidate: key,
        details: { before: prior.row.location, after: row.location } });
    }
  }
  return signals;
}
