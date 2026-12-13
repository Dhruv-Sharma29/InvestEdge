# 09 — Risks and failure modes

Two kinds of risk: **correctness risks**, where the app runs but a number
misleads someone, and **operational risks**, where it stops running or loses
data. The first kind matters more, because a wrong number looks exactly like a
right one.

Each entry gives how likely it is, how it would be noticed, and what limits it.

## Correctness risks

### R1: A convention a reader doesn't expect *(medium likelihood, high impact)*

The engine and the Python reference implement the same written definitions,
so they agree even where a definition differs from what a reader assumes:
Sharpe with a risk-free rate of 0, fees counted in lot cost, the close used as
the fill price for returns, a missing bar carried forward.

**Detection:** none automatic; this is a judgment about definitions.
**Mitigation:** every convention is in
[02](02-engine-contract.md#methodology), the risk-free rate is
shown in the UI, and the report prints a one-line definition beside each risk
figure.

### R2: Missing corporate actions *(high likelihood over time, high impact)*

Stock splits are not handled. After a split, the closes drop but the recorded
quantity doesn't change, which shows as a large loss. Dividends must be
entered by hand, so a ledger without them understates the return.

**Detection:** a sudden drop of 50% or more in one holding on one day.
**Mitigation:** stated in the README's limitations. Handling splits needs a
split feed (not on Twelve Data's free plan) or manual split records.

### R3: Short or unrepresentative history *(high likelihood, medium impact)*

Risk figures from a few weeks of returns are noisy. The lab assumes the last
year of returns is representative, which is false in a regime change.

**Mitigation:** the lab refuses to run on fewer than 20 days of returns. MWR is
annualized only when the history covers a year. The lab and Monte Carlo are
labeled hypothetical everywhere, and Ask InvestEdge is told never to present
a simulation as a prediction.

### R4: Leading gaps and IPOs *(low likelihood, medium impact)*

Before a symbol's first known close, the engine uses that first close. For a
stock that listed in the middle of the window, this invents flat prices before
the listing.

**Mitigation:** documented in the contract's data handling table. A ledger only
reaches that case if it holds the stock before it existed.

### R5: A plausible explanation built from the right numbers *(medium likelihood, medium impact)*

Ask InvestEdge's number check catches figures that aren't in the engine
output. It can't catch a wrong explanation that uses the right figures, such
as calling a high beta "low risk".

**Detection:** the 8-question evaluation fails on unverified numbers, missing
figures, trade recommendations and simulations presented as predictions. It
doesn't grade reasoning.
**Mitigation:** answers are short (under 150 words), every unverified number is
flagged under the answer as unverified, and the page says the answers come from
Google Gemini.

### R6: Simulated prices mistaken for real ones *(low likelihood, high impact)*

With no Twelve Data key, the app uses a deterministic simulated market.

**Mitigation:** demo and live modes are labeled in the UI, `/health` reports
the provider, and in live mode the app never falls back to simulated prices: a
failed refresh serves the cached real bars with a warning, and no cache is an
error.

## Operational risks

### R7: Market data quota *(certain on the free plan)*

Twelve Data's free plan allows 8 requests a minute and 800 a day, and prices
US listings only.

**Mitigation:** a Postgres cache that tops up only new bars, a per-minute
budget, and a message when a portfolio with many new symbols fills in over a
couple of minutes. Indian listings need a paid plan or another provider behind
the same interface ([PLAN.md](../PLAN.md#open-decisions)).

### R8: Data loss on the VM *(low likelihood, high impact)*

Nightly backups are kept 14 days, but on the same VM.

**Mitigation:** [07](07-deployment.md) tells the owner to download a
backup now and then. Deleting the `pgdata` volume (`docker compose down -v`)
deletes every account; the deployment guide warns about it.

### R9: Memory on a 1 GB VM *(medium likelihood, medium impact)*

The stack idles at about 110 MB, but the lab's Monte Carlo, several engine
runs at once and a report PDF (headless Chrome, about 160 MB more while it
renders) take more.

**Mitigation:** container memory limits (Postgres 256 MB, app 512 MB, Caddy
64 MB), one PDF render at a time with a 20-second limit, rate limits on the
lab, Ask InvestEdge and the PDF, and 1 GB of swap for the first image build.

### R10: Running more than one instance *(low likelihood, medium impact)*

Rate limits are per process, and every instance would run the alert timer.

**Mitigation:** the deployment runs one instance. Alert firings stay single
because each check locks its rule row; only the engine work repeats. The code
marks both places to change ([01](01-architecture.md#design-decisions)).

### R11: Provider terms *(open)*

Showing Twelve Data prices on a public deployment may need a check of its
terms. The demo mode avoids the question ([PLAN.md](../PLAN.md#open-decisions)).

## Claim hygiene

Say:
- "Every metric matches an independent Python implementation: 444 values to a
  relative tolerance of 1e-9 on a frozen fixture with fees, deposits, a
  withdrawal and dividends."
- "Every portfolio on the efficient frontier is shown optimal from its KKT
  conditions, and the Monte Carlo is replayed draw for draw."
- "Ask InvestEdge's answers are checked number by number against the engine
  output; 8/8 fixed questions passed on 2026-12-08."

Don't say:
- "Accurate to the cent against my broker." The engine follows its own
  written conventions, which may differ from a broker's.
- "It predicts returns" or "the optimizer finds the best portfolio." The lab
  describes the last year of returns and is labeled hypothetical.
- "The AI never makes mistakes." It never states a number the engine didn't
  produce, which is narrower.
- "Production-ready at scale." One instance, in-memory rate limits.

## The question to have a real answer for

> "How do you know the numbers are right?"

Two ways, and they cover different mistakes. Unit tests with hand-worked
values catch errors in small cases. A second implementation in Python, written
from the definitions document rather than from the C++, catches errors that
only show up with many days, several symbols, fees, dividends and a withdrawal
together; the two agree on 444 values to 1e-9. For the optimizer, agreement
isn't the right test, because two solvers can stop at slightly different
points, so the reference checks optimality itself. The follow-up worth
volunteering: two implementations of the same definition can share a wrong
definition, which is why every convention is written down and shown next to
its number, so a reader can disagree with it (R1).

## Limitations, in one list

- Daily closes only; "live" in the demo is a simulated tick on the latest bar.
- No stock splits; dividends entered by hand.
- US listings only on the free data plan; sectors only for the built-in list.
- Long-only lab; the frontier's best Sharpe point is the best of 15, not the
  exact tangency portfolio.
- No commas inside CSV fields in the engine input.
- No email verification, password reset or second factor
  ([05](05-security.md#known-gaps)).
- Not investment advice. Built for learning portfolio math and full-stack
  design.
