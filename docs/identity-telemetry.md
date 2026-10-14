# Identity collision telemetry

`src/telemetry/identity-collision.ts` is a pure, pre-dedup diagnostic module. It
accepts only bounded candidate summaries: opaque candidate ids, source keys,
content fingerprints, optional independent identity fingerprints, and optional
row-to-page evidence. Callers must not pass raw HTML, addresses, source
payloads, or secrets.

The analyzer reports duplicate source keys, exact duplicate pairs, same-key
different-content pairs, and identity ambiguity. A same-key different-content
group is also reported as a potential false merge. An explicit immutable
identity fingerprint appearing under multiple source keys is reported as a
potential false split. Cross-page overlap is emitted only when both candidates
carry valid `pageNumber`/`pageCount` evidence; no page relationship is inferred
from row order or a missing page field.

The result is bounded by `maxCandidates`, `maxFindings`, and `maxGroupMembers`.
Malformed candidates are rejected individually, and an internal failure returns
a `FAILED` report rather than escaping into ingestion or reconciliation. The
`enabled` option is a caller-owned feature toggle; this module does not persist,
schedule, or integrate telemetry with production paths.
