import type { ParsedCaselistPage, RawCaseObservation } from "./types";
import { normalizeWhitespace } from "./normalize";
import { parsePaginationCandidate } from "./pagination";

interface TextNode {
  nodeName: "#text";
  value: string;
}

interface Element {
  nodeName: string;
  tagName: string;
  sourceTag: string;
  childNodes: Node[];
  cachedClassNames?: string[];
}

interface FragmentNode {
  nodeName: "#document-fragment";
  childNodes: Node[];
}

type Node = TextNode | Element | FragmentNode;

export const EXPECTED_HEADERS = ["受理時間", "案類", "案別", "發生地點", "派遣分隊", "執行狀況"] as const;
export const PARSER_VERSION = "1.3.0";
const OFFICIAL_ID_QUERY_KEYS = new Set(["caseid", "case_id", "caseno", "case_no"]);
const EMPTY_CLASSES = new Set<string>();
const EXCLUDED_FIELD_CLASSES = new Set(["map_icon", "modal", "sr-only"]);
function compileAttributePattern(name: string): RegExp {
  const escapedName = name.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
  return new RegExp(
    `\\b${escapedName}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`,
    "iu",
  );
}

// These attributes account for every hot-path lookup in the official listing.
// Compile them when the isolate starts instead of charging the first scheduled
// crawl for a burst of lazy RegExp construction under the Workers Free CPU cap.
const ATTRIBUTE_PATTERNS = new Map<string, RegExp>([
  "class", "data-case-id", "data-caseid", "data-case-no", "type", "name", "value", "href",
].map((name) => [name, compileAttributePattern(name)]));

export class ParserStructureError extends Error {
  override readonly name = "ParserStructureError";
}

function isElement(node: Node): node is Element {
  return "tagName" in node;
}

function childNodes(node: Node): Node[] {
  return "childNodes" in node ? node.childNodes : [];
}

function attribute(element: Element, name: string): string | null {
  return sourceAttribute(element.sourceTag, name);
}

function classNames(element: Element): string[] {
  element.cachedClassNames ??= (attribute(element, "class") ?? "").split(/\s+/u).filter(Boolean);
  return element.cachedClassNames;
}

function hasClass(element: Element, className: string): boolean {
  return classNames(element).includes(className);
}

function descendants(node: Node, predicate: (element: Element) => boolean): Element[] {
  const results: Element[] = [];
  const stack = [...childNodes(node)].reverse();
  while (stack.length > 0) {
    const current = stack.pop()!;
    if (!isElement(current)) continue;
    if (predicate(current)) results.push(current);
    const children = childNodes(current);
    for (let index = children.length - 1; index >= 0; index -= 1) stack.push(children[index]!);
  }
  return results;
}

function textContent(node: Node, excludedClasses: ReadonlySet<string> = EMPTY_CLASSES): string {
  const parts: string[] = [];
  const stack: Node[] = [node];
  while (stack.length > 0) {
    const current = stack.pop()!;
    if (isElement(current) && classNames(current).some((className) => excludedClasses.has(className))) continue;
    if ("value" in current) {
      parts.push(decodeHtmlEntities(current.value));
      continue;
    }
    const children = childNodes(current);
    for (let index = children.length - 1; index >= 0; index -= 1) stack.push(children[index]!);
  }
  return parts.join("");
}

function directElements(element: Element, tagName: string): Element[] {
  return childNodes(element).filter(
    (node): node is Element => isElement(node) && node.tagName === tagName,
  );
}

function extractSourceCaseId(row: Element): string | null {
  for (const key of ["data-case-id", "data-caseid", "data-case-no"] as const) {
    const value = attribute(row, key)?.trim();
    if (value) return value;
  }

  for (const element of descendants(row, () => true)) {
    if (element.tagName === "input" && attribute(element, "type")?.toLowerCase() === "hidden") {
      const name = (attribute(element, "name") ?? "").toLowerCase();
      const value = attribute(element, "value")?.trim();
      if (OFFICIAL_ID_QUERY_KEYS.has(name) && value) return value;
      continue;
    }
    if (element.tagName === "a") {
      const href = attribute(element, "href");
      if (!href || !/(?:case_?id|case_?no)=/iu.test(href)) continue;
      try {
        const url = new URL(href, "https://www.fire.taichung.gov.tw/");
        for (const [key, value] of url.searchParams) {
          if (OFFICIAL_ID_QUERY_KEYS.has(key.toLowerCase()) && value.trim()) return value.trim();
        }
      } catch {
        // Ignore malformed, untrusted source links.
      }
    }
  }
  return null;
}

