# Identity collision telemetry

`src/telemetry/identity-collision.ts` is a pure, pre-dedup diagnostic module. It
accepts only bounded candidate summaries: opaque candidate ids, source keys,
content fingerprints, optional independent identity fingerprints, and optional
row-to-page evidence. Callers must not pass raw HTML, addresses, source
payloads, or secrets.

The analyzer reports duplicate source keys, exact duplicate pairs, same-key
different-content pairs, and identity ambiguity. `EXACT_DUPLICATE` is
deliberately conservative: matching content fingerprints are not sufficient;
both candidates must carry the same independent immutable identity fingerprint.
This prevents a redacted or manually reused content fingerprint from turning a
known collision into a false exact-duplicate claim. Pairs that share a source
key but do not meet that independent-identity rule remain conservative
ambiguity and are reported as potential false merges. An explicit immutable
identity fingerprint appearing under multiple source keys is reported as a
potential false split. Cross-page overlap is emitted only when both candidates
carry valid `pageNumber`/`pageCount` evidence; no page relationship is inferred
from row order or a missing page field.

The result is bounded by `maxCandidates`, `maxFindings`, and `maxGroupMembers`.
Malformed candidates are rejected individually, and an internal failure returns
a `FAILED` report rather than escaping into ingestion or reconciliation. The
`enabled` option is a caller-owned feature toggle; this module does not persist,
schedule, or integrate telemetry with production paths.

When a caller chooses to retain diagnostics, `src/telemetry/identity-persistence.ts`
provides a separate, injected sink boundary. It projects only source/snapshot
scope, bounded counters, stable finding counts, and stable error codes; groups,
candidate ids, source keys, fingerprints, payloads, addresses, and exception
text are never written. `createD1IdentityTelemetrySink` targets an additive
`identity_collision_telemetry` table contract but does not create or migrate
that table. Persistence is disabled by the caller, skipped for unscoped or
invalid reports, and failure-isolated from ingestion.
