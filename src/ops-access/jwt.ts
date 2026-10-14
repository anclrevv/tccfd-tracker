/**
 * Pure Cloudflare Access JWT verification.
 *
 * The caller supplies the JWKS (or a refresh function) and Web Crypto
 * implementation. This module never fetches keys, reads environment
 * variables, or accepts a token from anywhere other than its argument.
 */

export interface AccessJsonWebKey {
  kty: "RSA";
  n: string;
  e: string;
  kid?: string;
  alg?: string;
  use?: string;
  [key: string]: unknown;
}

export interface AccessJsonWebKeySet {
  keys: readonly AccessJsonWebKey[];
}

export interface CloudflareAccessClaims {
  iss: string;
  aud: string | readonly string[];
  exp: number;
  iat?: number;
  sub?: string;
  email?: string;
  [key: string]: unknown;
}

export interface VerifyAccessJwtOptions {
  issuer: string;
  audience: string | readonly string[];
  jwks: AccessJsonWebKeySet | readonly AccessJsonWebKey[] | (() => AccessJsonWebKeySet | readonly AccessJsonWebKey[] | Promise<AccessJsonWebKeySet | readonly AccessJsonWebKey[]>);
  now?: number | (() => number);
  clockSkewSeconds?: number;
  crypto?: Crypto;
}

export interface AccessJwksCacheOptions {
  /** Cloudflare Access team issuer, for example https://team.cloudflareaccess.com. */
  issuer: string;
  /** Override the standard Access certificate URL only for a reviewed test/proxy. */
  jwksUrl?: string;
  fetchImpl?: typeof fetch;
  now?: () => number;
  ttlSeconds?: number;
  timeoutMs?: number;
  maxResponseBytes?: number;
}

export interface AccessJwksCache {
  get(): Promise<AccessJsonWebKeySet>;
  refresh(): Promise<AccessJsonWebKeySet>;
  clear(): void;
  readonly url: string;
}

export class AccessJwtVerificationError extends Error {
  readonly code: "MALFORMED" | "UNSUPPORTED_ALGORITHM" | "KEY_NOT_FOUND" | "INVALID_SIGNATURE" | "INVALID_CLAIMS";

  constructor(code: AccessJwtVerificationError["code"], message = "Access token verification failed") {
    super(message);
    this.name = "AccessJwtVerificationError";
    this.code = code;
  }
}

function fail(code: AccessJwtVerificationError["code"]): never {
  throw new AccessJwtVerificationError(code);
}

function decodeBase64Url(value: string): Uint8Array {
  if (!/^[A-Za-z0-9_-]*$/u.test(value)) fail("MALFORMED");
  const normalized = value.replace(/-/gu, "+").replace(/_/gu, "/").padEnd(Math.ceil(value.length / 4) * 4, "=");
  try {
    const binary = typeof atob === "function" ? atob(normalized) : Buffer.from(normalized, "base64").toString("binary");
    return Uint8Array.from(binary, (character) => character.charCodeAt(0));
  } catch {
    fail("MALFORMED");
  }
}

function decodeJson<T>(value: string): T {
  try {
    return JSON.parse(new TextDecoder().decode(decodeBase64Url(value))) as T;
  } catch {
    fail("MALFORMED");
  }
}

function normalizedHttpsUrl(value: string, label: string): string {
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw new TypeError(`${label} must be an absolute HTTPS URL`);
  }
  if (parsed.protocol !== "https:" || parsed.username || parsed.password || parsed.search || parsed.hash) {
    throw new TypeError(`${label} must be an absolute HTTPS URL without credentials or query parameters`);
  }
  return parsed.toString().replace(/\/$/u, "");
}

function accessJwksUrl(issuer: string): string {
  return `${normalizedHttpsUrl(issuer, "issuer")}/cdn-cgi/access/certs`;
}

async function responseBodyLimit(response: Response, maxBytes: number): Promise<string> {
  const contentLength = Number(response.headers.get("content-length"));
  if (Number.isFinite(contentLength) && contentLength > maxBytes) {
    throw new AccessJwtVerificationError("MALFORMED", "JWKS response is too large");
  }
  if (!response.body) throw new AccessJwtVerificationError("MALFORMED", "JWKS response has no body");
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const next = await reader.read();
      if (next.done) break;
      total += next.value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        throw new AccessJwtVerificationError("MALFORMED", "JWKS response is too large");
      }
      chunks.push(next.value);
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(bytes);
}

