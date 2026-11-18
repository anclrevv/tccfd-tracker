import type { AppConfig } from "../config";
import { sourceDefinition } from "../sources/registry";

const headers = { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" };
const error = (status: number, code: string) => Response.json({ error: code }, { status, headers });

export async function archiveCaseNote(request: Request, db: D1Database, config: Pick<AppConfig, "publicSourceIds">, caseId: string): Promise<Response> {
  if (!caseId || caseId.length > 200 || caseId.startsWith("live:")) return error(404, "not_found");
  const sources = config.publicSourceIds.filter((id) => sourceDefinition(id).identityMode === "TRACKED");
  if (!sources.length) return error(404, "not_found");
  const record = await db.prepare(`SELECT id FROM cases WHERE id = ? AND source_id IN (${sources.map(() => "?").join(",")}) LIMIT 1`).bind(caseId, ...sources).first();
  if (!record) return error(404, "not_found");
  if (request.method === "GET") {
    const note = await db.prepare("SELECT note, revision, updated_at FROM archive_case_notes WHERE case_id = ?").bind(caseId).first();
    return Response.json({ data: note ?? { note: "", revision: 0, updated_at: null } }, { headers });
  }
  if (request.method !== "PUT") return error(405, "method_not_allowed");
  if (!(request.headers.get("content-type") || "").toLowerCase().startsWith("application/json")) return error(415, "invalid_content_type");
  if (Number(request.headers.get("content-length") || 0) > 8192) return error(413, "too_large");
  if (!request.body) return error(400, "invalid_body");
  const reader = request.body.getReader(); const parts: Uint8Array[] = []; let size = 0;
  while (true) { const {value,done} = await reader.read(); if (done) break; size += value.byteLength; if (size > 8192) { await reader.cancel(); return error(413, "too_large"); } parts.push(value); }
  const bytes = new Uint8Array(size); let offset = 0; for (const part of parts) { bytes.set(part, offset); offset += part.length; }
  let body: unknown; try { body = JSON.parse(new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(bytes)); } catch { return error(400, "invalid_body"); }
  if (!body || typeof body !== "object" || Array.isArray(body)) return error(400, "invalid_body");
  const { note, revision } = body as Record<string, unknown>;
  if (typeof note !== "string" || [...note].length > 2000 || !Number.isSafeInteger(revision) || Number(revision) < 0 || Number(revision) > 1_000_000_000) return error(400, "invalid_body");
  const now = new Date().toISOString();
  const result = revision === 0
    ? await db.prepare("INSERT INTO archive_case_notes(case_id,note,revision,updated_at) VALUES(?,?,1,?) ON CONFLICT(case_id) DO NOTHING").bind(caseId, note, now).run()
    : await db.prepare("UPDATE archive_case_notes SET note=?, revision=revision+1, updated_at=? WHERE case_id=? AND revision=?").bind(note, now, caseId, revision).run();
  if (!result.meta.changes) return error(409, "note_conflict");
  return Response.json({ data: { note, revision: Number(revision) + 1, updated_at: now } }, { headers });
}
