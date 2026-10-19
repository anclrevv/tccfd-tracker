# Taipei native integration status

## Contract

`taipei-fire` now has a source-scoped `taipei-json` adapter for the verified
anonymous POST contract at `service119.tfd.gov.tw/service119/citizenCase/caseList`.
The adapter sends only the documented `t` form field, enforces HTTPS, a bounded
JSON response, the `total === rows.length` completeness rule, a 200-row limit,
and fails closed for unknown schema or an unverified empty response.

The adapter maps the official time, class, type, status, and fuzzy place fields
into the existing case observation contract. `sourceCaseId` remains null:
`dpKdid` is not treated as an official case identifier, and the fuzzy coordinate
fields are not exposed as precise incident coordinates.

## Identity gate

The retained Taipei evidence includes a real C4 collision. Two rows can share
the complete synthetic tuple (`inTime`, case class, case type, and fuzzy place)
while representing distinct official rows. The adapter therefore retains both
rows while parsing, then applies a conservative pre-reconciliation identity
gate. A C4-equivalent group fails closed as `TaipeiIdentityAmbiguityError`
before the global source-key `Map` or reconciliation can discard a row.

This is intentionally not a new identity algorithm. It prevents false merges;
it does not claim a permanent cross-snapshot identity for unresolved rows.

## Readiness

The registry keeps `taipei-fire` disabled and out of the production source
allowlist. No case, event, notification, identity, or reconciliation data is
changed by this integration. The source is therefore **unified live-ready but
history-gated**: a future Shadow/staging observation path may display a
validated current snapshot, but Public promotion requires a safe way to retain
unresolved same-snapshot rows without creating false permanent cases, or a
verified official stable identifier.
