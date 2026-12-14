# Walkthrough: the full workflow

The first screen and a guest session, then register → import → analyze → benchmark → simulate → ask a question → alerts →
report → export,
on the importable [balanced demo portfolio](demo-data/README.md). The
screenshots were taken on 2026-12-13 with live Twelve Data prices (closes to
2026-12-11) and Ask InvestEdge on Gemini's free tier, so your numbers will
differ.

The whole run is scripted and repeatable. With the app running:

```bash
npm --prefix backend run demo:walkthrough
```

It drives your installed Google Chrome, adds captions, writes these
screenshots and a one-minute `docs/walkthrough/walkthrough.webm` (kept out of
git), and signs up a throwaway account that it deletes at the end. The guest it
starts is deleted when it signs out.

## 0. The first screen, and a guest session

![Welcome](walkthrough/01-welcome.png)

Three ways in: sign in, create an account, or continue as a guest. The
read-only demo is a link below.

![Guest session](walkthrough/02-guest.png)

**Continue as guest** makes a private account holding a copy of the sample
portfolio, analyzed by the C++ engine, with nothing to fill in. The guest can
add, edit and delete transactions like any account; it is deleted at sign-out
or after 24 hours, and the sidebar says so. The badge says whether prices are
live or simulated.

## 1–2. Register and import a broker CSV

![Import preview](walkthrough/03-import-preview.png)

Sign up with an email and password (a banner asks you to confirm the email
until you open the link; here the email was only logged, so it stays), create a portfolio (its base currency is
fixed at creation), and import `balanced-us.csv`. Nothing is saved until the
preview has run: every row is validated, duplicates of existing transactions
are skipped, and the commit is all or nothing. Importing
[`import-with-errors.csv`](demo-data/import-with-errors.csv) afterwards shows the
other outcomes: 2 duplicates, 1 new row and 4 rows with field errors.

## 3. Analyze

![Overview](walkthrough/04-overview.png)

The engine replays the ledger day by day: FIFO cost basis, realized and
unrealized P&L, fees, and two returns. Time-weighted (9.84%) measures the
picks and ignores when money went in. Money-weighted (8.39% a year) counts the
timing of the monthly deposits too, so the two differ whenever money arrives
before a rise or a fall.

## 4. Benchmark and risk

![Benchmark](walkthrough/05-benchmark.png)

The time-weighted return against the S&P 500 (SPY), with beta, alpha,
correlation, tracking error and information ratio over the full history.

![Risk](walkthrough/06-risk.png)

Volatility, Sharpe, Sortino, maximum drawdown, one-day VaR and Expected
Shortfall, and each holding's share of the risk next to its share of the money.

## 5. Simulate

![Efficient frontier](walkthrough/07-frontier.png)

The lab works from the current holdings' past daily returns: a long-only
efficient frontier under a per-holding cap, with the current mix, the
minimum-variance mix and the best Sharpe mix marked, and a bootstrap Monte
Carlo of the current mix.

![Stress tests](walkthrough/08-stress.png)

The worst 1, 5 and 21-day runs in the history, then hypothetical shocks: here a
30% market fall moved through each holding's beta, and a 25% fall in each
sector in turn. All of it is labeled hypothetical.

## 6. Ask InvestEdge

![Ask InvestEdge](walkthrough/09-ask.png)

The question goes to Gemini with a fact sheet built from this portfolio's
engine output. Ask InvestEdge explains those numbers and doesn't calculate,
predict or recommend. Every number in the answer is checked against the fact
sheet, and the line under the answer says how many matched (here, all 3).

## 7. Alerts

![Alerts](walkthrough/10-alerts.png)

Two rules: one holding above 15% of the portfolio, and a fall of more than 20%
from the peak. Each is checked the moment it is added, then hourly and on
**Check now**. The first already holds (AAPL is 20.2%), so it shows as firing
and is logged under History once; it logs again only after it clears and
holds again. The drawdown rule is OK at 8.1%.

## 8. Report

![Report](walkthrough/11-report.png)

The report for any period: full history, year to date, the last 12, 6 or 3
months, or a custom start. Here, year to date. The period figures (gain,
time-weighted return, realized P&L, dividends less fees, activity and charts)
cover the period, while value and holdings are as of the latest close and say
so. **Download PDF** renders this page on the server in headless Chrome;
**Save as PDF** uses the browser's print dialog. The report ends with the
engine version and the SHA-256 of the exact engine input.

## 9. Dark theme

![Dark theme](walkthrough/12-dark.png)

The theme switch at the bottom of the sidebar follows the system setting or
pins light or dark. The dark theme has its own chart colors, checked against
the dark background; printing and the PDF always use the light theme.

## 10. Export, and delete the account

![Export](walkthrough/13-export.png)

The ledger downloads as CSV (the same columns the importer reads), and "Download
all my data" gives every portfolio, transaction and saved snapshot as one JSON
file. Deleting the account asks for the password again and removes everything
under it.