function parseJwksPayload(value: unknown): AccessJsonWebKeySet {
  if (!value || typeof value !== "object" || Array.isArray(value) || !Array.isArray((value as { keys?: unknown }).keys)) {
    throw new AccessJwtVerificationError("MALFORMED", "JWKS response is invalid");
  }
  const keys = (value as { keys: unknown[] }).keys.filter((key): key is AccessJsonWebKey => {
    if (!key || typeof key !== "object" || Array.isArray(key)) return false;
    const candidate = key as Partial<AccessJsonWebKey>;
    return candidate.kty === "RSA" && typeof candidate.n === "string" && typeof candidate.e === "string";
  });
  if (!keys.length) throw new AccessJwtVerificationError("KEY_NOT_FOUND", "JWKS contains no RSA keys");
  return { keys };
}

/** Fetch and cache Cloudflare Access RSA public keys with bounded response size. */
export function createCloudflareAccessJwksCache(options: AccessJwksCacheOptions): AccessJwksCache {
  if (!options || typeof options.issuer !== "string" || !options.issuer) throw new TypeError("issuer is required");
  const url = options.jwksUrl ? normalizedHttpsUrl(options.jwksUrl, "jwksUrl") : accessJwksUrl(options.issuer);
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  if (typeof fetchImpl !== "function") throw new TypeError("fetch implementation is required");
  const ttlSeconds = options.ttlSeconds ?? 300;
  const timeoutMs = options.timeoutMs ?? 5000;
  const maxResponseBytes = options.maxResponseBytes ?? 128 * 1024;
  if (!Number.isFinite(ttlSeconds) || ttlSeconds <= 0) throw new RangeError("ttlSeconds must be positive");
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) throw new RangeError("timeoutMs must be positive");
  if (!Number.isInteger(maxResponseBytes) || maxResponseBytes < 1024) throw new RangeError("maxResponseBytes is too small");
  const now = options.now ?? (() => Date.now());
  let cached: { expiresAt: number; value: AccessJsonWebKeySet } | null = null;
  let inflight: Promise<AccessJsonWebKeySet> | null = null;

  const load = async (): Promise<AccessJsonWebKeySet> => {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetchImpl(url, {
        method: "GET",
        headers: { Accept: "application/json" },
        signal: controller.signal,
      });
      if (!response.ok) throw new AccessJwtVerificationError("KEY_NOT_FOUND", "JWKS request failed");
      let payload: unknown;
      try {
        payload = JSON.parse(await responseBodyLimit(response, maxResponseBytes)) as unknown;
      } catch (error) {
        if (error instanceof AccessJwtVerificationError) throw error;
        throw new AccessJwtVerificationError("MALFORMED", "JWKS response is invalid");
      }
      const value = parseJwksPayload(payload);
      cached = { expiresAt: now() + ttlSeconds * 1000, value };
      return value;
    } catch (error) {
      if (error instanceof AccessJwtVerificationError) throw error;
      throw new AccessJwtVerificationError("KEY_NOT_FOUND", "JWKS request failed");
    } finally {
      clearTimeout(timeout);
    }
  };

  const fetchFresh = (): Promise<AccessJsonWebKeySet> => {
    if (!inflight) {
      inflight = load().finally(() => { inflight = null; });
    }
    return inflight;
  };
  return {
    url,
    get: async () => {
      if (cached && cached.expiresAt > now()) return cached.value;
      return fetchFresh();
    },
    refresh: fetchFresh,
    clear: () => { cached = null; },
  };
}

function splitToken(token: string): { encodedHeader: string; encodedPayload: string; encodedSignature: string; signingInput: Uint8Array; header: { alg?: string; kid?: string; typ?: string }; claims: CloudflareAccessClaims } {
  if (typeof token !== "string") fail("MALFORMED");
  const parts = token.split(".");
  if (parts.length !== 3 || parts.some((part) => !part)) fail("MALFORMED");
  const [encodedHeader, encodedPayload, encodedSignature] = parts as [string, string, string];
  const header = decodeJson<{ alg?: string; kid?: string; typ?: string }>(encodedHeader);
  const claims = decodeJson<CloudflareAccessClaims>(encodedPayload);
  return { encodedHeader, encodedPayload, encodedSignature, signingInput: new TextEncoder().encode(`${encodedHeader}.${encodedPayload}`), header, claims };
}

function keyList(value: AccessJsonWebKeySet | readonly AccessJsonWebKey[]): readonly AccessJsonWebKey[] {
  if (Array.isArray(value)) return value as readonly AccessJsonWebKey[];
  return (value as AccessJsonWebKeySet).keys;
}

function audienceMatches(actual: CloudflareAccessClaims["aud"], expected: VerifyAccessJwtOptions["audience"]): boolean {
  const actualValues = Array.isArray(actual) ? actual : [actual];
  const expectedValues = Array.isArray(expected) ? expected : [expected];
  return expectedValues.every((value) => actualValues.includes(value));
}

