# Browser-first UX / health audit — 2026-10-08

Baseline: `b4a4936593339ecc877d0f54d5df6bdb59fb41a9`; clean tree.
This record precedes implementation. No source/runtime/data changes authorized by this audit.

## Observed findings

- P1: Amber header says only “12 / 12 公開來源正常”. Health drill-down says “需留意” but does not explain the difference between current collection and quality evidence.
- P1: System-health shared header remains “讀取系統狀態…” after the source list loads.
- P1: Feed/scope include returned-but-still-listed cases; map silently excludes them. Tainan had 32 feed rows versus 23 map cases. Yilan had one listed returned case, zero map cases; clicking its row did not open a map popup. Users cannot infer this hidden filter.
- P2: Leading municipality KPI displays a code (TXG/KHH), not a municipality name, and does not clearly label its daily time window.
- P2: Geography adds a filter but its clear action is below the workspace. Activity is browser-session evidence, not a server-side 60-minute history.
- P2: Scope loading briefly displays an empty-result message. Empty results must not be asserted to mean a healthy upstream without health evidence.
- P3/deferred: Overlapping approximate markers can obscure one another. Do not introduce clustering in this audit.

## Walkthrough evidence before implementation

Desktop 1440×900: workspace nearly fits first view. Tainan scope auto-fit; observed map view from rendered tile geometry approximately [23.1441483,120.3139883], zoom 10. Feed selection moved to zoom 16; close restored the original center/zoom. Keyword 永康 + arrived status produced 2 feed rows and 2 markers. Geography selection and clearing worked. A natural update during focus did not steal the camera.

390×844: DOM viewport and scroll width both 390; scope search/selection and advanced-filter bottom sheet operated. The low-case Yilan mismatch above was reproduced. Remaining viewport and post-change checks are not yet complete.

## Yellow-state root cause

Snapshot taken around 2026-10-08 07:31 Asia/Taipei: overall degraded, public operational 12/12, ingestion operational 14/14. Header uses overall status for dot color but public healthy count for text.

Backend `qualities()` uses distinct windows:

| Warning | Evidence / window | Clear condition |
|---|---|---|
| parser/schema failures | Failed crawler runs, rolling 24h | No matching failure remains in window |
| identity ambiguity | Diagnostic case events, rolling 24h | No event remains in window |
| UNKNOWN ratio | All stored cases, not rolling 24h | Fewer than 5 cases or ratio below 50% |
| row count collapse | Latest successful snapshot versus up to 24 latest operational runs | Threshold no longer met |
| duplicate source keys | All stored cases | Duplicate count zero |
| geocoding failures | Current cache state | Fewer than 5 failed entries |

At capture: parser/schema counts CHA 7 (last failure 2026-10-07T20:30:31.836Z), TNN 6 (00:11:26.617Z), CYQ 15 (23:26:25.954Z), TAO 27 (00:33:55.713Z). These timestamps are the latest **any failure** per source, not per-warning timestamps. Identity events TXG 2, KHH 2, TAO 5; API does not provide individual first/last times. UNKNOWN stored-case ratios CHA 78.70%, KHH 72.14%, CYQ 94.32%, TAO 100%. CYQ row-count warning latest 1 versus median 4. All source duplicate-key counts zero.

Classification: HEALTH_UI_SEMANTICS_ISSUE plus currently-triggered quality warnings; no demonstrated aggregation or decay bug. A successful latest fetch does not prove an identity warning resolved. Keep backend thresholds and overall degraded unchanged. Never invent warning timestamps or label every warning historical.

## Minimal proposed changes

1. Shared presentation helper: distinguish operational interruption, recent quality evidence, and current aggregate quality alerts; retain amber and all warning codes.
2. Health page: explain amber in first screen, translate warnings with scope/window/clear rules, expose technical codes secondarily; update its header too.
3. Map follows the same listed-case dataset as Feed, including returned cases; KPI current-list count comes from the already loaded list. Keep camera controller untouched.
4. Municipality names and clearer daily/session copy. Defer cosmetic redesign/clustering.

## Implemented and locally verified

- Shared header copy now separates source synchronization from recent or aggregate data-quality warnings while preserving the backend's amber severity.
- System Health updates the shared header, explains the amber state above the source list, translates warning codes into plain language, and keeps technical codes available in a secondary disclosure.
- Returned-but-still-listed cases now use the same Map/Feed dataset; the map heading says "listed cases" instead of silently implying a different filter.
- Current-list KPI uses the loaded list count, and the leading municipality KPI resolves a municipality name instead of a jurisdiction code.
- Live Activity explicitly states that it is evidence accumulated since the current page was opened.
- Local browser checks passed at 390×844, 430×932, 1440×900, 1440×960, 1600×1000, and 1920×1080. At 390 px and 430 px there was no horizontal overflow and the Feed retained independent scrolling. At 1440×900 the workspace extended about 15 px below the viewport; the larger desktop checks fit it completely.
- Local Tainan scope showed 45 Feed rows and 45 markers. Case focus moved from zoom 11 to zoom 16 and close returned to zoom 11 without falling back to the nationwide view.
- Focused tests and the full repository gate passed before production deployment. Production canary evidence is reported in the task handoff rather than encoded into this source audit.
