import type { ParsedCaselistPage, RawCaseObservation } from "../../crawler/types.ts";
import type { SourceDefinition } from "../types.ts";

class ParserStructureError extends Error {
  override readonly name = "ParserStructureError";
}
class SourceFetchError extends Error {
  override readonly name = "SourceFetchError";
  readonly httpStatus: number | null;
  readonly kind: "NETWORK" | "HTTP" | "CONTENT_TYPE" | "SIZE" | "PAGINATION" | "REDIRECT";
  constructor(message: string, httpStatus: number | null = null,
    kind: "NETWORK" | "HTTP" | "CONTENT_TYPE" | "SIZE" | "PAGINATION" | "REDIRECT" = "NETWORK") {
    super(message);
    this.httpStatus = httpStatus;
    this.kind = kind;
  }
}

function normalizeWhitespace(value: string): string {
  return value.normalize("NFKC").replace(/[\s\u00a0\u3000]+/gu, " ").trim();
}

export const TAOYUAN_PARSER_VERSION = "taoyuan-table-multipage@0.2.0";
export const TAOYUAN_BUNDLE_MEDIA_TYPE = "application/vnd.tccfd.taoyuan-snapshot+json";
export const TAOYUAN_BUNDLE_FORMAT = "tccfd-taoyuan-multipage-v1";
export const TAOYUAN_HEADERS = ["發生時間", "案類", "案別", "發生地點", "派遣分隊", "案件狀態"] as const;
const TAOYUAN_HEADERS_WITH_UPDATE = [...TAOYUAN_HEADERS, "更新時間"] as const;
const EMPTY_MARKERS = ["目前無案件資料", "目前無資料", "查無資料"];
const MAX_REDIRECTS = 3;
const USER_AGENT = "TCFD-Collector/0.1 (public safety open data)";

type TaoyuanPage = {
  observations: RawCaseObservation[];
  headers: string[];
  validEmpty: boolean;
  pageNumber: number;
  nextUrl: string | null;
  paginationUrls: string[];
  sourceLastModifiedRaw: string | null;
};

type TaoyuanBundlePage = { page: number; url: string; html: string };
type TaoyuanBundle = {
  format: typeof TAOYUAN_BUNDLE_FORMAT;
  source_id: "taoyuan-fire";
  listing_complete: true;
  source_last_modified_raw: string | null;
  pages: TaoyuanBundlePage[];
};

function classList(openingTag: string): string[] {
  const raw = /\bclass\s*=\s*["']([^"']*)["']/iu.exec(openingTag)?.[1] ?? "";
  return raw.split(/\s+/u).filter(Boolean);
}

function balancedDiv(html: string, start: number): string {
  const tags = /<\/?div\b[^>]*>/giu;
  tags.lastIndex = start;
  let depth = 0;
  for (let match = tags.exec(html); match; match = tags.exec(html)) {
    if (match.index === start && match[0].startsWith("</")) throw new ParserStructureError("Expected an opening div");
    depth += match[0].startsWith("</") ? -1 : 1;
    if (depth === 0) return html.slice(start, tags.lastIndex);
  }
  throw new ParserStructureError("Unclosed Taoyuan div");
}

function divsWithClasses(html: string, required: readonly string[]): string[] {
  const result: string[] = [];
  const tags = /<div\b[^>]*>/giu;
  for (let match = tags.exec(html); match; match = tags.exec(html)) {
    const classes = classList(match[0]);
    if (!required.every((value) => classes.includes(value))) continue;
    result.push(balancedDiv(html, match.index));
  }
  return result;
}

function decodeEntities(value: string): string {
  return value.replace(/&(#(?:x[0-9a-f]+|\d+)|amp|lt|gt|quot|nbsp|apos);/giu, (entity, body: string) => {
    if (!body.startsWith("#")) return ({ amp: "&", lt: "<", gt: ">", quot: '"', nbsp: " ", apos: "'" } as Record<string, string>)[body.toLowerCase()] ?? entity;
    const hex = body[1]?.toLowerCase() === "x";
    const point = Number.parseInt(body.slice(hex ? 2 : 1), hex ? 16 : 10);
    return Number.isInteger(point) && point > 0 && point <= 0x10ffff ? String.fromCodePoint(point) : "�";
  });
}

function text(value: string): string {
  return normalizeWhitespace(decodeEntities(value.replace(/<[^>]*>/gu, " ")));
}