function numberClaim(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

async function resolveKeys(source: VerifyAccessJwtOptions["jwks"]): Promise<readonly AccessJsonWebKey[]> {
  const value = typeof source === "function" ? await source() : source;
  const keys = keyList(value);
  if (!Array.isArray(keys)) fail("KEY_NOT_FOUND");
  return keys;
}

/** Verify a Cloudflare Access RS256 JWT against caller-supplied keys. */
export async function verifyCloudflareAccessJwt(token: string, options: VerifyAccessJwtOptions): Promise<CloudflareAccessClaims> {
  if (!options || typeof options.issuer !== "string" || !options.issuer || !options.audience) fail("INVALID_CLAIMS");
  const parsed = splitToken(token);
  if (parsed.header.alg !== "RS256") fail("UNSUPPORTED_ALGORITHM");
  const key = (await resolveKeys(options.jwks)).find((candidate) => parsed.header.kid ? candidate.kid === parsed.header.kid : !candidate.kid);
  if (!key || key.kty !== "RSA" || key.alg && key.alg !== "RS256") fail("KEY_NOT_FOUND");
  const cryptoApi = options.crypto ?? (globalThis as { crypto?: Crypto }).crypto;
  if (!cryptoApi?.subtle) fail("KEY_NOT_FOUND");
  let imported: CryptoKey;
  try {
    imported = await cryptoApi.subtle.importKey("jwk", key as JsonWebKey, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]);
  } catch {
    fail("KEY_NOT_FOUND");
  }
  let valid = false;
  try {
    valid = await cryptoApi.subtle.verify("RSASSA-PKCS1-v1_5", imported, decodeBase64Url(parsed.encodedSignature), parsed.signingInput);
  } catch {
    fail("INVALID_SIGNATURE");
  }
  if (!valid) fail("INVALID_SIGNATURE");

  const skew = options.clockSkewSeconds ?? 0;
  if (!Number.isFinite(skew) || skew < 0) fail("INVALID_CLAIMS");
  const now = typeof options.now === "function" ? options.now() : options.now ?? Math.floor(Date.now() / 1000);
  const claims = parsed.claims;
  if (claims.iss !== options.issuer || !audienceMatches(claims.aud, options.audience) || !numberClaim(claims.exp) || claims.exp <= now - skew) fail("INVALID_CLAIMS");
  if (claims.iat !== undefined && !numberClaim(claims.iat)) fail("INVALID_CLAIMS");
  return claims;
}

export const verifyAccessJwt = verifyCloudflareAccessJwt;

export function createCloudflareAccessJwtVerifier(options: VerifyAccessJwtOptions): (token: string) => Promise<CloudflareAccessClaims> {
  return (token) => verifyCloudflareAccessJwt(token, options);
}

export interface CloudflareAccessVerifierOptions extends Omit<AccessJwksCacheOptions, "issuer" | "now"> {
  issuer: string;
  audience: string | readonly string[];
  crypto?: Crypto;
  clockSkewSeconds?: number;
  now?: number | (() => number);
}

/**
 * Build a verifier that refreshes once when a key rotates. It never serves a
 * stale key after a failed signature and fails closed when Access is absent.
 */
export function createCloudflareAccessJwtVerifierFromIssuer(
  options: CloudflareAccessVerifierOptions,
): (token: string) => Promise<CloudflareAccessClaims> {
  const cacheOptions: AccessJwksCacheOptions = { issuer: options.issuer };
  if (options.jwksUrl !== undefined) cacheOptions.jwksUrl = options.jwksUrl;
  if (options.fetchImpl !== undefined) cacheOptions.fetchImpl = options.fetchImpl;
  if (typeof options.now === "function") cacheOptions.now = options.now;
  if (options.ttlSeconds !== undefined) cacheOptions.ttlSeconds = options.ttlSeconds;
  if (options.timeoutMs !== undefined) cacheOptions.timeoutMs = options.timeoutMs;
  if (options.maxResponseBytes !== undefined) cacheOptions.maxResponseBytes = options.maxResponseBytes;
  const cache = createCloudflareAccessJwksCache(cacheOptions);
  const base: VerifyAccessJwtOptions = {
    issuer: options.issuer,
    audience: options.audience,
    jwks: () => cache.get(),
  };
  if (options.crypto !== undefined) base.crypto = options.crypto;
  if (options.clockSkewSeconds !== undefined) base.clockSkewSeconds = options.clockSkewSeconds;
  if (options.now !== undefined) base.now = options.now;
  return async (token: string) => {
    try {
      return await verifyCloudflareAccessJwt(token, base);
    } catch (error) {
      if (!(error instanceof AccessJwtVerificationError)
        || (error.code !== "KEY_NOT_FOUND" && error.code !== "INVALID_SIGNATURE")) throw error;
      await cache.refresh();
      return verifyCloudflareAccessJwt(token, { ...base, jwks: () => cache.get() });
    }
  };
}

export const createAccessJwksCache = createCloudflareAccessJwksCache;
export const createAccessJwtVerifierFromIssuer = createCloudflareAccessJwtVerifierFromIssuer;
