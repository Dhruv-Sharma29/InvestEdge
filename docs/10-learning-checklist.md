# 10 — Learning checklist

Ordered by the phase that forces each skill. "Done when" points at something
in this repo that you can open and explain.

## Phases 0 and 4 — The engine and its checks

| Skill | Why | Done when |
|---|---|---|
| FIFO lot matching | Cost basis and realized P&L depend on which lots a sell consumes | You can trace `fifoMatchesOldestLotsFirst` in `engine/tests/test_engine.cpp` by hand (350 realized) |
| Time-weighted vs money-weighted return | A deposit must never count as a gain, but the investor's timing should show somewhere | You can explain the `r1`/`r2` split in [02](02-engine-contract.md#methodology) and why `bigDepositIsNotAGain` exists |
| Sample statistics and annualization | Volatility, Sharpe and Sortino all scale by √252 with specific denominators | You can say why `annVol` uses n − 1 and Sortino's downside uses n |
| Historical VaR and Expected Shortfall | Index choice on a sorted array decides the number | You can derive `⌊0.05·(n−1)⌋` for a 252-day history |
| Numerically stable rolling statistics | A running sum of squares lost precision; Welford's update doesn't | You can explain the failure the unit test caught ([11](11-implementation-notes.md)) |
| Independent reference implementations | Two codebases agreeing on a written definition is evidence; one codebase agreeing with itself isn't | `engine/tests/reference_check.py` reads as a translation of [02](02-engine-contract.md), not of the C++ |
| Versioned contracts | Producer and consumer must refuse to misread each other | `output_shape.txt`, `CONTRACT_VERSION`, and `contract.test.ts` |

## Phases 1–3 — The API and data

| Skill | Why | Done when |
|---|---|---|
| Password hashing and server-side sessions | A database leak must not leak passwords or live sessions | You can explain the `scrypt$N$r$p$salt$hash` format and why only the token's SHA-256 is stored ([04](04-database-schema.md)) |
| CSRF with cookie sessions | Cookies are sent cross-site; JSON-only writes and an Origin check stop forged writes | [05](05-security.md#csrf) and the two CSRF tests in `api.test.ts` |
| Exact decimal money | Floating point can't store 0.1 | `NUMERIC` columns and `decimals are stored and returned exactly` |
| Invariants that depend on row order | "Never sell more than you hold" can't be a constraint | The window-function check under `FOR UPDATE`, and the oversell test that tries to move a buy after its sell |
| Caching an external API under a quota | 8 requests a minute must serve many portfolios | `market.test.ts`: fetch once, top up only new bars, fall back with a warning |
| Currency conversion by date | A rupee investor's return includes the dollar's move | `analytics.ts` header comment and the rupee-portfolio test |

## Phase 5 — The lab

| Skill | Why | Done when |
|---|---|---|
| Mean-variance optimization with constraints | Long-only with a cap is a projection problem, not a closed form | You can explain projected gradient onto the capped simplex ([02](02-engine-contract.md#portfolio-lab)) |
| KKT conditions as a test | Two optimizers can stop at slightly different points; optimality is checkable | The reference's gradient check for each frontier point |
| Seeded simulation | A Monte Carlo you can't replay can't be tested | SplitMix64 in both implementations, replayed draw for draw |

## Phases 6–8 — AI, security, delivery

| Skill | Why | Done when |
|---|---|---|
| Grounding an LLM in computed facts | The model explains; it must not calculate | `ask.ts` builds the fact sheet and checks every number in the answer |
| Evaluating an LLM feature | "It looked fine" isn't a result | `npm --prefix backend run eval:ask` and what it fails on |
| Rate limiting and abuse cases | Free-tier quotas and a 1 GB VM | The rate-limit table in [03](03-api-specification.md) and `security.test.ts` |
| Browser end-to-end testing | The UI is where the pieces meet | `backend/e2e/ui.test.ts` (9 tests) |
| Small-VM deployment | Memory limits, HTTPS, backups, health checks | [07](07-deployment.md) and the memory table in it |

## Interview talking points, mapped to what was built

| Point | Evidence |
|---|---|
| "Every metric is checked against a second implementation written from the definitions, 444 values to 1e-9." | `make -C engine check`; [06](06-evaluation.md) |
| "For the optimizer I didn't compare outputs; I checked optimality from the KKT conditions." | Reference check, lab section |
| "A deposit can't look like a gain, and a big deposit can't swamp a small base." | The daily-return definition in [02](02-engine-contract.md#methodology); `bigDepositIsNotAGain` |
| "Node never computes a number shown to a user; alerts and the AI read engine output." | [01](01-architecture.md#design-decisions), decision 3 |
| "The AI answers in one request from a fact sheet, and every number it says is checked." | `ask.ts`; `ask.test.ts`; [01](01-architecture.md#design-decisions), decision 4 |
| "I removed the row lock to prove the concurrency test fails without it." | `alerts.test.ts`, "concurrent checks log a new firing once"; [11](11-implementation-notes.md) |
| "The PDF is the same page the user sees, printed by headless Chrome, so they can't drift." | `backend/src/pdf.ts`; [01](01-architecture.md#design-decisions), decision 7 |
| "What it doesn't do: automatic splits and dividends, broker-statement matching, scale." | [09](09-risks.md) |
