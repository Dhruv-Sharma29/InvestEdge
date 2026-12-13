# InvestEdge — Documentation

A portfolio analytics app. A C++ engine replays a ledger of trades and cash
events day by day to compute cost basis, returns and risk, and every metric is
checked against an independent Python implementation: 444 values to a
relative tolerance of 1e-9.

These docs are the plan and the design record. Read them in order the first
time and use them as reference afterwards.

## Reading order

| # | Doc | What it settles |
|---|---|---|
| 00 | [Charter](00-charter.md) | Problem, who it's for, scope in and out, success criteria and which are met |
| 01 | [Architecture](01-architecture.md) | Components, how an analysis runs, request handling, repo layout, eight design decisions |
| 02 | [Engine contract](02-engine-contract.md) | Engine input and output, versioning, and the definition of every metric |
| 03 | [API specification](03-api-specification.md) | Every route, its errors and its rate limits |
| 04 | [Database schema](04-database-schema.md) | Every table, constraint and index, and why |
| 05 | [Security](05-security.md) | Threats, the control for each, the test that checks it, known gaps |
| 06 | [Evaluation](06-evaluation.md) | Every result with its command and date, what each test covers, what isn't measured |
| 07 | [Deployment](07-deployment.md) | A free Google Cloud VM: setup, monitoring, backups, memory budget |
| 08 | [Roadmap](08-roadmap.md) | How each phase closed and on what evidence, what's next and in what order |
| 09 | [Risks](09-risks.md) | Correctness and operational risks, claim hygiene, "how do you know the numbers are right?" |
| 10 | [Learning checklist](10-learning-checklist.md) | Skills per phase and interview talking points mapped to the code |
| 11 | [Implementation notes](11-implementation-notes.md) | Where the code departs from the plan, the bugs the checks found, doc corrections |

Outside `docs/`: [start.md](../start.md) (run it locally, no API keys),
[RUNBOOK.md](../RUNBOOK.md) (the steps that need a key, Docker or a server),
[PLAN.md](../PLAN.md) (the original plan, item by item).

Guides: the [walkthrough](walkthrough.md) of the full workflow with
screenshots, the [demo datasets](demo-data/README.md) to import, and the
[sample book](../backend/data/README.md) behind the public demo.

## The one-paragraph version

Portfolio apps show a return without saying how it was measured. This
project starts from the other end: **a number is only done when an
independent implementation agrees with it.** That forces three things most
dashboards skip. First, all arithmetic lives in one place, a C++ engine that
is a pure function from CSV to JSON, so a separate Python reference can
recompute every value from the written definitions. Second, the optimizer
isn't compared output to output, since two solvers can stop at slightly
different points; each frontier portfolio is proven optimal from its KKT
conditions instead. Third, everything around the engine either decides who
may see what or explains its output without changing it: alerts and the
report read engine numbers, and Ask InvestEdge has every number it says
checked against them.

## Status

**As of 2026-12-13, every planned phase (0 to 8) is done**, along with
alerts, reports with a period choice and a one-click PDF, and a dark theme.
Last runs: 444/444 reference checks, backend 117/117, browser 11/11
(2026-12-13), Ask evaluation 8/8 (2026-12-08), CI green on both jobs
(2026-12-13). Stock splits, email confirmation, password reset and off-VM
backups added 2026-12-13. Not yet run for real: a recorded VM deployment and
the backup bucket. Out of scope: Indian listings, more than one instance. See
[08](08-roadmap.md) for what's next and [11](11-implementation-notes.md) for
six plan changes, five bugs the checks found and the doc corrections.

## Conventions used in these docs

- Commands run from the repository root unless a path says otherwise.
- Every number names the command or file it comes from and the date it was
  last run. If a number in a doc disagrees with the command's output, the
  output wins.
- Anything marked **[verify]** is a claim not confirmed by a recorded run.
  Confirm it before relying on it.
- "Engine output" means the JSON described in [02](02-engine-contract.md).
  The API adds context fields to it but never changes a computed number.
- Formula conventions are written once, in [02](02-engine-contract.md). Other
  docs quote them and don't redefine them.
