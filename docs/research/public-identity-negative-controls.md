# Public identity negative-controls audit

Date: 2026-10-14
Scope: read-only review of the production reconciliation path, source adapters,
public/shadow gates, and deterministic tests. This note does not propose a
change to the current production identity algorithm, schema, or deployment.

## Executive assessment

The current path has a good set of negative controls: identity is generated
before reconciliation; repeated source keys are deduplicated before database
statements are built; synthetic candidate matching is restricted to the same
source; incomplete crawls and parser/fetch failures do not advance missing
state; and public SQL is independently constrained by the configured public
source allowlist. The Taoyuan multi-page contract adds a stricter cross-page
duplicate rejection rule.

The main limitations are not evidence of a live public-data collision. They
are bounded areas where a source contract or test does not yet prove more:

* generic multi-page feeds deduplicate equal keys silently rather than
  producing a duplicate/overlap diagnostic, and a same-key duplicate keeps the
  last observation in the in-memory map;
* most sources have synthetic identities because no stable official ID is
  accepted. The material includes accepted time, case class, case type, and
  normalized location, so upstream precision or field corrections can cause a
  safe split; a stable merge is intentionally not inferred;
* deterministic tests cover the principal source families and lifecycle
  controls, but do not exhaustively exercise conflicting same-key rows,
  candidate-limit behavior, or an atomic batch failure;
* the generic crawler proves bounded pagination and `listingComplete`, while
  single-page adapters rely on their source-specific “pagination requires
  verification” guards. The DTS family has no equivalent explicit pagination
  marker assertion in its parser; its current one-page contract is therefore a
  source verification assumption, not a generic proof.

These findings should be treated as research and promotion-gate inputs. They
should not be interpreted as a recommendation to broaden a production key or
to merge historical cases.

## Control-by-control evidence

### 1. Identity material and namespace boundaries

**Control present.** `generateCaseIdentity` uses an official source ID when the
adapter supplies one. Otherwise it hashes a synthetic tuple containing the
accepted timestamp, case class, optional case type, and normalized location;
status, units, and row order are deliberately excluded
(`src/crawler/identity.ts:18-28,31-55`). Non-default sources are namespaced by
source ID in reconciliation, while the default source retains the legacy
namespace for backward compatibility (`src/cases/reconcile.ts:396-401`). The
database also has a unique `cases.source_key` constraint
(`migrations/0001_initial.sql:3-5`).

**Deterministic evidence.**

* `test/multi-source.test.ts:20-32` checks legacy compatibility and that a
  non-default source receives a distinct namespace.
* `test/new-source-adapters.test.ts:65-81` checks that mutable status/units do
  not change synthetic identity and that simultaneous same-time/type rows at
  different normalized locations remain distinct.
* `test/dts-adapter.test.ts:29-36,52-63` checks that a display number not
  verified as a stable official ID is not promoted into identity and that the
  source namespace separates otherwise equal observations.

**Gap / boundary.** Synthetic identity can only be as discriminating as the
  verified source fields. A source with coarse time precision or an upstream
  case-type/location correction can produce a new key. The fixtures and
  `test/new-source-adapters.test.ts:84-95` record this as a possible safe split;
  `test/research-identity.test.ts:165-226` keeps historical relationships
  classified as possible revisions unless evidence proves continuity. This is
  a key-space limitation and research condition, not a statement that a live
  source has a natural collision.

### 2. Dedupe before reconciliation and mutation ordering

**Control present.** Reconciliation generates identities for the complete input
  first, then removes repeated `sourceKey` values with a `Map` before reading
  active rows or constructing mutation statements
  (`src/cases/reconcile.ts:399-413`). Candidate matching also excludes an
  already-seen row, preventing two input items from consuming one existing
  case (`src/cases/reconcile.ts:431-449`). Statements are accumulated and sent
  in one bounded batch only after all identity decisions; a lease fence can be
  included before the batch and the statement count is capped
  (`src/cases/reconcile.ts:415-417,491-496`).

**Database backstop.** `source_key` is globally unique, and the source-aware
  identity candidate index is keyed by source and identity fields
  (`migrations/0007_source_scope.sql:11-17`). This prevents a second row from
  being inserted under an already stored key even if a caller bypasses the
  normal read path.

**Gap / boundary.** Equal keys are silently collapsed to the last item in the
  `Map`; no duplicate count, page provenance, or conflicting-field diagnostic
  is emitted by generic reconciliation. If equal keys carry different mutable
  fields, the selected last observation wins. This is a deterministic behavior
  visible from the code, not a claim that an upstream feed currently emits
  such a conflict. Taoyuan avoids this ambiguity by rejecting duplicate
  incidents across pages before reconciliation, but the generic path does not
  have the same rejection rule.

