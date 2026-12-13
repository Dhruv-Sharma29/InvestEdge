# 06 — Evaluation

Every result the project claims, with the command that produces it and the
date it was last run. If a number elsewhere in the docs disagrees with the
command's output, the output wins.

## What question each part answers

| Question | Check | Result | Last run |
|---|---|---|---|
| Does each metric follow its written definition? | `make -C engine check`: an independent Python implementation on a frozen fixture | 444/444 values match to a relative tolerance of 1e-9 (21 portfolio metrics, 423 lab values) | 2026-12-13 |
| Is every lab portfolio actually optimal? | The same check, from the KKT conditions | Every frontier point passes | 2026-12-13 |
| Can the engine's output change shape by accident? | `shape_check.py` against `tests/fixtures/output_shape.txt` | 155 key paths match contract 1.2 | 2026-12-13 |
| Are small cases right by hand? | `make -C engine test` | 19/19 | 2026-12-13 |
| Does the API keep data, ownership and money rules? | `npm --prefix backend test` against real Postgres | 117/117 in 14 files | 2026-12-13 |
| Does the product work in a real browser? | `npm run test:e2e` in Google Chrome | 10/10 | 2026-12-13 |
| Does the backup script copy each dump off the VM, and say when it can't? | `deploy/backup.test.sh` with stub `docker` and `gcloud` | 4 cases pass, and fails with the upload failure exit removed; a real bucket not yet tried **[verify]** | 2026-12-13 |
| Does Ask InvestEdge stay inside the engine's numbers? | `npm --prefix backend run eval:ask` against the real model | 8/8 on `gemini-3.5-flash-lite` | 2026-12-08 |
| Does all of it pass on a clean machine? | GitHub Actions on every push | Both jobs green on `ab7d1ef` (build 56 s, image 1 min 11 s) | 2026-12-13 |

## The layers

| Layer | Command | What it proves |
|---|---|---|
| Engine unit tests | `make -C engine test` | 19 tests with expected values worked out by hand: FIFO matching, oversell, splits, fees in basis and proceeds, a big deposit isn't a gain, withdrawals, day change ignores today's buys, drawdown and rolling volatility, VaR, ES and Sortino, beta and alpha, tracking error, MWR, the lab's math, the contract version, bad input rejected |
| Independent reference | `make -C engine check` | A separate Python implementation (`engine/tests/reference_check.py`) recomputes 21 portfolio metrics and 423 lab values on a frozen fixture to a relative tolerance of 1e-9: 444 checks |
| Output shape | part of `make -C engine check` | `shape_check.py` compares the output's 155 key paths with `tests/fixtures/output_shape.txt`, so the contract can't change silently |
| API integration | `npm --prefix backend test` | 117 tests in 14 files against a real Postgres (`investedge_test`), run one file at a time |
| Type check | `npm --prefix backend run typecheck` | `tsc` over the backend (Node runs the TypeScript directly, so this is the only compile step) |
| Browser | `npm run test:e2e` | 11 tests: the built UI driven in installed Google Chrome by `playwright-core` |
| Backup script | `deploy/backup.test.sh` | `backup.sh` against stub `docker` and `gcloud`: a local dump, the upload to the bucket, a failed upload (exit 1, local copy kept), a malformed bucket refused |
| Ask InvestEdge evaluation | `npm --prefix backend run eval:ask` | 8 fixed questions to the real model; needs `GEMINI_API_KEY`, so it is not in CI |

`npm test` at the root runs the engine tests, the reference check, the backup
script test, the type check and the API tests. Everything except the Ask evaluation runs with no API
keys, against the simulated market.

## Why a second implementation

