# PIF diagnostic observer

This is a **quarantined identity observer**, not a source adapter rollout. It fetches only the anonymous official [屏東 119 消息](https://pteoc.pthg.gov.tw/News119) page. It does not import the Collector, connect to Cloudflare, write D1, create cases or case events, reconcile, geocode, publish cases, or send Telegram messages. `pingtung-fire` remains disabled and identity-blocked.

The official table currently has five fields: 案類、發生地點、派遣分隊、執行狀況、受理時間. It has no case-type field and exposes time only to the minute. The existing collision fixture proves that two legitimate rows can share minute, class and location; adding dispatch units distinguishes those rows but is not accepted as an identity because dispatch can change. C3 therefore adds no entropy beyond C2. All C1–C5 keys here are **diagnostic comparisons only**, never `source_key` values.

The observer uses the TPE Pi observer's isolation pattern: one non-root user timer, HTTPS-only fetch with no redirects, 20-second timeout, HTML MIME guard, 512 KiB body limit, strict five-column parser, daily mode-600 JSONL files in a mode-700 directory, 21-day rolling retention, and a 200-entry pinned evidence summary. It records the five public fields plus bounded raw row markup so future hidden attributes or links can be examined. It records response hash, bytes, content type, schema fingerprint, row count, candidate collisions and diagnostic-only transitions. HTTP/schema failures, unexpected pagination and an unverified zero-row page never become a disappearance or a valid empty case snapshot.

```bash
node pif-diagnostic/pi-observer.mjs once
node pif-diagnostic/pi-observer.mjs report
pnpm pif:diagnostic-test
```

`report` summarizes C1–C5 collisions, status/dispatch/location changes, row reorders, disappearances/reappearances, schema drift and ID/second-precision clues. `PIF_RESEARCH_REOPEN_CANDIDATE` signals only that a new official field deserves validation; it does not authorize a formal adapter. No collision-free observation period can automatically establish identity.

## Pi deployment

Check out the validated commit in a separate `/home/andrew/tccfd-pif-diagnostic` Git worktree so the production Collector checkout and its local changes are untouched. Install the two `systemd` files in the **user** manager. The timer is offset to seconds 40–50 of each minute to avoid the TPE observer's seconds 0–10 window. Do not modify the production Collector, TPE timer, or `production.env`. The observer needs no environment secret, Cloudflare token or D1 credential. Its data directory is `/home/andrew/.local/state/tccfd-pif-diagnostic`. If the Pi cannot be reached, code and tests can be prepared locally, but do not claim the timer has started.

Review `report` and pinned evidence before considering any future identity change. Keep PIF disabled until a stable official identifier or independently validated deterministic strategy, pagination completeness and real empty semantics all pass separate gates.

If remote access is unavailable, run `scripts/pi-observer-evidence-report.sh` from a current repository checkout on the Pi. It reads only user-systemd metadata, aggregate reports and bounded store sizes; it does not read environment files, secrets, raw rows, production D1 or Collector credentials.
