# 11 — Implementation notes: where the code departs from the plan, and why

[PLAN.md](../PLAN.md) is the plan. This doc records every place where building
the system changed it, every bug an automated check found, and the doc text
that turned out wrong. Each entry names its evidence.

## Changes to the plan

### 1. The engine input stayed CSV sections

Phase 4 considered moving the engine's input to JSON. It stayed CSV: the
sections are the documented, versioned contract, and a JSON parser would be
the engine's first dependency. The cost is that fields can't contain commas,
so `analytics.ts` strips them from security names
([01](01-architecture.md#design-decisions), decision 2).

### 2. Ask InvestEdge sends one request, not a tool loop

A tool-calling loop would spend two to four of Gemini's free daily requests
per question. The server builds a fact sheet from the engine output instead,
sends it with the question, and checks every number in the answer
(`backend/src/ask.ts`, header comment).

### 3. The PDF went from print-only to a server route as well (2026-12-11)

Module 8 first shipped the PDF through the browser's print dialog, and the
plan said so: no PDF library or headless browser on the server. The one-click
Download PDF added later renders the same Report view in headless Chrome
(`backend/src/pdf.ts`). Save as PDF stays as the fallback. The cost, measured
on arm64: the image grew from 357 MB to 1.39 GB.

### 4. The app's memory limit rose from 320 MB to 512 MB

A PDF render took the container from about 110 MB to about 270 MB, measured
in the container. Three renders at once would have passed the old limit, so
renders run one at a time and `compose.prod.yml` gives the app 512 MB.

### 5. Alert thresholds are floating point, not `NUMERIC`

Money in the ledger is `NUMERIC`. Alert thresholds and measured values are
`DOUBLE PRECISION` because they are compared with engine output, which is
already floating point, and never added up as money
([04](04-database-schema.md#alert_events)).

### 6. The tooling migration didn't happen

Tailwind, TanStack Query, CMake and GoogleTest were listed as an incremental
migration. None paid for itself at this size, and the plan's own rule was to
migrate only where it does ([PLAN.md](../PLAN.md#open-decisions)).

## Bugs the checks found (each reproduced, then fixed)

### 7. Rolling volatility lost precision

The first version kept a running sum of squares over the 20-day window. A
unit test with hand-worked values caught it drifting. The engine now uses
Welford's update, still O(1) per day.

### 8. A body over 1 MB returned 500

Express's body-size error fell through to the generic handler. The security
suite found it; it is now 413 (`security.test.ts`, "a body over 1 MB is 413,
and error bodies never carry a stack trace").

### 9. A month-13 date crashed the report period check

`?from=2026-13-01` made the date check throw, which returned 500. It now
returns 400 with a field error, and `report-pdf.test.ts` tries it along with
February 30 and other near-dates.

### 10. Snapshots and live analytics disagreed on one key

When analytics responses gained `inputSha256`, the existing snapshot test,
which compares a saved report's keys with live analytics, failed. The saved
report now carries the snapshot's stored hash, so both name the same input
(`snapshots.test.ts`).

### 11. The layout was 570 px wide on a 375 px phone

Found by checking the UI at phone width in a browser, not by a test: flex
children kept their content's minimum width. `min-width: 0` on the main
column and the side navigation fixed it. No automated test covers layout
width.

## Checking the checks

### 12. The alert lock was removed once to see the test fail

With `FOR UPDATE` taken out of the alert check, "concurrent checks log a new
firing once" fails. With it restored, the test passes. That's the evidence
the test exercises the lock, not just the happy path.

## Corrections to the docs

### 13. The schema doc lacked the alerts tables

`004_analytics_snapshots.sql` was the last migration documented until
2026-12-11; `005_alerts.sql` is now in [04](04-database-schema.md).

### 14. Old counts in PLAN.md

PLAN.md records counts as they were when each phase closed: "14/14 metrics"
in Phase 0, "21/21" in Phase 2. They are history, not the current state.
Current numbers are in [06](06-evaluation.md).

## Stale text in the code

### 15. Comments that named old doc paths

`backend/src/ask.ts` and `deploy/backup.sh` pointed at `engine-contract.md`
and `docs/deployment.md`. Both now point at the numbered files (comment-only
change, 2026-12-13). A search for comments naming old limits or the
print-only PDF found none; a full comment audit hasn't been done.

## Found while adding splits (2026-12-13)

### 16. The price cache would have mixed two scales

Twelve Data's daily closes are split-adjusted, so after a split it rescales
the whole history. The cache only fetched bars from its last stored date, so
it would have kept the old-scale bars and appended new-scale ones: a cliff on
the split date whether or not the user entered the split. The top-up now
starts one settled bar earlier, and if that close came back different the
series is refetched whole (`market.test.ts`, "a split rescales the history").

### 17. The import error sample used `SPLIT` as its invalid type

`docs/demo-data/import-with-errors.csv` showed an unknown type with a `SPLIT`
row, which became valid. `demo-data.test.ts` failed on it; the row is now
`TRANSFER`.

## Deferred, not dropped

- A second factor at sign-in.

## Dropped (2026-12-13)

A portfolio project, so these are out of scope ([08](08-roadmap.md#out-of-scope-decided-2026-12-13)):

- Indian listings.
- More than one app instance.
