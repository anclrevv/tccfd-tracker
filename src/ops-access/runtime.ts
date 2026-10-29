/**
 * Feature-gated Cloudflare Access boundary for future operations routes.
 *
 * This module is intentionally not imported by the main Worker yet. Callers
 * must opt in explicitly and supply the real Access issuer and audience. A
 * missing or disabled configuration is a closed 404, and an invalid token
 * never reaches the operations handler.
 */
import {
  AccessJwtVerificationError,
  createCloudflareAccessJwtVerifierFromIssuer,
  type CloudflareAccessClaims,
  type CloudflareAccessVerifierOptions,
} from "./jwt";

export type OperationsAccessVerifier = (token: string) => Promise<CloudflareAccessClaims>;

export interface OperationsAccessHandlerContext {
  request: Request;
  claims: CloudflareAccessClaims;
}

export interface OperationsAccessConfig extends Omit<CloudflareAccessVerifierOptions, "issuer" | "audience"> {
  enabled?: boolean;
  issuer?: string;
  audience?: string | readonly string[];
  verifier?: OperationsAccessVerifier;
}

export interface OperationsApiOptions extends OperationsAccessConfig {
  handler: (context: OperationsAccessHandlerContext) => Response | Promise<Response>;
  methods?: readonly string[];
}

export interface OperationsHeartbeatResult {
  healthy: boolean;
  stale?: boolean;
  detail?: string;
}

export interface OperationsHeartbeatOptions extends OperationsAccessConfig {
  probe?: (context: OperationsAccessHandlerContext) => OperationsHeartbeatResult | Promise<OperationsHeartbeatResult>;
}

function json(data: Record<string, unknown>, status: number, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...headers },
  });
}

function closedResponse(): Response {
  return json({ error: "not_found" }, 404);
}

function unauthorizedResponse(): Response {
  return json({ error: "unauthorized" }, 401, { "www-authenticate": "Bearer" });
}

function forbiddenResponse(): Response {
  return json({ error: "forbidden" }, 403);
}

function serverErrorResponse(): Response {
  return json({ error: "operations_unavailable" }, 503);
}

function configured(options: OperationsAccessConfig): boolean {
  return options.enabled === true
    && (typeof options.verifier === "function"
      || (typeof options.issuer === "string" && options.issuer.length > 0
        && (typeof options.audience === "string" ? options.audience.length > 0 : Array.isArray(options.audience) && options.audience.length > 0)));
}

function verifierFor(options: OperationsAccessConfig): OperationsAccessVerifier | null {
  if (typeof options.verifier === "function") return options.verifier;
  if (!options.issuer || !options.audience) return null;
  const verifierOptions: CloudflareAccessVerifierOptions = {
    issuer: options.issuer,
    audience: options.audience,
  };
  if (options.jwksUrl !== undefined) verifierOptions.jwksUrl = options.jwksUrl;
  if (options.fetchImpl !== undefined) verifierOptions.fetchImpl = options.fetchImpl;
  if (options.now !== undefined) verifierOptions.now = options.now;
  if (options.ttlSeconds !== undefined) verifierOptions.ttlSeconds = options.ttlSeconds;
  if (options.timeoutMs !== undefined) verifierOptions.timeoutMs = options.timeoutMs;
  if (options.maxResponseBytes !== undefined) verifierOptions.maxResponseBytes = options.maxResponseBytes;
  if (options.crypto !== undefined) verifierOptions.crypto = options.crypto;
  if (options.clockSkewSeconds !== undefined) verifierOptions.clockSkewSeconds = options.clockSkewSeconds;
  return createCloudflareAccessJwtVerifierFromIssuer(verifierOptions);
}

/** Authenticate a request using only the signed Access assertion header. */
export async function authenticateOperationsRequest(
  request: Request,
  verifier: OperationsAccessVerifier,
): Promise<{ claims: CloudflareAccessClaims } | { response: Response }> {
  const token = request.headers.get("cf-access-jwt-assertion");
  if (!token) return { response: unauthorizedResponse() };
  try {
    return { claims: await verifier(token) };
  } catch (error) {
    if (error instanceof AccessJwtVerificationError) return { response: forbiddenResponse() };
    return { response: serverErrorResponse() };
  }
}

/** Create a protected, read-only operations API handler. */
export function createProtectedOperationsApi(options: OperationsApiOptions): (request: Request) => Promise<Response> {
  if (!options || typeof options.handler !== "function") throw new TypeError("operations handler is required");
  const allowedMethods = new Set((options.methods ?? ["GET"]).map((method) => method.toUpperCase()));
  let verifier: OperationsAccessVerifier | null = null;
  if (configured(options)) {
    try {
      verifier = verifierFor(options);
    } catch {
      // Invalid issuer/JWKS configuration is a closed route, not a startup crash.
      verifier = null;
    }
  }
  return async (request: Request): Promise<Response> => {
    if (!configured(options) || !verifier) return closedResponse();
    if (!allowedMethods.has(request.method.toUpperCase())) {
      return json({ error: "method_not_allowed" }, 405, { allow: [...allowedMethods].join(", ") });
    }
    const auth = await authenticateOperationsRequest(request, verifier);
    if ("response" in auth) return auth.response;
    try {
      const response = await options.handler({ request, claims: auth.claims });
      const headers = new Headers(response.headers);
      headers.set("cache-control", "no-store");
      return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
    } catch {
      return serverErrorResponse();
    }
  };
}

/** Create a protected read-only heartbeat endpoint for the Pi watchdog. */
export function createProtectedOperationsHeartbeat(options: OperationsHeartbeatOptions = {}): (request: Request) => Promise<Response> {
  const probe = options.probe;
  return createProtectedOperationsApi({
    ...options,
    handler: async (context) => {
      if (!probe) return json({ healthy: false, stale: true, detail: "heartbeat_not_configured" }, 503);
      const result = await probe(context);
      if (!result || typeof result.healthy !== "boolean") return json({ healthy: false, stale: true, detail: "heartbeat_invalid" }, 503);
      return json({ healthy: result.healthy, stale: result.stale === true, ...(result.detail ? { detail: result.detail } : {}) }, result.healthy ? 200 : 503);
    },
  });
}

export const createOperationsApi = createProtectedOperationsApi;
export const createOperationsHeartbeatHandler = createProtectedOperationsHeartbeat;
