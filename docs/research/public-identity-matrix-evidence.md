# Nationwide PUBLIC identity matrix (read-only evidence)

Checked 2026-10-14. This matrix follows the 12 IDs in
`wrangler.production.jsonc` `PUBLIC_SOURCE_IDS` (and the matching registry
definitions), not the older per-source deployment prose. It is an identity
risk assessment only; it does not change production source keys,
reconciliation, configuration, migrations, or visibility.

The classifications are deliberately conservative:

- `LOW_OBSERVED_RISK` means no identity anomaly was observed in the bounded
  evidence available here, not that collisions are impossible.
- `POTENTIAL_IDENTITY_RISK` means the feed is usable but relies on a
  source-namespaced synthetic tuple, omits a potentially discriminating field,
  or exposes a mutable/non-verified identifier.
- `INSUFFICIENT_EVIDENCE` means a material contract needed for identity or
  complete-list reconciliation (for example, real empty behavior or
  longitudinal identity evidence) is still missing.
- `CONFIRMED_IDENTITY_COLLISION` and `CONFIRMED_IDENTITY_CHURN` are reserved
  for direct source evidence. Neither is assigned to the 12 PUBLIC rows below.

## Matrix

| PUBLIC source (official code) | Official incident ID and synthetic material | Timestamp / location precision | Adapter, parser, pagination, valid-empty guard | Observed risk evidence | Confidence and limitations | Classification |
|---|---|---|---|---|---|---|
| `taichung-fire` (TXG) | No verified official ID. Legacy synthetic material: `acceptedAt + caseClass + caseType-or-empty + locationNormalized` (empty source namespace), SHA-256 digest. | Source time has seconds and is normalized from Asia/Taipei; text location, usually district/road, with no source coordinates (background geocoding only). | `taichung-list` / `taichung-list@1.3.0`; exact six-field `ul.list.rwd-table` guard. Bounded, same-origin pagination (`maxPages=5`); incomplete page sets are not complete. Parser has no source-specific real-empty verification; header-only zero rows are structurally parseable, so empty semantics remain a limitation. | The 2026-10-14 Taichung audit reports 37,248 runs, 11,991 stored cases, 289 location-change events, 8 reappearances and 17 ambiguity events; a tuple grouping found zero repeated stored tuples, but the pre-write `Map` can silently drop duplicate material. No natural collision or confirmed logical churn was proven. | High confidence in code-path findings; low confidence in real-world uniqueness. Delimiter material is not injective for arbitrary source text, and accepted-time/class/type changes can split continuity. | `POTENTIAL_IDENTITY_RISK` |
| `nantou-fire` (NAN) | No official ID. Synthetic tuple is source namespace + accepted time + class + type + normalized location; status and units excluded. | Official time is minute precision; adapter appends `:00` by convention. Text location supports city/township/village; no source coordinates. | `nantou-html` / `nantou-main-table@0.1.0`; exact six-column `main_table` and `data-th` guards. Pagination clues reject the snapshot. Empty marker is synthetic; runtime rejects zero rows until an official empty contract is observed. | No source-specific longitudinal identity evidence; the same-minute tuple can coincide for distinct incidents. | Parser behavior is well covered by fixtures, but the source note still calls this a prototype; real empty and pagination behavior are unverified. | `INSUFFICIENT_EVIDENCE` |
| `changhua-fire` (CHA) | No official ID; sequence and map URL are not used. Synthetic source namespace + second-level time + class + type + normalized location. | `YYYY/MM/DD HH:mm:ss`; text location can include township/city and map links, but the link is not an ID or trusted case coordinate. | `changhua-list` / `changhua-list@0.1.0`; exact seven-column list/row guard. Any pagination clue fails closed. Synthetic empty markers are parser-test material; runtime rejects zero rows because no official empty response is verified. | Two bounded live snapshots retained the same keys for the rows that remained and one row left; this is short-window stability only. No collision or churn is confirmed. | High confidence in parser guards; insufficient natural identity and real-empty observations. The source note describes it as ready for a Shadow canary, while current config lists it PUBLIC. | `INSUFFICIENT_EVIDENCE` |
| `tainan-fire` (TNN) | DTS exposes a short `編號`, but it is not verified as stable and is explicitly discarded. Synthetic source namespace + second-level time + class + empty type + normalized location. | Source time has seconds; location is text and EMS locations may be only administrative district; no source coordinates. | Shared `dts` / `dts@1.0.0`; exact seven-column schema including the untrusted display number. Single-page fetch, no pagination URLs. Header-only empty is structurally accepted by the family parser, but no source-specific real-empty evidence is recorded. | No direct collision/churn evidence in the reviewed source note. The discarded display number leaves a time/class/location tuple as the identity basis. | Strong parser/test evidence; weak source-specific longitudinal identity and empty-contract evidence. | `POTENTIAL_IDENTITY_RISK` |
| `kaohsiung-fire` (KHH) | No verified official ID; split `序 號` is a display sequence and is not used. Synthetic source namespace + second-level time + class + type + normalized location. | Seconds in source time; text location only, no source coordinates. | Shared `dts` / `dts@1.0.0`; exact seven-column guard preserves the split sequence header. Single-page, no observed pagination; structurally valid header-only empty is accepted by the family parser. | No direct collision/churn evidence; sequence is mutable display order and cannot identify an incident. | High confidence in schema guard; no natural same-time/location control or long identity lifecycle evidence in the reviewed record. | `POTENTIAL_IDENTITY_RISK` |
| `yilan-fire` (ILA) | No verified official ID; sequence is excluded. Synthetic source namespace + second-level time + class + type + normalized location. | Seconds in normal rows; text location only, no source coordinates. | Shared `dts` / `dts@1.0.0`; exact seven-column guard, one page, no observed pagination. A structurally valid header-only empty was observed and fixture-tested; this is positive empty evidence, not an identity proof. | No direct collision/churn evidence; no stable official ID or source-specific identity lifecycle evidence. | Better empty-contract confidence than most DTS peers, but key uniqueness remains unproven. | `POTENTIAL_IDENTITY_RISK` |
| `keelung-fire` (KEL) | No verified official ID; sequence is excluded. Synthetic source namespace + second-level time + class + type + normalized location. | Seconds; text location at district/road level, no source coordinates (background geocoding only). | Shared `dts` / `dts@1.0.0`; exact seven-column `#dataTable` schema. Single-page, no observed pagination. Family normal/empty/unknown/invalid fixtures exist; no source-specific official-ID contract. | No direct collision/churn evidence. Sequence/order cannot distinguish simultaneous rows. | Parser confidence is high; source-specific natural identity and complete-list behavior are limited to the one-page contract. | `POTENTIAL_IDENTITY_RISK` |
| `hsinchu-city-fire` (HSZ) | No verified official ID; sequence is excluded. Six-column synthetic tuple: source namespace + second-level time + class + empty type + normalized location. | Seconds; text location and no source coordinates. | Shared `dts` / `dts@1.0.0`; exact six-column schema with no case-type field. Single-page, no observed pagination; header-only empty is structurally accepted. | No direct collision/churn evidence; omission of case type increases the number of distinct incidents that can share the tuple. | Exact schema has fixture coverage, but there is no longitudinal uniqueness evidence in the reviewed source note. | `POTENTIAL_IDENTITY_RISK` |
| `miaoli-fire` (MIA) | No verified official ID; sequence is excluded. Six-column synthetic tuple: source namespace + second-level time + class + empty type + normalized location. | Seconds; text location may be township/city, no source coordinates. | Shared `dts` / `dts@1.0.0`; exact six-column schema. Single-page, no observed pagination; header-only empty is structurally accepted. | No direct collision/churn evidence; no case-type field and no official ID. | Parser confidence is high; no natural simultaneous-case, reappearance, or correction study was available. | `POTENTIAL_IDENTITY_RISK` |
| `yunlin-fire` (YUN) | No verified official ID. Seven-column synthetic tuple: source namespace + second-level time + class + type + normalized location; internal-looking row annotation is removed and not trusted as ID. | Seconds; text location can include township, no source coordinates. | Shared `dts` / `dts@1.0.0`; exact seven-column schema. Single-page, no observed pagination; header-only empty is structurally accepted. | No direct collision/churn evidence. The parser intentionally rejects the tempting annotation/sequence as identity. | Good schema and unknown-status fixture coverage; limited source-specific identity lifecycle evidence. | `POTENTIAL_IDENTITY_RISK` |
| `chiayi-county-fire` (CYQ) | No official ID. Synthetic source namespace + second-level time + class/type split at the first hyphen + normalized location; status and units excluded. | ROC timestamp includes seconds and is converted to Gregorian; text location, no source coordinates. | `chiayi-county-html` / `chiayi-county-cases@0.1.0`; exact five-column table. Pagination clues reject the snapshot. Empty is deliberately not accepted (`allowVerifiedEmpty=false`), so header-only/unmarked zero rows fail closed. | Existing aggregate evidence records 315 completed observations, 44 distinct keys, live 2 rows matching 2 active rows, and no duplicate source keys in that window. No collision/churn is confirmed; valid empty remains unverified. | Positive bounded natural evidence and staging/quality-gate evidence, but no official ID, no real-empty contract, and limited concurrency. | `POTENTIAL_IDENTITY_RISK` |
| `taitung-fire` (TTT) | No verified official ID; six-column tuple is source namespace + second-level time + class + empty type + normalized location; status, units and row order excluded. | Seconds; text location, no source coordinates. | Shared `dts` / `dts@1.0.0`; exact six-column `#dataTable` schema. No pagination observed. Official real empty is unobserved; the source note requires zero rows to fail closed, while the generic DTS adapter structurally accepts a header-only table, so this remains a contract gap to verify. | Existing aggregate evidence records 293+ completed Collector observations, 34 cases/34 distinct keys, 10 active rows in the latest snapshot and no duplicate source key in that window; no collision/churn observed. | Strongest bounded natural evidence among the six-column feeds, but no stable ID, no valid-empty observation, and no proof beyond the observed window. | `LOW_OBSERVED_RISK` |

