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
