const PAGE_QUERY_KEYS = new Set(["page", "pageno", "pageindex"]);

export interface SafePaginationUrl {
  url: string;
  number: number;
}

export function parsePaginationCandidate(candidate: string, source: string): SafePaginationUrl | null {
  try {
    const url = new URL(candidate, source);
    const numbers: number[] = [];
    for (const [key, value] of url.searchParams) {
      if (PAGE_QUERY_KEYS.has(key.toLowerCase())) {
        const number = Number.parseInt(value, 10);
        if (Number.isInteger(number) && number >= 1) numbers.push(number);
      }
      if (key.toLowerCase() === "parser") {
        const match = /,{2,}([1-9]\d*)$/u.exec(value);
        if (match) numbers.push(Number(match[1]));
      }
    }
    if (numbers.length === 0) return null;
    url.hash = "";
    return { url: url.toString(), number: Math.max(...numbers) };
  } catch {
    return null;
  }
}

function sortedParams(params: URLSearchParams): string {
  const copy = new URLSearchParams(params);
  copy.sort();
  return copy.toString();
}

function queryPage(candidateUrl: URL, sourceUrl: URL): number | null {
  const candidateParams = new URLSearchParams(candidateUrl.search);
  const sourceParams = new URLSearchParams(sourceUrl.search);
  const numbers: number[] = [];

  for (const [key, value] of candidateUrl.searchParams) {
    if (!PAGE_QUERY_KEYS.has(key.toLowerCase())) continue;
    if (!/^[1-9]\d*$/u.test(value) || !Number.isSafeInteger(Number(value))) return null;
    numbers.push(Number(value));
    candidateParams.delete(key);
  }
  for (const key of sourceUrl.searchParams.keys()) {
    if (PAGE_QUERY_KEYS.has(key.toLowerCase())) sourceParams.delete(key);
  }

  if (numbers.length !== 1 || sortedParams(candidateParams) !== sortedParams(sourceParams)) return null;
  return numbers[0]!;
}

function parserTailPage(candidateUrl: URL, sourceUrl: URL): number | null {
  const sourceParser = [...sourceUrl.searchParams].filter(([key]) => key.toLowerCase() === "parser");
  const candidateParser = [...candidateUrl.searchParams].filter(([key]) => key.toLowerCase() === "parser");
  if (sourceParser.length !== 1 || candidateParser.length !== 1) return null;

  const [sourceKey, sourceValue] = sourceParser[0]!;
  const [candidateKey, candidateValue] = candidateParser[0]!;
  const suffix = candidateValue.slice(sourceValue.length);
  const match = /^(,{2,})([1-9]\d*)$/u.exec(suffix);
  if (
    candidateKey.toLowerCase() !== sourceKey.toLowerCase() ||
    !candidateValue.startsWith(sourceValue) ||
    !match
  ) return null;

  const number = Number(match[2]);
  if (!Number.isSafeInteger(number)) return null;

  const candidateParams = new URLSearchParams(candidateUrl.search);
  candidateParams.set(candidateKey, sourceValue);
  if (sortedParams(candidateParams) !== sortedParams(sourceUrl.searchParams)) return null;
  return number;
}

export function parseSafePaginationUrl(candidate: string, source: string): SafePaginationUrl | null {
  try {
    const candidateUrl = new URL(candidate, source);
    const sourceUrl = new URL(source);
    if (
      candidateUrl.protocol !== "https:" ||
      candidateUrl.origin !== sourceUrl.origin ||
      candidateUrl.pathname !== sourceUrl.pathname
    ) return null;

    const number = queryPage(candidateUrl, sourceUrl) ?? parserTailPage(candidateUrl, sourceUrl);
    if (number === null) return null;
    candidateUrl.hash = "";
    return { url: candidateUrl.toString(), number };
  } catch {
    return null;
  }
}