### 3. Same-source candidate matching and ambiguity handling

**Control present.** An exact `sourceKey` match is preferred. Only synthetic
  observations without an official ID can use the fallback candidate query,
  which requires the same `source_id`, a null source ID, accepted time, case
  class, and case type (`src/cases/reconcile.ts:129-150`). A unique candidate
  may absorb a corrected location; more than one candidate, or more than one
  current observation sharing the fallback tuple, is recorded as
  `IDENTITY_AMBIGUITY` and is not guessed into a merge
  (`src/cases/reconcile.ts:431-461`). The candidate query is also bounded and
  the filter excludes rows already matched in this input.

**Deterministic evidence.**

* `test/reconcile.test.ts:159-170` checks a unique synthetic candidate and a
  location correction without creating a second case.
* `test/reconcile.test.ts:183-204` checks identity and missing-streak
  isolation between two source IDs.
* `test/timeline-event-safety.test.ts:59-84` and
  `test/timeline-api-projection.test.ts:35-45` check that ambiguity is kept in
  the internal event history but projected as safe public text.

**Gap / boundary.** Matching does not attempt to infer continuity when an
  official ID changes, or when a synthetic case-type correction creates a new
  key. That conservative split is safer than an unverified merge, but its
  continuity cost needs source-specific research. The SQL candidate query is
  limited to three rows; any result count above one already fails closed, but
  the audit event does not enumerate every candidate. There is no deterministic
  test for three-or-more candidate rows, conflicting same-key input rows, or
  two concurrently executing reconciliations racing between read and batch.

### 4. Cross-page overlap and pagination completeness

**Control present in the generic crawler.** The crawler starts at page one,
  follows only safe same-origin/same-path pagination URLs, bounds page work,
  requires every page in the declared bounded prefix, and sets
  `listingComplete` false when the source exposes more pages than the budget
  (`src/crawler/fetch.ts:139-205,208-220`). Reconciliation upserts observed
  rows but skips missing-streak updates when `listingComplete` is false
  (`src/cases/reconcile.ts:475-490`).

**Stronger source-specific control.** The Taoyuan bundle validates page order,
  page links, one source update, termination, and duplicate incident keys across
  pages before it returns observations (`src/sources/adapters/taoyuan-contract.ts:222-264`).
  The test suite covers duplicate pages, missing pages, loops, unknown links,
  and ordering drift (`test/new-source-adapters.test.ts:108-145`).

**Deterministic evidence.** `test/source-probe.test.ts:128-180` covers page URL
  alias dedupe, bounded prefixes, unreachable intermediate pages, and unsafe
  pagination. `test/crawler.test.ts:84-128` checks that a bounded prefix is
  successful but does not advance missing state, and that observed pagination
  pages are fetched before reconciliation.

**Gap / boundary.** The generic crawler collects rows from all visited pages
  and relies on identity dedupe in reconciliation; it does not reject or count
  cross-page row overlap. Single-page adapters for Nantou, Pingtung, Changhua,
  and Chiayi explicitly reject an unverified pagination marker, but the DTS
  parser fetches one page and returns a complete listing without a comparable
  marker check (`src/sources/families/dts.ts:69-108`). Existing DTS tests prove
  schema and identity behavior, not pagination drift. This should remain a
  source-contract verification item, not be described as an observed
  production omission.

### 5. Failure is not an empty listing

**Control present.** Direct crawling only calls reconciliation after successful
  fetch, parse, normalization, and lease fencing; the error path records a
  failed run and does not call reconciliation (`src/crawler/run.ts:119-171,196-220`).
  Collector status/fetch failures are separate from observations, while parser
  or reconciliation failure returns an error and marks the observation failed
  (`src/collector/ingest.ts:158-220`). Empty success is accepted only through a
  source-specific verified contract; unverified empty markers fail closed in
  the Taoyuan, Nantou, Changhua, and relevant Chiayi adapters.

**Deterministic evidence.**

* `test/crawler.test.ts:53-62` checks parser failure leaves an active case and
  its missing streak unchanged.
* `test/collector-side.test.ts:26-29` checks an HTTP failure is not an empty
  success.
* `test/collector.test.ts:158-194` checks fetch failure, bad HTML, invalid
  empty, and a verified empty contract separately.
* `test/new-source-adapters.test.ts:98-105` checks Taoyuan’s synthetic empty
  shape is rejected without an official empty contract.

**Gap / boundary.** The public `reconcileCases` function defaults
  `listingComplete` to true when called directly
  (`src/cases/reconcile.ts:396,478`). Production crawler and collector callers
  pass an adapter-derived completeness result, but the low-level API is easy to
  misuse in a new integration. This is an API-contract/test gap; it is not
  evidence that current production failures are treated as empty.

