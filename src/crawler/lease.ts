export const CRAWLER_LEASE_NAME = "scheduled-crawler";
export function crawlerLeaseName(sourceId: string): string {
  return `${CRAWLER_LEASE_NAME}:${sourceId}`;
}

export class CrawlerLeaseLostError extends Error {
  override readonly name = "CrawlerLeaseLostError";
  constructor() { super("Crawler lease expired or ownership changed before commit"); }
}

export interface CrawlerLease {
  name: string;
  ownerToken: string;
  acquiredAt: string;
  expiresAt: string;
}

function addSeconds(date: Date, seconds: number): string {
  return new Date(date.getTime() + seconds * 1_000).toISOString();
}

export async function acquireCrawlerLease(
  db: D1Database,
  now: Date,
  leaseSeconds: number,
  ownerToken = crypto.randomUUID(),
  sourceId?: string,
): Promise<CrawlerLease | null> {
  const name = sourceId ? crawlerLeaseName(sourceId) : CRAWLER_LEASE_NAME;
  const acquiredAt = now.toISOString();
  const expiresAt = addSeconds(now, leaseSeconds);
  const row = await db.prepare(`
    INSERT INTO crawler_leases (name, owner_token, acquired_at, expires_at, updated_at)
    VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(name) DO UPDATE SET
      owner_token = excluded.owner_token,
      acquired_at = excluded.acquired_at,
      expires_at = excluded.expires_at,
      updated_at = excluded.updated_at
    WHERE crawler_leases.expires_at <= ?
    RETURNING owner_token
  `).bind(
    name,
    ownerToken,
    acquiredAt,
    expiresAt,
    acquiredAt,
    acquiredAt,
  ).first<{ owner_token: string }>();

  if (row?.owner_token !== ownerToken) return null;
  return { name, ownerToken, acquiredAt, expiresAt };
}

export async function releaseCrawlerLease(db: D1Database, lease: CrawlerLease): Promise<boolean> {
  const result = await db.prepare(`
    DELETE FROM crawler_leases WHERE name = ? AND owner_token = ?
  `).bind(lease.name, lease.ownerToken).run();
  return (result.meta.changes ?? 0) === 1;
}

export async function renewCrawlerLease(
  db: D1Database,
  lease: CrawlerLease,
  now: Date,
  leaseSeconds: number,
): Promise<CrawlerLease | null> {
  const updatedAt = now.toISOString();
  const expiresAt = addSeconds(now, leaseSeconds);
  const row = await db.prepare(`
    UPDATE crawler_leases SET expires_at = ?, updated_at = ?
    WHERE name = ? AND owner_token = ? AND expires_at > ?
    RETURNING owner_token
  `).bind(
    expiresAt,
    updatedAt,
    lease.name,
    lease.ownerToken,
    updatedAt,
  ).first<{ owner_token: string }>();

  if (row?.owner_token !== lease.ownerToken) return null;
  return { ...lease, expiresAt };
}

// Must be the FIRST statement of the same D1 batch as every reconciliation write.
// A missing/expired/stolen lease yields NULL and violates owner_token NOT NULL,
// rolling back the entire batch. A separate SELECT check would have a race.
export function fenceCrawlerLease(db: D1Database, lease: CrawlerLease): D1PreparedStatement {
  return db.prepare(`
    INSERT INTO crawler_leases (name, owner_token, acquired_at, expires_at, updated_at)
    VALUES (?, (
      SELECT owner_token FROM crawler_leases
      WHERE name = ? AND owner_token = ?
        AND expires_at > strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    ), ?, ?, ?)
    ON CONFLICT(name) DO UPDATE SET updated_at = excluded.updated_at
  `).bind(
    lease.name, lease.name, lease.ownerToken,
    lease.acquiredAt, lease.expiresAt, new Date().toISOString(),
  );
}
