import { describe, expect, it } from "vitest";
import {
  AccessJwtVerificationError,
  createCloudflareAccessJwksCache,
  createCloudflareAccessJwtVerifierFromIssuer,
} from "../src/ops-access/jwt";
import {
  createProtectedOperationsApi,
  createProtectedOperationsHeartbeat,
} from "../src/ops-access/runtime";

const issuer = "https://example.cloudflareaccess.com";

async function signedToken(): Promise<{ token: string; jwk: JsonWebKey }> {
  const pair = await crypto.subtle.generateKey(
    { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
    true,
    ["sign", "verify"],
  ) as CryptoKeyPair;
  const exported = await crypto.subtle.exportKey("jwk", pair.publicKey);
  if (exported instanceof ArrayBuffer) throw new Error("expected a JWK");
  const jwk = exported;
  const encode = (value: unknown) => btoa(JSON.stringify(value)).replace(/=/gu, "").replace(/\+/gu, "-").replace(/\//gu, "_");
  const header = encode({ alg: "RS256", kid: "test-key", typ: "JWT" });
  const payload = encode({ iss: issuer, aud: "policy-audience", exp: Math.floor(Date.now() / 1000) + 300, sub: "operator" });
  const input = `${header}.${payload}`;
  const signature = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", pair.privateKey, new TextEncoder().encode(input));
  const encodedSignature = btoa(String.fromCharCode(...new Uint8Array(signature))).replace(/=/gu, "").replace(/\+/gu, "-").replace(/\//gu, "_");
  return { token: `${input}.${encodedSignature}`, jwk };
}

describe("Cloudflare Access JWKS cache and protected runtime", () => {
  it("fetches bounded JWKS once until TTL expiry", async () => {
    let calls = 0;
    let now = 0;
    const cache = createCloudflareAccessJwksCache({
      issuer,
      ttlSeconds: 10,
      now: () => now,
      fetchImpl: async () => {
        calls += 1;
        return new Response(JSON.stringify({ keys: [{ kty: "RSA", n: "n", e: "AQAB", kid: "key" }] }), { status: 200 });
      },
    });
    await cache.get();
    await cache.get();
    expect(calls).toBe(1);
    now = 11_000;
    await cache.get();
    expect(calls).toBe(2);
    expect(cache.url).toBe(`${issuer}/cdn-cgi/access/certs`);
  });

  it("verifies an Access token and refreshes once for a rotated key", async () => {
    const { token, jwk } = await signedToken();
    let calls = 0;
    const verifier = createCloudflareAccessJwtVerifierFromIssuer({
      issuer,
      audience: "policy-audience",
      crypto,
      fetchImpl: async () => {
        calls += 1;
        return new Response(JSON.stringify({ keys: [{ ...jwk, kid: "test-key" }] }), { status: 200 });
      },
    });
    await expect(verifier(token)).resolves.toMatchObject({ sub: "operator" });
    expect(calls).toBe(1);
  });

  it("fails closed on malformed JWKS", async () => {
    const cache = createCloudflareAccessJwksCache({
      issuer,
      fetchImpl: async () => new Response("not-json", { status: 200 }),
    });
    await expect(cache.get()).rejects.toMatchObject({ code: "MALFORMED" } satisfies Partial<AccessJwtVerificationError>);
  });

  it("keeps the API closed by default and protects the handler", async () => {
    let invoked = false;
    const api = createProtectedOperationsApi({
      handler: async () => { invoked = true; return new Response(JSON.stringify({ ok: true })); },
      verifier: async () => ({ iss: issuer, aud: "aud", exp: 2_000, sub: "operator" }),
    });
    expect((await api(new Request("https://example.test/ops"))).status).toBe(404);
    expect(invoked).toBe(false);

    const protectedApi = createProtectedOperationsApi({
      enabled: true,
      verifier: async (token) => {
        if (token !== "good") throw new AccessJwtVerificationError("INVALID_SIGNATURE");
        return { iss: issuer, aud: "aud", exp: 2_000, sub: "operator" };
      },
      handler: async ({ claims }) => new Response(JSON.stringify({ sub: claims.sub }), { headers: { "content-type": "application/custom+json" } }),
    });
    expect((await protectedApi(new Request("https://example.test/ops"))).status).toBe(401);
    expect((await protectedApi(new Request("https://example.test/ops", { headers: { "CF-Access-JWT-Assertion": "bad" } }))).status).toBe(403);
    const ok = await protectedApi(new Request("https://example.test/ops", { headers: { "CF-Access-JWT-Assertion": "good" } }));
    expect(ok.status).toBe(200);
    expect(ok.headers.get("cache-control")).toBe("no-store");
    expect(ok.headers.get("content-type")).toBe("application/custom+json");
    expect(await ok.json()).toEqual({ sub: "operator" });
  });

  it("returns a protected heartbeat payload only after authentication", async () => {
    const heartbeat = createProtectedOperationsHeartbeat({
      enabled: true,
      verifier: async () => ({ iss: issuer, aud: "aud", exp: 2_000 }),
      probe: async () => ({ healthy: true }),
    });
    expect((await heartbeat(new Request("https://example.test/ops/heartbeat"))).status).toBe(401);
    const response = await heartbeat(new Request("https://example.test/ops/heartbeat", { headers: { "CF-Access-JWT-Assertion": "good" } }));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ healthy: true, stale: false });
  });
});