### 6. Missing streak, NOT_LISTED, and reappearance

**Control present.** Missing state advances only over complete listings. The
  configured threshold is required before `CASE_NOT_LISTED`; a seen row resets
  the streak, and an exact-key return from `NOT_LISTED` emits
  `CASE_REAPPEARED` (`src/cases/reconcile.ts:340-378,465-489`). A partial bounded
  crawl leaves missing state untouched.

**Deterministic evidence.** `test/reconcile.test.ts:127-157` covers threshold,
  partial-listing suppression, and exact-key reappearance. The crawler test at
  `test/crawler.test.ts:84-114` covers the same safety through the fetch
  orchestrator. `test/collector.test.ts:158-172` verifies that valid empty
  observations, unlike failures, can advance the configured missing threshold.

**Gap / boundary.** Reappearance is exact-identity based. If an upstream
  correction changes synthetic identity, the old row can become NOT_LISTED and
  the corrected row can be new; the system does not infer that they are one
  case. This is consistent with the fail-closed identity policy and should be
  evaluated through isolated evidence replay. There is no production test for
  a correction while the prior row is already NOT_LISTED, nor for a repeated
  complete empty listing interleaved with a partial listing and then a return.

### 7. Public versus shadow isolation

**Control present.** Every public case query injects a `source_id IN` predicate
  from `publicSourceIds`, even when a caller supplies a case ID, source filter,
  or jurisdiction (`src/api/public-scope.ts:11-20`; case detail uses the same
  predicate in `src/api/cases.ts`). Configuration requires public IDs to be a
  subset of ingest IDs, while allowing an explicit shadow ingest source
  (`src/config.ts:105-114`). Collector-only staging can set the public set to
  empty, and the API surface is unavailable there.

**Deterministic evidence.** `test/config.test.ts:49-94` checks subset and shadow
  configuration. `test/api.test.ts:55-72` checks that shadow rows are excluded
  from list, detail, event, and statistics endpoints. `test/collector.test.ts:106-113`
  checks collector-only staging has no dashboard, public API, or public
  metadata. `test/timeline-event-safety.test.ts:160-181` checks event history
  cannot expose a shadow case, and `test/timeline-api-projection.test.ts:35-45`
  checks source/identity material is redacted from public event values.

**Gap / boundary.** Metadata and health intentionally describe shadow sources
  for operators; that is not case publication. The remaining research gap is
  regression coverage for every future endpoint and every SQL join, rather
  than a demonstrated bypass in the reviewed routes. A new endpoint should be
  required to use the same public predicate and receive a shadow-negative test.

## Safe research and mitigation recommendations

The following are suitable for isolated fixtures, read-only replay, staging,
or promotion review. They do not require changing the current production
identity material.

1. Add deterministic negative fixtures for: duplicate equal keys on two generic
   pages; equal keys with conflicting mutable fields; three or more same-source
   synthetic candidates; an official-ID change; and an atomic batch failure.
   Assert that ambiguity or failure does not create a false merge, notification,
   or missing-state transition.
2. For every adapter family, maintain a small contract matrix recording whether
   official IDs, time precision, verified empty markers, and pagination
   rejection/completeness are evidence-backed. Keep unverified rows in Shadow
   or staging and do not promote on observation count alone.
3. In the isolated identity-research/replay tooling, record duplicate-key and
   cross-page-overlap counts, candidate cardinality, key switches, and
   missing/reappearance sequences without retaining raw public case payloads.
   Treat a count as a diagnostic signal, not as permission to merge.
4. Add a promotion gate that requires a complete source snapshot (or an
   explicitly verified bounded-prefix state), zero parser/reconciliation
   failures, and an explicit source-specific empty contract before a source can
   affect NOT_LISTED state or public visibility.
5. Keep public/shadow tests endpoint-oriented: seed a shadow case, exercise
   list/detail/events/stats/metadata and future joins, and assert 404/omission
   as appropriate. Redact identity material in any diagnostic projection.
6. Re-run historical identity replay after parser or source-contract changes,
   preserving “possible revision” versus “confirmed distinct case” labels.
   Do not convert possible revisions into production merges without a stable
   upstream identifier or separately reviewed evidence.

## Evidence limits

This audit used source code, migrations, deterministic tests, and the existing
sanitized identity-research fixtures only. It did not query production D1,
inspect raw upstream case payloads, deploy, or change app source, tests,
configuration, migrations, or reconciliation behavior. Therefore it makes no
claim about the frequency of any collision or key switch in live public data.