function cellValue(cell: string): string {
  return text(cell.replace(/<span\b[^>]*\bclass\s*=\s*["'][^"']*\btitle\b[^"']*["'][^>]*>[\s\S]*?<\/span>/giu, ""));
}

function firstDate(cell: string): string | null {
  const match = /<date\b[^>]*>([\s\S]*?)<\/date>/iu.exec(cell);
  return match?.[1] ? text(match[1]) : null;
}

/** The official zero-row DOM has not been observed on a valid declared page. */
export function isVerifiedTaoyuanEmpty(_html: string): boolean {
  return false;
}

function canonicalPageUrl(candidate: string, sourceUrl: string): { url: string; page: number } {
  const source = new URL(sourceUrl);
  const parsed = new URL(decodeEntities(candidate), source);
  if (!new Set(["http:", "https:"]).has(parsed.protocol) || parsed.host !== source.host || parsed.pathname !== source.pathname) {
    throw new ParserStructureError("Taoyuan pagination left the verified official endpoint");
  }
  const keys = [...parsed.searchParams.keys()].sort();
  if (keys.join(",") !== "act,page" || parsed.searchParams.get("act") !== "caselist") {
    throw new ParserStructureError("Taoyuan pagination contains unknown parameters");
  }
  const rawPage = parsed.searchParams.get("page") ?? "";
  if (!/^[1-9]\d*$/u.test(rawPage)) throw new ParserStructureError("Taoyuan pagination page is invalid");
  parsed.protocol = "https:";
  parsed.hash = "";
  parsed.search = `?act=caselist&page=${rawPage}`;
  return { url: parsed.href, page: Number.parseInt(rawPage, 10) };
}

function anchorAttributes(anchor: string): { title: string; href: string } {
  return {
    title: /\btitle\s*=\s*["']([^"']*)["']/iu.exec(anchor)?.[1]?.trim() ?? "",
    href: /\bhref\s*=\s*["']([^"']*)["']/iu.exec(anchor)?.[1]?.trim() ?? "",
  };
}

function parsePagination(document: string, expectedPage: number, sourceUrl: string): {
  pageNumber: number; nextUrl: string | null; paginationUrls: string[];
} {
  const containers = divsWithClasses(document, ["pagination-area"]);
  if (containers.length !== 1) {
    throw new ParserStructureError(`Taoyuan expected one pagination container; found ${containers.length}`);
  }
  const pagination = containers[0]!;
  const activeItems = [...pagination.matchAll(/<li\b[^>]*\bclass\s*=\s*["'][^"']*\bactive\b[^"']*["'][^>]*>([\s\S]*?)<\/li>/giu)];
  if (activeItems.length !== 1) throw new ParserStructureError("Taoyuan pagination must expose one active page");
  const activeTitle = /\btitle\s*=\s*["']第(\d+)頁["']/iu.exec(activeItems[0]![1] ?? "");
  const pageNumber = activeTitle ? Number.parseInt(activeTitle[1]!, 10) : 0;
  if (pageNumber !== expectedPage) {
    throw new ParserStructureError(`Taoyuan pagination expected active page ${expectedPage}; found ${pageNumber || "none"}`);
  }

  const anchors = [...pagination.matchAll(/<a\b[^>]*>[\s\S]*?<\/a>/giu)].map((match) => anchorAttributes(match[0]));
  if (!anchors.length || anchors.some((anchor) => !anchor.title || !anchor.href)) {
    throw new ParserStructureError("Taoyuan pagination contains an unlabelled link");
  }
  const paginationUrls: string[] = [];
  let nextUrl: string | null = null;
  for (const anchor of anchors) {
    const numberMatch = /^第(\d+)頁$/u.exec(anchor.title);
    const navigation = anchor.title === "上一頁" || anchor.title === "下一頁";
    if (!numberMatch && !navigation) throw new ParserStructureError(`Taoyuan pagination has unknown control: ${anchor.title}`);
    if (anchor.href === "#") {
      if (numberMatch && Number.parseInt(numberMatch[1]!, 10) !== expectedPage) {
        throw new ParserStructureError("Taoyuan non-current page uses an inert link");
      }
      continue;
    }
    const safe = canonicalPageUrl(anchor.href, sourceUrl);
    paginationUrls.push(safe.url);
    if (numberMatch && safe.page !== Number.parseInt(numberMatch[1]!, 10)) {
      throw new ParserStructureError("Taoyuan pagination label and URL disagree");
    }
    if (anchor.title === "上一頁" && safe.page !== expectedPage - 1) {
      throw new ParserStructureError("Taoyuan previous-page ordering changed");
    }
    if (anchor.title === "下一頁") {
      if (safe.page !== expectedPage + 1 || nextUrl) {
        throw new ParserStructureError("Taoyuan next-page ordering changed or loops");
      }
      nextUrl = safe.url;
    }
  }
  return { pageNumber, nextUrl, paginationUrls: [...new Set(paginationUrls)] };
}

export function parseTaoyuanPageHtml(html: string, expectedPage = 1,
  sourceUrl = "https://www.tyfd.gov.tw/cht/index.php?act=caselist"): TaoyuanPage {
  const document = html.replace(/<!--[\s\S]*?-->/gu, "");
  const pagination = parsePagination(document, expectedPage, sourceUrl);
  const tables = divsWithClasses(document, ["table-content", "table-classic", "has-state"]);
  if (tables.length !== 1) throw new ParserStructureError(`Taoyuan expected one live table container; found ${tables.length}`);
  const rows = divsWithClasses(tables[0]!, ["tr"]);
  if (rows.length < 1) throw new ParserStructureError("Taoyuan table has no header row");
  const headers = divsWithClasses(rows[0]!, ["th"]).map(text);
  const knownHeaderVariant = [TAOYUAN_HEADERS, TAOYUAN_HEADERS_WITH_UPDATE]
    .some((variant) => headers.length === variant.length && headers.every((header, index) => header === variant[index]));
  if (!knownHeaderVariant) throw new ParserStructureError(`Unexpected Taoyuan headers: ${JSON.stringify(headers)}`);
  const dataRows = rows.slice(1);
  const validEmpty = dataRows.length === 0 && EMPTY_MARKERS.some((marker) => text(tables[0]!).includes(marker));
  if (!dataRows.length && !validEmpty) throw new ParserStructureError("Taoyuan zero rows without a recognized empty marker");
  const observations = validEmpty ? [] : dataRows.map((row, index) => {
    const cells = divsWithClasses(row, ["td"]);
    if (cells.length !== headers.length) throw new ParserStructureError(`Taoyuan row ${index + 1} has ${cells.length} cells`);
    const acceptedAtMinute = firstDate(cells[0]!);
    const [, caseClassRaw, caseTypeRaw, locationRaw, dispatchUnitsRaw, rawStatus] = cells.map(cellValue);
    if (!acceptedAtMinute || !/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/u.test(acceptedAtMinute) || !caseClassRaw || !locationRaw) {
      throw new ParserStructureError(`Taoyuan row ${index + 1} lacks identity fields`);
    }
    return { acceptedAtRaw: `${acceptedAtMinute}:00`, caseClassRaw, caseTypeRaw: caseTypeRaw ?? "", locationRaw,
      dispatchUnitsRaw: dispatchUnitsRaw ?? "", rawStatus: rawStatus ?? "", sourceCaseId: null };
  });
  const update = /最後更新日期[：:]\s*(\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2})/u.exec(text(document))?.[1] ?? null;
  return { ...pagination, observations, headers, validEmpty, sourceLastModifiedRaw: update };
}

/** Backward-compatible single-page parser. Multi-page HTML must arrive as a validated bundle. */
export function parseTaoyuanHtml(html: string): { observations: RawCaseObservation[]; headers: string[]; validEmpty: boolean } {
  const page = parseTaoyuanPageHtml(html);
  if (page.nextUrl) throw new ParserStructureError("Taoyuan multi-page listing requires a complete validated snapshot bundle");
  return { observations: page.observations, headers: page.headers, validEmpty: page.validEmpty };
}

function observationKey(row: RawCaseObservation): string {
  return JSON.stringify([row.acceptedAtRaw, row.caseClassRaw, row.caseTypeRaw, row.locationRaw]);
}

function combinePages(pages: TaoyuanBundlePage[], source: SourceDefinition): ParsedCaselistPage & { validEmpty: boolean } {
  if (!pages.length || pages.length > source.crawl.maxPages) throw new ParserStructureError("Taoyuan snapshot page count is outside bounds");
  const parsed = pages.map((page, index) => {
    if (page.page !== index + 1 || typeof page.url !== "string" || typeof page.html !== "string") {
      throw new ParserStructureError("Taoyuan snapshot pages are missing or out of order");
    }
    if (index === 0) {
      const first = new URL(page.url);
      const sourceUrl = new URL(source.fetchUrl);
      if (first.protocol !== "https:" || first.origin !== sourceUrl.origin || first.pathname !== sourceUrl.pathname ||
          first.searchParams.get("act") !== "caselist" || [...first.searchParams.keys()].some((key) => !["act", "page"].includes(key)) ||
          (first.searchParams.has("page") && first.searchParams.get("page") !== "1")) {
        throw new ParserStructureError("Taoyuan first page URL is invalid");
      }
    } else if (page.url !== canonicalPageUrl(page.url, source.fetchUrl).url) {
      throw new ParserStructureError("Taoyuan page URL is not canonical");
    }
    return parseTaoyuanPageHtml(page.html, index + 1, source.fetchUrl);
  });
  for (let index = 0; index < parsed.length; index += 1) {
    const expectedNext = index + 1 < parsed.length ? canonicalPageUrl(pages[index + 1]!.url, source.fetchUrl).url : null;
    if (parsed[index]!.nextUrl !== expectedNext) throw new ParserStructureError("Taoyuan snapshot does not terminate at the declared last page");
  }
  const updates = new Set(parsed.map((page) => page.sourceLastModifiedRaw));
  if (pages.length > 1 && (updates.size !== 1 || updates.has(null))) {
    throw new ParserStructureError("Taoyuan pages were not captured from one official update");
  }
  const seen = new Map<string, number>();
  for (let pageIndex = 0; pageIndex < parsed.length; pageIndex += 1) {
    for (const row of parsed[pageIndex]!.observations) {
      const key = observationKey(row);
      const earlier = seen.get(key);
      if (earlier !== undefined && earlier !== pageIndex) throw new ParserStructureError("Taoyuan duplicate incident spans multiple pages");
      seen.set(key, pageIndex);
    }
  }
  const observations = parsed.flatMap((page) => page.observations);
  const validEmpty = parsed.length === 1 && parsed[0]!.validEmpty;
  if (!observations.length && !validEmpty) throw new ParserStructureError("Taoyuan snapshot has no verified rows");
  return { observations, headers: parsed[0]!.headers,
    paginationUrls: [...new Set(parsed.flatMap((page) => page.paginationUrls))],
    pageCount: parsed.length, sourceLastModifiedRaw: parsed[0]!.sourceLastModifiedRaw, validEmpty };
}

function isBundle(value: unknown): value is TaoyuanBundle {
  if (!value || typeof value !== "object") return false;
  const item = value as Record<string, unknown>;
  return item.format === TAOYUAN_BUNDLE_FORMAT && item.source_id === "taoyuan-fire" &&
    item.listing_complete === true && Array.isArray(item.pages);
}

export function parseTaoyuanSnapshotBody(body: string, source: SourceDefinition): ParsedCaselistPage & { validEmpty: boolean } {
  if (!body.trimStart().startsWith("{")) {
    const page = parseTaoyuanPageHtml(body, 1, source.fetchUrl);
    if (page.nextUrl) throw new ParserStructureError("Taoyuan multi-page listing requires a complete validated snapshot bundle");
    if (page.validEmpty && !isVerifiedTaoyuanEmpty(body)) throw new ParserStructureError("Taoyuan zero-row listing has no verified official empty contract");
    return { observations: page.observations, headers: page.headers, paginationUrls: page.paginationUrls,
      pageCount: 1, sourceLastModifiedRaw: page.sourceLastModifiedRaw, validEmpty: page.validEmpty };
  }
  let value: unknown;
  try { value = JSON.parse(body); } catch { throw new ParserStructureError("Invalid Taoyuan snapshot bundle JSON"); }
  if (!isBundle(value)) throw new ParserStructureError("Invalid Taoyuan snapshot bundle contract");
  const parsed = combinePages(value.pages, source);
  if (value.source_last_modified_raw !== parsed.sourceLastModifiedRaw) {
    throw new ParserStructureError("Taoyuan snapshot update metadata does not match its pages");
  }
  if (parsed.validEmpty && !isVerifiedTaoyuanEmpty(value.pages[0]!.html)) {
    throw new ParserStructureError("Taoyuan zero-row listing has no verified official empty contract");
  }
  return parsed;
}

async function readResponse(response: Response, remainingBytes: number): Promise<{ html: string; bytes: number }> {
  const declared = Number(response.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > remainingBytes) throw new SourceFetchError("Taoyuan snapshot exceeds size limit", response.status, "SIZE");
  if (!response.body) throw new SourceFetchError("Taoyuan response has no body", response.status);
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  for await (const chunk of response.body) {
    bytes += chunk.byteLength;
    if (bytes > remainingBytes) throw new SourceFetchError("Taoyuan snapshot exceeds size limit", response.status, "SIZE");
    chunks.push(chunk);
  }
  const data = new Uint8Array(bytes);
  let offset = 0;
  for (const chunk of chunks) { data.set(chunk, offset); offset += chunk.byteLength; }
  return { html: new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(data), bytes };
}

async function fetchOfficialPage(url: string, source: SourceDefinition, signal: AbortSignal,
  remainingBytes: number, fetcher: typeof fetch): Promise<{ html: string; bytes: number; response: Response; finalUrl: string }> {
  const approved = new URL(source.fetchUrl);
  let current = new URL(url);
  if (current.protocol !== "https:" || current.origin !== approved.origin) throw new SourceFetchError("Taoyuan page left approved origin", null, "REDIRECT");
  for (let redirects = 0; redirects <= MAX_REDIRECTS; redirects += 1) {
    const response = await fetcher(current, { method: "GET", redirect: "manual", signal,
      headers: { Accept: "text/html,application/xhtml+xml", "User-Agent": USER_AGENT } });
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
    return { ...(await readResponse(response, remainingBytes)), response, finalUrl: current.href };
  }
  throw new SourceFetchError("Taoyuan redirect limit", null, "REDIRECT");
}

function pageFingerprint(page: TaoyuanPage): string {
  return JSON.stringify({ observations: page.observations, nextUrl: page.nextUrl,
    sourceLastModifiedRaw: page.sourceLastModifiedRaw });
}

async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

export async function fetchTaoyuanSnapshot(source: SourceDefinition, fetcher: typeof fetch = fetch): Promise<{
  body: string; bodyBytes: number; bodySha256: string; fetchedAt: string; finalUrl: string;
  httpStatus: number; contentType: string; durationMs: number; parsed: ParsedCaselistPage & { validEmpty: boolean };
}> {
  const started = Date.now();
  const signal = AbortSignal.timeout(source.crawl.timeoutMs);
  const pages: TaoyuanBundlePage[] = [];
  let nextUrl: string | null = source.fetchUrl;
  let totalBytes = 0;
  let firstResponse: Response | null = null;
  const visited = new Set<string>();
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
    const before = parseTaoyuanPageHtml(pages[0]!.html, 1, source.fetchUrl);
    const after = parseTaoyuanPageHtml(check.html, 1, source.fetchUrl);
    if (pageFingerprint(before) !== pageFingerprint(after)) {
      throw new SourceFetchError("Taoyuan listing changed during pagination", firstResponse?.status ?? null, "PAGINATION");
    }
  }
  const preliminary = combinePages(pages, source);
  if (preliminary.validEmpty && !isVerifiedTaoyuanEmpty(pages[0]!.html)) {
    throw new ParserStructureError("Taoyuan zero-row listing has no verified official empty contract");
  }
  const bundle: TaoyuanBundle = { format: TAOYUAN_BUNDLE_FORMAT, source_id: "taoyuan-fire", listing_complete: true,
    source_last_modified_raw: preliminary.sourceLastModifiedRaw, pages };
  const body = JSON.stringify(bundle);
  const bodyBytes = new TextEncoder().encode(body).byteLength;
  if (bodyBytes > source.crawl.maxResponseBytes) throw new SourceFetchError("Taoyuan bundle exceeds size limit", firstResponse?.status ?? null, "SIZE");
  return { body, bodyBytes, bodySha256: await sha256Hex(body),
    fetchedAt: new Date().toISOString(), finalUrl: source.fetchUrl, httpStatus: firstResponse?.status ?? 0,
    contentType: TAOYUAN_BUNDLE_MEDIA_TYPE, durationMs: Date.now() - started, parsed: preliminary };
}