function parseRows(container: Element): { observations: RawCaseObservation[]; headers: string[] } {
  const listItems = directElements(container, "li");
  const header = listItems.find((item) => hasClass(item, "list_head"));
  if (!header) throw new ParserStructureError("Missing caselist header row");

  const headers = directElements(header, "span").map((span) => normalizeWhitespace(textContent(span)));
  if (headers.length !== EXPECTED_HEADERS.length || headers.some((value, index) => value !== EXPECTED_HEADERS[index])) {
    throw new ParserStructureError(`Unexpected caselist headers: ${JSON.stringify(headers)}`);
  }

  const rows = listItems.filter((item) => item !== header);
  const observations = rows.map((row, rowIndex) => {
    const fields = directElements(row, "span").filter((span) => hasClass(span, "list_word"));
    if (fields.length !== EXPECTED_HEADERS.length) {
      throw new ParserStructureError(`Row ${rowIndex + 1} has ${fields.length} fields; expected 6`);
    }
    const values = fields.map((field) =>
      normalizeWhitespace(textContent(field, EXCLUDED_FIELD_CLASSES)),
    );
    const [acceptedAtRaw, caseClassRaw, caseTypeRaw, locationRaw, dispatchUnitsRaw, rawStatus] = values;
    if (
      acceptedAtRaw === undefined || caseClassRaw === undefined || caseTypeRaw === undefined ||
      locationRaw === undefined || dispatchUnitsRaw === undefined || rawStatus === undefined
    ) {
      throw new ParserStructureError(`Row ${rowIndex + 1} could not be decoded`);
    }
    if (!acceptedAtRaw || !caseClassRaw || !locationRaw) {
      throw new ParserStructureError(`Row ${rowIndex + 1} is missing an identity-critical field`);
    }
    return {
      acceptedAtRaw,
      caseClassRaw,
      caseTypeRaw,
      locationRaw,
      dispatchUnitsRaw,
      rawStatus,
      sourceCaseId: extractSourceCaseId(row),
    };
  });
  return { observations, headers };
}

function sourceAttribute(tag: string, name: string): string | null {
  let pattern = ATTRIBUTE_PATTERNS.get(name);
  if (!pattern) {
    pattern = compileAttributePattern(name);
    ATTRIBUTE_PATTERNS.set(name, pattern);
  }
  const match = pattern.exec(tag);
  return match?.[1] ?? match?.[2] ?? match?.[3] ?? null;
}

function sourceClasses(tag: string): string[] {
  return (sourceAttribute(tag, "class") ?? "").split(/\s+/u).filter(Boolean);
}

const VOID_ELEMENTS = new Set([
  "area", "base", "br", "col", "embed", "hr", "img", "input", "link",
  "meta", "param", "source", "track", "wbr",
]);

const NAMED_ENTITIES: Readonly<Record<string, string>> = {
  amp: "&",
  apos: "'",
  gt: ">",
  lt: "<",
  nbsp: "\u00a0",
  quot: "\"",
  ensp: "\u2002",
  emsp: "\u2003",
  thinsp: "\u2009",
  ndash: "–",
  mdash: "—",
};

function decodeHtmlEntities(value: string): string {
  if (!value.includes("&")) return value;
  return value.replace(/&(#(?:x[0-9a-f]+|\d+)|[a-z][a-z0-9]+);/giu, (entity, body: string) => {
    if (!body.startsWith("#")) return NAMED_ENTITIES[body.toLowerCase()] ?? entity;
    const hexadecimal = body[1]?.toLowerCase() === "x";
    const digits = body.slice(hexadecimal ? 2 : 1);
    const codePoint = Number.parseInt(digits, hexadecimal ? 16 : 10);
    if (!Number.isInteger(codePoint) || codePoint < 1 || codePoint > 0x10ffff ||
      (codePoint >= 0xd800 && codePoint <= 0xdfff)) return "\ufffd";
    return String.fromCodePoint(codePoint);
  });
}

