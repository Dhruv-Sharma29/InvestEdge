# Demo portfolios to import

**Fictional portfolios, not anyone's real trades.** Each fills its trades at
that day's real close (Twelve Data, generated on 2026-12-08), so an import shows
no gain from an off-market price. Create a portfolio with the base currency
listed, then use Transactions → Import CSV.

| File | Base currency | What it shows |
|---|---|---|
| [`balanced-us.csv`](balanced-us.csv) | USD | Five sectors, a monthly saving plan, a rebalancing sell and an account fee. Time- and money-weighted returns differ because of the deposits' timing. |
| [`concentrated-tech.csv`](concentrated-tech.csv) | USD | Most of the money in NVIDIA, Apple and Microsoft, about half of it in NVIDIA. High volatility, risk shares well above the weights, and a frontier that shows what spreading out would change. |
| [`us-stocks-in-inr.csv`](us-stocks-in-inr.csv) | INR | Dollar stocks in a rupee portfolio: prices, fees and holdings converted at each day's USD/INR rate. Quarterly deposits and one withdrawal. |
| [`import-with-errors.csv`](import-with-errors.csv) | USD | Import it after `balanced-us.csv`: 2 rows are duplicates, 1 is new, and 4 have a field error each (date, type, quantity, price). |

The files are written by `backend/scripts/demo-datasets.ts`, which refuses a
book whose cash would go negative. Regenerate with the provider in use:

```bash
npm --prefix backend run demo:datasets                          # live closes (TWELVEDATA_API_KEY in backend/.env)
TWELVEDATA_API_KEY= npm --prefix backend run demo:datasets      # the simulated market
```

With the simulated market the live-price files fill at prices the simulation
never had, so regenerate them for that mode. `backend/tests/demo-data.test.ts`
checks that every file still imports and analyzes.