## Cross-source conclusions and non-promotion guard

1. All 12 PUBLIC sources currently depend on a synthetic identity path; no
   row in this matrix has a verified official stable incident ID. Sequence
   numbers, Tainan's short display number, map links, status, dispatch units,
   and row order are not promoted to identity.
2. The common synthetic material is deterministic but not a uniqueness proof.
   A clean bounded window, zero repeated stored tuples, or zero duplicate
   source keys must not be described as collision-free. In particular,
   pre-write source-key deduplication can hide an exact duplicate from later
   aggregate counts (documented in the Taichung audit).
3. Parser/schema failure is fail-closed across the reviewed adapters. Empty
   semantics differ: real empty is positively observed for Yilan and the
   Chiayi City source (not PUBLIC), while Changhua, Nantou and Chiayi County
   explicitly reject unverified zero rows. Taitung's source note requires the
   same policy, but the generic DTS adapter currently accepts a structurally
   valid header-only table; this is an evidence/guard gap, not real-empty proof.
   The generic DTS and Taichung parsers are structurally capable of parsing a
   zero-row table; this should not be confused with source-specific real-empty
   proof.
4. `taoyuan-fire` and `chiayi-city-fire` are intentionally excluded from the
   current PUBLIC list because their independent Shadow-readiness gates remain
   incomplete (including TAO's real valid-empty evidence and CYI's natural
   simultaneous-identity evidence). `taipei-fire` and `pingtung-fire` remain
   diagnostic/identity-blocked; neither is promoted. No TAO, CYI, TPE, or PIF
   evidence is used to upgrade any PUBLIC row here.

## Evidence inspected

- `src/sources/registry.ts`, `wrangler.production.jsonc`,
  `src/crawler/identity.ts`, `src/crawler/normalize.ts`,
  `src/crawler/parser.ts`, `src/crawler/fetch.ts`;
- source adapters under `src/sources/adapters/` and
  `src/sources/families/dts.ts`;
- `docs/sources/README.md` and the 12 per-source notes;
- parser/adapter fixtures and tests, especially `test/dts-adapter.test.ts`,
  `test/changhua.test.ts`, `test/nantou.test.ts`,
  `test/new-source-adapters.test.ts`, and the source-probe tests;
- `docs/research/taichung-identity-audit.md` and existing aggregate-only
  evidence embedded in source notes.

No raw case, address, source key, HTML payload, credential, or production row
was copied into this document. No production query or write was performed.