function findTagEnd(html: string, start: number): number | null {
  let quote: "\"" | "'" | null = null;
  for (let index = start + 1; index < html.length; index += 1) {
    const character = html[index];
    if (quote) {
      if (character === quote) quote = null;
      continue;
    }
    if (character === "\"" || character === "'") quote = character;
    else if (character === ">") return index;
  }
  return null;
}

function appendText(parent: Element | FragmentNode, value: string): void {
  if (value) parent.childNodes.push({ nodeName: "#text", value });
}

function parseGuardedFragment(html: string): FragmentNode {
  const root: FragmentNode = { nodeName: "#document-fragment", childNodes: [] };
  const stack: Array<Element | FragmentNode> = [root];
  let cursor = 0;
  while (cursor < html.length) {
    const tagStart = html.indexOf("<", cursor);
    if (tagStart < 0) {
      appendText(stack.at(-1)!, html.slice(cursor));
      break;
    }
    appendText(stack.at(-1)!, html.slice(cursor, tagStart));
    if (html.startsWith("<!--", tagStart)) {
      const commentEnd = html.indexOf("-->", tagStart + 4);
      if (commentEnd < 0) throw new ParserStructureError("Caselist fragment contains an unclosed comment");
      cursor = commentEnd + 3;
      continue;
    }
    const tagEnd = findTagEnd(html, tagStart);
    if (tagEnd === null) throw new ParserStructureError("Caselist fragment contains an unclosed tag");
    const sourceTag = html.slice(tagStart, tagEnd + 1);
    if (/^<\s*[!?]/u.test(sourceTag)) {
      cursor = tagEnd + 1;
      continue;
    }
    const closing = /^<\s*\/\s*([a-z][a-z0-9:-]*)\s*>$/iu.exec(sourceTag);
    if (closing) {
      const tagName = closing[1]!.toLowerCase();
      const current = stack.at(-1);
      if (!current || !("tagName" in current) || current.tagName !== tagName) {
        throw new ParserStructureError(`Unexpected closing tag: ${tagName}`);
      }
      stack.pop();
      cursor = tagEnd + 1;
      continue;
    }
    const opening = /^<\s*([a-z][a-z0-9:-]*)\b/iu.exec(sourceTag);
    if (!opening) throw new ParserStructureError("Caselist fragment contains an invalid tag");
    const tagName = opening[1]!.toLowerCase();
    const element: Element = { nodeName: tagName, tagName, sourceTag, childNodes: [] };
    stack.at(-1)!.childNodes.push(element);
    if (!VOID_ELEMENTS.has(tagName) && !/\/\s*>$/u.test(sourceTag)) stack.push(element);
    cursor = tagEnd + 1;
  }
  if (stack.length !== 1) {
    const current = stack.at(-1);
    throw new ParserStructureError(`Caselist fragment has an unclosed ${current?.nodeName ?? "element"}`);
  }
  return root;
}

function matchingUlEnd(html: string, start: number): number | null {
  const ulTag = /<\/?ul\b[^>]*>/giu;
  ulTag.lastIndex = start;
  let depth = 0;
  for (let match = ulTag.exec(html); match; match = ulTag.exec(html)) {
    const tag = match[0];
    if (/^<\/ul\b/iu.test(tag)) {
      depth -= 1;
      if (depth === 0) return ulTag.lastIndex;
      if (depth < 0) return null;
    } else if (!/\/>\s*$/u.test(tag)) {
      depth += 1;
    }
  }
  return null;
}

