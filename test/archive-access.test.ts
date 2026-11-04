import { describe, expect, it } from "vitest";
import { env } from "cloudflare:workers";
import worker from "../src/index";
import { reconcileCases } from "../src/cases/reconcile";
import { routeArchiveAccess, type ArchiveAccessEnv } from "../src/archive-access/router";
import { AccessJwtVerificationError } from "../src/ops-access/jwt";
import type { OperationsAccessVerifier } from "../src/ops-access/runtime";

const BASE = "https://tracker.example";
const secured = {
  ...env,
  ARCHIVE_ACCESS_ENABLED: "true",
  ARCHIVE_ACCESS_ISSUER: "https://example.cloudflareaccess.com",
  ARCHIVE_ACCESS_AUDIENCE: "archive-audience",
} as Env & ArchiveAccessEnv;

const verify: OperationsAccessVerifier = async (token) => {
  if (token !== "valid") throw new AccessJwtVerificationError("INVALID_SIGNATURE");
  return { iss: secured.ARCHIVE_ACCESS_ISSUER!, aud: secured.ARCHIVE_ACCESS_AUDIENCE!,
    exp: Math.floor(Date.now() / 1000) + 300, sub: "archive-reader" };
};

async function seedCase(): Promise<void> {
  await reconcileCases(env.DB, [{
    acceptedAt: "2026-09-16T07:05:45.000Z", caseClass: "緊急救護", caseType: "急病",
    district: "豐原區", locationRaw: "豐原區中正路123號", locationNormalized: "豐原區中正路123號",
    dispatchUnits: ["第一分隊"], rawStatus: "已出動", normalizedStatus: "DISPATCHED", sourceCaseId: null,
  }], "2026-09-16T07:06:00.000Z", { missingThreshold: 3, telegramEnabled: false });
}

function request(path: string, token?: string): Request {
  return new Request(BASE + path, token ? { headers: { "Cf-Access-Jwt-Assertion": token } } : undefined);
}

describe("archive Access boundary", () => {
  it("preserves the current public archive when the reviewed flag is off", async () => {
    await seedCase();
    const [page, listing, daily] = await Promise.all([
      worker.fetch(request("/history"), env),
      worker.fetch(request("/api/v1/archive/cases?date=2026-09-16&limit=1"), env),
      worker.fetch(request("/api/v1/archive/stats/daily?date=2026-09-16"), env),
    ]);
    expect(page.status).toBe(200);
    expect(listing.status).toBe(200);
    expect((await listing.json() as { data: unknown[] }).data).toHaveLength(1);
    expect(daily.status).toBe(200);
  });

  it("fails closed when enabled without the real issuer and audience", async () => {
    const incomplete = { ...env, ARCHIVE_ACCESS_ENABLED: "true" } as Env & ArchiveAccessEnv;
    for (const path of ["/history", "/analytics", "/api/v1/archive/cases?date=2026-09-16",
      "/api/v1/cases?date=2026-09-16", "/api/v1/stats/analytics?days=90"]) {
      const response = await worker.fetch(request(path), incomplete);
      expect(response.status).toBe(404);
      expect(response.headers.get("cache-control")).toBe("no-store");
    }
    expect((await worker.fetch(request("/api/v1/cases?listing_state=ACTIVE&limit=1"), incomplete)).status).toBe(200);
  });

  it("rejects unauthenticated archive reads before touching D1", async () => {
    const noQueryDb = new Proxy(env.DB, { get(target, name) {
      if (name === "prepare") throw new Error("archive queried D1 before authentication");
      return Reflect.get(target, name);
    } }) as D1Database;
    const response = await routeArchiveAccess(request("/api/v1/archive/cases?date=2026-09-16"),
      noQueryDb, secured, verify);
    expect(response?.status).toBe(401);
    expect(response?.headers.get("cache-control")).toBe("no-store");
    const bad = await routeArchiveAccess(request("/api/v1/archive/stats/analytics?days=90", "bad"),
      noQueryDb, secured, verify);
    expect(bad?.status).toBe(403);
  });

  it("serves signed archive pages and data with no shared cache", async () => {
    await seedCase();
    const page = await routeArchiveAccess(request("/history", "valid"), env.DB, secured, verify);
    expect(page?.status).toBe(200);
    expect(page?.headers.get("cache-control")).toBe("no-store");
    expect(page?.headers.get("content-security-policy")).toContain("script-src 'self'");

    const listing = await routeArchiveAccess(request("/api/v1/archive/cases?date=2026-09-16&limit=1", "valid"),
      env.DB, secured, verify);
    expect(listing?.status).toBe(200);
    expect(listing?.headers.get("cache-control")).toBe("no-store");
    expect((await listing!.json() as { data: unknown[] }).data).toHaveLength(1);

    const daily = await routeArchiveAccess(request("/api/v1/archive/stats/daily?date=2026-09-16", "valid"),
      env.DB, secured, verify);
    expect(daily?.status).toBe(200);
    expect(daily?.headers.get("cache-control")).toBe("no-store");
  });

  it("moves legacy archive queries away from the public API while keeping live cases public", async () => {
    const oldListing = await worker.fetch(request("/api/v1/cases?date=2026-09-16&limit=1"), secured);
    expect(oldListing.status).toBe(307);
    expect(oldListing.headers.get("location")).toBe(`${BASE}/api/v1/archive/cases?date=2026-09-16&limit=1`);
    expect(oldListing.headers.get("cache-control")).toBe("no-store");
    const oldStats = await worker.fetch(request("/api/v1/stats/analytics?days=90"), secured);
    expect(oldStats.status).toBe(307);
    expect(oldStats.headers.get("location")).toBe(`${BASE}/api/v1/archive/stats/analytics?days=90`);
    const active = await worker.fetch(request("/api/v1/cases?listing_state=ACTIVE&limit=1"), secured);
    expect(active.status).toBe(200);
  });
});
