import { afterEach, describe, expect, it, vi } from "vitest";
import { env } from "cloudflare:workers";
import normalHtml from "./fixtures/caselist-normal.html?raw";
import invalidHtml from "./fixtures/caselist-invalid.html?raw";
import { getConfig } from "../src/config";
import {
  acquireCrawlerLease,
  CRAWLER_LEASE_NAME,
  crawlerLeaseName,
  CrawlerLeaseLostError,
  releaseCrawlerLease,
  renewCrawlerLease,
} from "../src/crawler/lease";
import { runCrawler } from "../src/crawler/run";

function htmlResponse(html: string): Response {
  return new Response(html, {
    status: 200,
    headers: { "Content-Type": "text/html; charset=utf-8" },
  });
}

afterEach(() => vi.unstubAllGlobals());

describe("D1 crawler lease", () => {
  it("atomically rejects a second owner and allows takeover after expiry", async () => {
    const first = await acquireCrawlerLease(env.DB, new Date("2026-09-16T07:00:00.000Z"), 120, "owner-a");
    expect(first?.ownerToken).toBe("owner-a");
    expect(await acquireCrawlerLease(
      env.DB,
      new Date("2026-09-16T07:01:59.000Z"),
      120,
      "owner-b",
    )).toBeNull();

    const takeover = await acquireCrawlerLease(
      env.DB,
      new Date("2026-09-16T07:02:00.000Z"),
      120,
      "owner-b",
    );
    expect(takeover?.ownerToken).toBe("owner-b");
  });

  it("never lets an old owner release a lease acquired by a new owner", async () => {
    const oldLease = await acquireCrawlerLease(env.DB, new Date("2026-09-16T07:00:00.000Z"), 30, "old-owner");
    const newLease = await acquireCrawlerLease(env.DB, new Date("2026-09-16T07:00:31.000Z"), 30, "new-owner");
    if (!oldLease || !newLease) throw new Error("leases were not acquired");

    expect(await releaseCrawlerLease(env.DB, oldLease)).toBe(false);
    expect(await env.DB.prepare("SELECT owner_token FROM crawler_leases WHERE name = ?")
      .bind(CRAWLER_LEASE_NAME).first()).toMatchObject({ owner_token: "new-owner" });
    expect(await releaseCrawlerLease(env.DB, newLease)).toBe(true);
  });

  it("renews only the current unexpired owner", async () => {
    const acquiredAt = new Date("2026-09-16T07:00:00.000Z");
    const lease = await acquireCrawlerLease(env.DB, acquiredAt, 60, "owner-a");
    if (!lease) throw new Error("lease was not acquired");

    const renewed = await renewCrawlerLease(
      env.DB,
      lease,
      new Date("2026-09-16T07:00:40.000Z"),
      60,
    );
    expect(renewed?.expiresAt).toBe("2026-09-16T07:01:40.000Z");

    const staleOwner = await renewCrawlerLease(
      env.DB,
      { ...lease, ownerToken: "owner-b" },
      new Date("2026-09-16T07:00:50.000Z"),
      60,
    );
    expect(staleOwner).toBeNull();
  });

  it("audits an overlapping run without fetching or mutating case state", async () => {
    const started = new Date();
    let finishFetch: ((response: Response) => void) | undefined;
    const fetchFunction = vi.fn(() => new Promise<Response>((resolve) => { finishFetch = resolve; }));
    vi.stubGlobal("fetch", fetchFunction);

    const firstRun = runCrawler(env.DB, getConfig(env), started);
    await vi.waitFor(async () => {
      const lease = await env.DB.prepare("SELECT owner_token FROM crawler_leases").first();
      expect(lease).not.toBeNull();
    });

    const overlapping = await runCrawler(env.DB, getConfig(env), new Date(started.getTime() + 1_000));
    expect(overlapping).toMatchObject({ skippedDueToLease: true, newCases: 0, updatedCases: 0 });
    expect(fetchFunction).toHaveBeenCalledTimes(1);
    expect(await env.DB.prepare("SELECT outcome, skipped_reason FROM crawler_runs WHERE id = ?")
      .bind(overlapping.runId).first()).toMatchObject({ outcome: "SKIPPED", skipped_reason: "LEASE_HELD" });
    expect(await env.DB.prepare("SELECT COUNT(*) AS count FROM cases").first()).toMatchObject({ count: 0 });
    expect(await env.DB.prepare("SELECT COUNT(*) AS count FROM case_events").first()).toMatchObject({ count: 0 });
    expect(await env.DB.prepare("SELECT COUNT(*) AS count FROM notification_outbox").first()).toMatchObject({ count: 0 });

    if (!finishFetch) throw new Error("fetch did not start");
    finishFetch(htmlResponse(normalHtml));
    await expect(firstRun).resolves.toMatchObject({ skippedDueToLease: false, newCases: 3 });
  });

  it("releases its lease after a parser failure so the next run can recover", async () => {
    const started = new Date();
    const fetchFunction = vi.fn()
      .mockResolvedValueOnce(htmlResponse(invalidHtml))
      .mockResolvedValueOnce(htmlResponse(normalHtml));
    vi.stubGlobal("fetch", fetchFunction);

    await expect(runCrawler(env.DB, getConfig(env), started))
      .rejects.toThrow(/caselist container/u);
    expect(await env.DB.prepare("SELECT name FROM crawler_leases").first()).toBeNull();
    await expect(runCrawler(env.DB, getConfig(env), new Date(started.getTime() + 1_000)))
      .resolves.toMatchObject({ skippedDueToLease: false, newCases: 3 });
  });

  it("marks an orphaned RUNNING audit row failed after its lease expires", async () => {
    const started = new Date();
    const takeoverAt = new Date(started.getTime() + 31_000);
    await env.DB.batch([
      env.DB.prepare(`
        INSERT INTO crawler_runs (started_at, success, parser_version, created_at, outcome)
        VALUES (?, 0, '1.0.0', ?, 'RUNNING')
      `).bind(started.toISOString(), started.toISOString()),
      env.DB.prepare(`
        INSERT INTO crawler_leases (name, owner_token, acquired_at, expires_at, updated_at)
        VALUES (?, 'terminated-owner', ?, ?, ?)
      `).bind(
        crawlerLeaseName("taichung-fire"),
        started.toISOString(),
        new Date(started.getTime() + 30_000).toISOString(),
        started.toISOString(),
      ),
    ]);
    vi.stubGlobal("fetch", vi.fn(async () => htmlResponse(normalHtml)));

    await expect(runCrawler(
      env.DB,
      { ...getConfig(env), crawlerLeaseSeconds: 30 },
      takeoverAt,
    )).resolves.toMatchObject({ outcome: "COMPLETED" });

    expect(await env.DB.prepare(`
      SELECT outcome, error_type, finished_at FROM crawler_runs ORDER BY id ASC LIMIT 1
    `).first()).toMatchObject({
      outcome: "FAILED",
      error_type: "AbandonedCrawlerRun",
      finished_at: takeoverAt.toISOString(),
    });
  });

  it("fences a stale crawler after another owner takes over", async () => {
    const started = new Date();
    let finishFetch: ((response: Response) => void) | undefined;
    vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>((resolve) => { finishFetch = resolve; })));
    const staleRun = runCrawler(env.DB, { ...getConfig(env), crawlerLeaseSeconds: 30 }, started);
    await vi.waitFor(async () => {
      expect(await env.DB.prepare("SELECT owner_token FROM crawler_leases").first()).not.toBeNull();
      expect(finishFetch).toBeTypeOf("function");
    });
    const takeover = await acquireCrawlerLease(
      env.DB,
      new Date(started.getTime() + 31_000),
      120,
      "replacement-owner",
      "taichung-fire",
    );
    expect(takeover?.ownerToken).toBe("replacement-owner");
    if (!finishFetch) throw new Error("fetch did not start");
    finishFetch(htmlResponse(normalHtml));
    await expect(staleRun).rejects.toBeInstanceOf(CrawlerLeaseLostError);
    expect(await env.DB.prepare("SELECT COUNT(*) AS count FROM cases").first()).toMatchObject({ count: 0 });
    expect(await env.DB.prepare("SELECT COUNT(*) AS count FROM case_events").first()).toMatchObject({ count: 0 });
    expect(await env.DB.prepare("SELECT COUNT(*) AS count FROM notification_outbox").first()).toMatchObject({ count: 0 });
    expect(await env.DB.prepare("SELECT owner_token FROM crawler_leases").first())
      .toMatchObject({ owner_token: "replacement-owner" });
    expect(await env.DB.prepare("SELECT outcome, error_type FROM crawler_runs").first())
      .toMatchObject({ outcome: "FAILED", error_type: "CrawlerLeaseLostError" });
  });

  it("keeps repeated source observations idempotent", async () => {
    const started = new Date();
    vi.stubGlobal("fetch", vi.fn(async () => htmlResponse(normalHtml)));
    await runCrawler(env.DB, getConfig(env), started);
    const repeated = await runCrawler(env.DB, getConfig(env), new Date(started.getTime() + 60_000));
    expect(repeated).toMatchObject({ newCases: 0, unchangedCases: 3 });
    expect(await env.DB.prepare("SELECT COUNT(*) AS count FROM cases").first()).toMatchObject({ count: 3 });
    expect(await env.DB.prepare("SELECT COUNT(*) AS count FROM case_events").first()).toMatchObject({ count: 3 });
    // Wrangler's deployment baseline has TELEGRAM_ENABLED=false, so crawling remains
    // idempotent without accumulating notification work while Telegram is deferred.
    expect(await env.DB.prepare("SELECT COUNT(*) AS count FROM notification_outbox").first()).toMatchObject({ count: 0 });
  });
});