function extractCaselistFragment(html: string): { html: string; end: number } {
  const candidates: Array<{ html: string; end: number }> = [];
  let markerAt = html.indexOf("rwd-table");
  while (markerAt >= 0) {
    const nextMarkerAt = html.indexOf("rwd-table", markerAt + "rwd-table".length);
    const start = html.lastIndexOf("<ul", markerAt);
    const tagEnd = start >= 0 ? findTagEnd(html, start) : null;
    const openingTag = start >= 0 && tagEnd !== null && markerAt < tagEnd
      ? html.slice(start, tagEnd + 1)
      : "";
    const classes = sourceClasses(openingTag);
    if (classes.includes("list") && classes.includes("rwd-table")) {
      const end = matchingUlEnd(html, start);
      if (end === null) throw new ParserStructureError("Caselist container is not closed");
      candidates.push({ html: html.slice(start, end), end });
    }
    markerAt = nextMarkerAt;
  }
  if (candidates.length !== 1) {
    throw new ParserStructureError(`Expected exactly one caselist container; found ${candidates.length}`);
  }
  return candidates[0]!;
}

function decodeHref(value: string): string {
  return value
    .replaceAll("&amp;", "&")
    .replaceAll("&#38;", "&")
    .replaceAll("&#x26;", "&");
}

function extractPagination(region: string, sourceUrl: string): { urls: string[]; pageCount: number } {
  const urls = new Set<string>();
  let pageCount = 1;

  const declaredPageCount = /共\s*([1-9]\d*)\s*頁/u.exec(region)?.[1];
  if (declaredPageCount) {
    const declared = Number(declaredPageCount);
    if (Number.isSafeInteger(declared)) pageCount = Math.max(pageCount, declared);
  }

  // Pagination immediately follows the guarded caselist. Scan only this
  // bounded tail instead of every anchor in the ~100 KB source document.
  const paginationTarget = /<(?:a|option)\b[^>]*>/giu;
  for (let match = paginationTarget.exec(region); match; match = paginationTarget.exec(region)) {
    const rawValue = sourceAttribute(match[0], "href") ?? sourceAttribute(match[0], "value");
    const href = rawValue ? decodeHref(rawValue) : null;
    if (!href) continue;
    const pagination = parsePaginationCandidate(href, sourceUrl);
    if (!pagination) continue;
    pageCount = Math.max(pageCount, pagination.number);
    urls.add(pagination.url);
  }
  return { urls: [...urls], pageCount };
}

export function parseCaselistPage(
  html: string,
  sourceUrl = "https://www.fire.taichung.gov.tw/caselist/index.asp?Parser=99,8,226",
): ParsedCaselistPage {
  // The official response is currently about 100 KB while the case list is a
  // small fraction of it. Parse only the guarded list fragment to stay within
  // the Workers Free CPU budget; pagination and update metadata are scanned
  // separately and still fail closed when the required list structure changes.
  const caselist = extractCaselistFragment(html);
  const document = parseGuardedFragment(caselist.html);
  const containers = childNodes(document).filter((node): node is Element =>
    isElement(node) && node.tagName === "ul" && hasClass(node, "list") && hasClass(node, "rwd-table"),
  );
  if (containers.length !== 1) {
    throw new ParserStructureError(`Expected exactly one caselist container; found ${containers.length}`);
  }

  const tailEnd = Math.min(html.length, caselist.end + 32_768);
  const postCaselistRegion = html.slice(caselist.end, tailEnd);
  const pagination = extractPagination(postCaselistRegion, sourceUrl);
  const lastModifiedLabelIndex = postCaselistRegion.indexOf("最後異動時間");
  const lastModifiedRegion = lastModifiedLabelIndex >= 0
    ? postCaselistRegion.slice(lastModifiedLabelIndex, lastModifiedLabelIndex + 192)
    : "";
  const sourceLastModifiedRaw = /(\d{4}[-/]\d{2}[-/]\d{2}\s+\d{2}:\d{2}:\d{2})/u
    .exec(lastModifiedRegion)?.[1] ?? null;

  const rows = parseRows(containers[0]!);
  return {
    observations: rows.observations,
    headers: rows.headers,
    paginationUrls: pagination.urls,
    pageCount: pagination.pageCount,
    sourceLastModifiedRaw,
  };
}
