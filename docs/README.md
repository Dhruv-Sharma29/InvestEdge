# InvestEdge documentation

A portfolio analytics app. You keep a ledger of trades and cash events, a C++
engine replays it day by day to compute cost basis, returns and risk, and a
Node API with accounts and PostgreSQL serves the results to a React
dashboard. Every metric has a written definition and an independent check.

These docs are the design record. Read them in order the first time; after
that, use them as reference.

## Reading order

| Doc | What it settles |
|---|---|
| [Charter](charter.md) | The problem, who it's for, scope, non-goals, and what counts as done |
| [Architecture](architecture.md) | Components, how an analysis runs, repository layout, design decisions |
| [Engine contract](engine-contract.md) | The engine's input and output, versioning, and the definition of every metric |
| [API specification](api-specification.md) | Every route, its errors and its rate limits |
| [Database schema](database-schema.md) | Every table, constraint and index, and why |
| [Security](security.md) | Threats, the control for each, the test that checks it, and the known gaps |
| [Testing and validation](testing.md) | The test layers, the independent Python reference, CI, and how to change a metric |
| [Deployment](deployment.md) | Running it on a free Google Cloud VM, monitoring, backups, updates |
| [Plan](plan.md) | Modules, phases and their status, deferred work, open decisions |
| [Risks and limitations](risks.md) | What could make a number mislead or the service fail, and what limits it |

Guides:

- [Walkthrough](walkthrough.md): the full workflow with screenshots, from
  sign-up to account deletion.
- [Demo datasets](demo-data/README.md): portfolios to import, and a sample
  with deliberate errors.
- [Sample data](../backend/data/README.md): the fictional book behind the
  public demo.

## The one-paragraph version

Portfolio apps show a return without saying how it was measured. InvestEdge
puts the arithmetic in one place, a C++ engine that is a pure function from
CSV to JSON, and holds it to a rule: a calculation is done only when an
independent implementation agrees with it. A separate Python reference checks
444 values to 1e-9, and proves every optimized portfolio in the lab optimal
from its KKT conditions. Everything around the engine either decides who may
see what (accounts, ownership, rate limits) or explains its output without
changing it: alerts and the report read engine numbers, and Ask InvestEdge
checks every number it says against them.

## Status

Every planned phase, 0 to 8, is done, along with alerts (module 7), reports
with a period choice and a one-click PDF (module 8), and a dark theme. See [plan.md](plan.md) for the item-by-item status.

## Conventions used in these docs

- Commands run from the repository root unless a path says otherwise.
- Counts of tests and checks carry the date they were taken; the commands in
  [testing.md](testing.md) give the current numbers.
- "Engine output" means the JSON described in
  [engine-contract.md](engine-contract.md). The API adds context fields to it
  but never changes a computed number.