Unit tests with hand-derived values catch mistakes in small cases. They don't
catch a mistake that only appears with many days, several symbols, fees,
dividends and a withdrawal together. The Python reference is written from
[02](02-engine-contract.md#methodology), not from the C++, and
uses plain loops where the engine uses deques, heaps and Welford updates. Two
different implementations of the written definition agreeing to 1e-9 is
strong evidence both follow it.

The lab can't be checked the same way, because two optimizers can stop at
slightly different points. Instead the reference proves each frontier
portfolio optimal: at the optimum, the gradient `2Σw − λμ` is equal on every
weight strictly between 0 and the cap, no lower at 0 and no higher at the cap
(the KKT conditions). The Monte Carlo is replayed draw for draw with the
reference's own SplitMix64, and every stress result is recomputed.

## What the API tests cover

| File | Tests | Focus |
|---|---|---|
| `transactions.test.ts` | 22 | Exact decimals, per-type fields, the oversell rule under edits, deletes and back-dating, CSV preview and commit (duplicates, errors, concurrent commits, rollback), export round trip with formulas defused, cash and FX through the engine |
| `api.test.ts` | 19 | Accounts, sessions, throttling (including behind a proxy), portfolio CRUD, CSRF, error format, health, the demo |
| `security.test.ts` | 13 | A session on every private route, ownership on every portfolio route and child id, SQL as data, 413 and no stack traces, request ids, rate limits, account export and deletion |
| `snapshots.test.ts` | 10 | Saved report equals live analytics; verify re-runs the engine; the downloaded input reproduces the report with the binary; tampering is caught with the differing paths; older minors verify, other majors are reported |
| `alerts.test.ts` | 9 | Each rule kind's measurement, validation, firing on the edge and re-arming, concurrent checks logging once, export |
| `market.test.ts` | 9 | Cache fill and top-up, older history, the per-minute budget, stale fallback, unknown tickers refused, pence-quoted stocks |
| `ask.test.ts` | 8 | The number check (rounding allowed, calculated numbers flagged), one request with this portfolio only, quota and error mapping, validation |
| `lab.test.ts` | 5 | Frontier, bands and stress results; same seed, same simulation; settings validated and shock targets unable to inject engine input |
| `report-pdf.test.ts` | 2 | The period start must be a real calendar date (a month 13 is a 400, not a 500); the PDF routes check the date, the session, ownership and an empty portfolio |
| `demo-data.test.ts` | 2 | The demo datasets import and analyze; the error sample shows each kind of error |
| `news.test.ts` | 2 | Attribution, ranking and deduplication of headlines |
| `contract.test.ts` | 1 | An engine on another contract major is a 502, not a silent misread |

The market tests replace `fetch` with a scripted Twelve Data, so they test the
cache and budget logic without a network or a key.

## What the browser tests cover

1. The demo works signed out, and each view replaces the last.
2. The report names its engine input and prints to A4 pages without the app
   around it.
3. A report period goes in the URL and the heading, and the server renders
   it as a PDF.
4. The dark theme changes the colors on screen, and print stays light.
5. Sign up, create a portfolio, add and import transactions, see analytics
   (including the portfolio PDF, rendered as the signed-in user).
6. Add an alert that already holds, see it fire once, then delete it.
7. A session that ends elsewhere sends the next navigation to sign in.
8. Download all data, then delete the account from the UI; it lands on the
   welcome screen.
9. Confirm the email from its link, then reset a forgotten password from
   another.
10. The first screen offers a guest session that works like an account (a
    deposit is saved) and is deleted at sign-out.
11. No uncaught errors in the page during the whole run.

## Checking the checks

A test that can't fail proves nothing. Where a control is subtle, it was
removed once to see the test fail:

- Removing `FOR UPDATE` from the alert check makes "concurrent checks log a
  new firing once" fail. The lock is what keeps a firing single.
- The sum-of-squares rolling volatility failed a unit test on precision, which
  is why the engine uses Welford's update.
- The security suite found that a body over 1 MB returned 500. It now returns
  413.

## Continuous integration

`.github/workflows/ci.yml` runs on every push and pull request, in two jobs:

- **build:** a Postgres 17 service, then the engine tests, the reference and
  shape check, the engine build, the frontend build, the backend install,
  type check, API tests and browser tests (the runner's Google Chrome drives
  the built frontend).
- **image:** `docker build` of the production image, which also runs the
  engine tests inside the build.

## Changing a metric

1. Write the definition in [02](02-engine-contract.md) first.
2. Add a unit test with a value worked out by hand.
3. Implement it in the engine, then in `reference_check.py` from the written
   definition (without looking at the C++).
4. If the output gains a key, bump the contract minor in `engine/src/engine.hpp`
   and `backend/src/analytics.ts`, and rerun `tests/shape_check.py` with
   `--write`. A removed or renamed key is a major bump.
5. Bump `ENGINE_VERSION` in `engine/src/engine.hpp` whenever an existing number could change, so old
   snapshots explain why they differ.

## Not measured

- **Accuracy against a broker statement.** The engine is checked against its
  own written definitions, not against any broker's numbers
  ([09](09-risks.md#r1-a-convention-a-reader-doesnt-expect-medium-likelihood-high-impact)).
- **Load.** No throughput or latency test. Memory figures (about 110 MB idle,
  about 270 MB peak while making a PDF) were measured once in the container,
  not under concurrent users.
- **The quality of Ask InvestEdge's explanations.** The evaluation checks
  numbers, recommendations and prediction language, not whether the reasoning
  is right.
- **Real market data in CI.** Every automated test runs on the simulated
  market or a scripted Twelve Data.
- **A full VM deployment from this checkout.** CI builds the image; the
  deployment guide's steps are not re-run automatically **[verify]**.
