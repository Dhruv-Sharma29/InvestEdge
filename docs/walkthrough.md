# Walkthrough: the full workflow

Register → import → analyze → benchmark → simulate → ask a question → export,
on the importable [balanced demo portfolio](demo-data/README.md). The
screenshots were taken on 2026-12-08 with live Twelve Data prices and the
Ask InvestEdge on Gemini's free tier, so your numbers will differ.

The whole run is scripted and repeatable. With the app running:

```bash
npm --prefix backend run demo:walkthrough
```

It drives your installed Google Chrome, adds captions, writes these
screenshots and a one-minute `docs/walkthrough/walkthrough.webm` (kept out of
git), and signs up a throwaway account that it deletes at the end.

## 0. The public demo

![Demo](walkthrough/01-demo.png)

No account needed: a sample book analyzed by the C++ engine. The badge says
whether prices are live or simulated.

## 1–2. Register and import a broker CSV

![Import preview](walkthrough/02-import-preview.png)

Sign up with an email and password, create a portfolio (its base currency is
fixed at creation), and import `balanced-us.csv`. Nothing is saved until the
preview has run: every row is validated, duplicates of existing transactions
are skipped, and the commit is all or nothing. Importing
[`import-with-errors.csv`](demo-data/import-with-errors.csv) afterwards shows the
other outcomes: 2 duplicates, 1 new row and 4 rows with field errors.

## 3. Analyze

![Overview](walkthrough/03-overview.png)

The engine replays the ledger day by day: FIFO cost basis, realized and
unrealized P&L, fees, and two returns. Time-weighted (13.70%) measures the
picks and ignores when money went in. Money-weighted (13.69% a year) counts the
timing of the monthly deposits too. Here they're close; they move apart when
large deposits land just before a rise or a fall.

## 4. Benchmark and risk

![Benchmark](walkthrough/04-benchmark.png)

The time-weighted return against the S&P 500 (SPY), with beta, alpha,
correlation, tracking error and information ratio over the full history.

![Risk](walkthrough/05-risk.png)

Volatility, Sharpe, Sortino, maximum drawdown, one-day VaR and Expected
Shortfall, and each holding's share of the risk next to its share of the money.

## 5. Simulate

![Efficient frontier](walkthrough/06-frontier.png)

The lab works from the current holdings' past daily returns: a long-only
efficient frontier under a per-holding cap, with the current mix, the
minimum-variance mix and the best Sharpe mix marked, and a bootstrap Monte
Carlo of the current mix.

![Stress tests](walkthrough/07-stress.png)

The worst 1, 5 and 21-day runs in the history, then hypothetical shocks: here a
30% market fall moved through each holding's beta, and a 25% fall in each
sector in turn. All of it is labeled hypothetical.

## 6. Ask InvestEdge

![Ask InvestEdge](walkthrough/08-ask.png)

The question goes to Gemini with a fact sheet built from this portfolio's
engine output. Ask InvestEdge explains those numbers and doesn't calculate,
predict or recommend. Every number in the answer is checked against the fact
sheet, and the line under the answer says how many matched.

## 7. Export, and delete the account

![Export](walkthrough/09-export.png)

The ledger downloads as CSV (the same columns the importer reads), and "Download
all my data" gives every portfolio, transaction and saved snapshot as one JSON
file. Deleting the account asks for the password again and removes everything
under it.
