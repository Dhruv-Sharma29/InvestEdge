# 08 — Roadmap

[PLAN.md](../PLAN.md) is the original plan, item by item. This doc records how
each phase closed, with its evidence, and what is left. Status as of
2026-12-13.

## Phases

| Phase | What closing it meant | State | Evidence |
|---|---|---|---|
| 0 Stabilize | Benchmark metrics, an independent reference, CI, written methodology | **Done** | `make -C engine check`; [02](02-engine-contract.md#methodology); `.github/workflows/ci.yml` |
| 1 Backend and database | Accounts, sessions, ownership on every query, migrations, integration tests on a real database | **Done** | `api.test.ts`, `security.test.ts` (ownership on every portfolio route) |
| 2 Portfolio management | Ledger with exact money, CSV import and export, cash ledger, MWR validated | **Done** | `transactions.test.ts` (23 tests); MWR in the reference check |
| 3 Market data | One provider interface, cached live prices, no silent simulated prices, base currencies | **Done** | `market.test.ts` (cache, budget, stale fallback, pence conversion) |
| 4 Quantitative analytics | Versioned contract, snapshots that verify | **Done** | `shape_check.py`; `contract.test.ts`; `snapshots.test.ts` (tampering caught) |
| 5 Portfolio lab | Frontier, Monte Carlo, stress tests, each independently checked | **Done** | KKT checks and the draw-for-draw Monte Carlo replay in the reference check |
| 6 AI and news | Answers that cite only engine numbers; ranked, attributed news | **Done** | `ask.test.ts`; `eval:ask` 8/8 (2026-12-08); `news.test.ts` |
| 7 Security and deployment | Rate limits, security tests, production image, backups, e2e in CI | **Done** | `security.test.ts`; CI `image` job; [07](07-deployment.md); `backend/e2e/ui.test.ts` |
| 8 Demonstration | Demo datasets, a recorded walkthrough, the workflow documented | **Done** | `demo-data.test.ts`; [walkthrough.md](walkthrough.md) |
| Module 7 Alerts | Edge-triggered rules, single firing under concurrency | **Done** | `alerts.test.ts`, including the test that fails without the row lock |
| Module 8 Reporting | Printable report, period choice, one-click PDF, reproducible | **Done** | e2e report and PDF tests; `report-pdf.test.ts`; `inputSha256` matches snapshots |
| Dark mode | A validated dark palette; print stays light | **Done** | e2e dark-theme test |
| Stock splits | `SPLIT` transactions, contract 1.2, a cache that survives a split | **Done** | `splitsRestateEarlierTrades`; the split fixture leaves all 444 reference values unchanged; `transactions.test.ts`, `market.test.ts` |

## Next, in order of what it would buy

1. ~~**Stock splits.**~~ Done 2026-12-13: `SPLIT` transactions entered by
   hand, engine contract 1.2 restating earlier trades, the reference fixture
   split without changing a number, and a price cache that refetches a
   rescaled series ([09](09-risks.md#r2-missing-corporate-actions-medium-likelihood-high-impact)).
2. ~~**Refresh the walkthrough.**~~ Done 2026-12-13: re-recorded with live
   prices, with new steps for alerts, the report period and Download PDF, and
   the dark theme ([walkthrough.md](walkthrough.md)).
3. **Backups off the VM.** Today they stay on the machine they protect
   ([05](05-security.md#known-gaps)).
4. **Password reset and email verification.** Needs an email provider.
5. **Indian listings.** A paid Twelve Data plan or a second provider behind
   the same interface ([PLAN.md](../PLAN.md#open-decisions)).
6. **More than one instance.** Rate limits to Postgres, one elected alert
   runner. Only worth it if the single VM runs out.

## Cut line

Item 3 matters for trusting the data; item 1, now done, was the one that
mattered for trusting the numbers. Items 4–6 are extensions. The project's
claim, that every number follows a written definition and an independent
check agrees with it, doesn't depend on them.
