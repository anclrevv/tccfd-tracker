export const COLLECTOR_OBSERVATION_PATH = "/internal/collector/v1/observations";
export const COLLECTOR_STATUS_PATH = "/internal/collector/v1/status";
/**
 * Isolated map-resource transport.  This deliberately does not share the
 * incident collector endpoint or its source allowlist: accepted payloads can
 * only update a short-lived NWT map snapshot and never reach reconciliation.
 */
export const NWT_RESOURCE_INGEST_PATH = "/internal/resources/v1/new-taipei";
export const NWT_RESOURCE_PROTOCOL_VERSION = 1;
export const MAX_NWT_RESOURCE_REQUEST_BYTES = 600_000;
export const NWT_RESOURCE_NONCE_RETENTION_MS = 10 * 60_000;
export const COLLECTOR_PROTOCOL_VERSION = 1;
export const MAX_COLLECTOR_REQUEST_BYTES = 1_200_000;
export const MAX_COLLECTOR_BODY_BYTES = 1_048_576;
export const COLLECTOR_CLOCK_SKEW_MS = 5 * 60_000;
export const COLLECTOR_NONCE_RETENTION_MS = 10 * 60_000;

export interface CollectorObservation {
  protocol_version: 1;
  collector_id: string;
  source_id: string;
  fetched_at: string;
  http_status: number;
  content_type: string;
  body_encoding: "utf-8";
  body: string;
  body_sha256: string;
  final_url: string;
  fetch_duration_ms: number;
}

export interface CollectorStatus {
  protocol_version: 1;
  collector_id: string;
  source_id: string;
  kind: "FETCH_FAILURE" | "HEARTBEAT";
  observed_at: string;
  error_kind?: string;
}

export function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export function hexToBytes(hex: string): Uint8Array | null {
  if (!/^(?:[0-9a-f]{2})+$/iu.test(hex)) return null;
  return Uint8Array.from(hex.match(/../gu)!, (pair) => Number.parseInt(pair, 16));
}

export async function sha256Hex(bytes: Uint8Array): Promise<string> {
  return bytesToHex(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)));
}

export function canonicalSignature(method: string, path: string, timestamp: string, nonce: string, bodyHash: string): string {
  return [method, path, timestamp, nonce, bodyHash].join("\n");
}

export async function signCollectorRequest(secretHex: string, canonical: string): Promise<string> {
  const secret = hexToBytes(secretHex);
  if (!secret || secret.byteLength < 32) throw new Error("Collector secret must be at least 256 bits of hex");
  const key = await crypto.subtle.importKey("raw", secret, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return bytesToHex(new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(canonical))));
}

export async function verifyCollectorSignature(secretHex: string, canonical: string, signatureHex: string): Promise<boolean> {
  const secret = hexToBytes(secretHex);
  const signature = hexToBytes(signatureHex);
  if (!secret || secret.byteLength < 32 || !signature || signature.byteLength !== 32) return false;
  const key = await crypto.subtle.importKey("raw", secret, { name: "HMAC", hash: "SHA-256" }, false, ["verify"]);
  return crypto.subtle.verify("HMAC", key, signature, new TextEncoder().encode(canonical));
}
