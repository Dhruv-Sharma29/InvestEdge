# Runbook — the steps that need a key, an image build or a server

Everything in [start.md](start.md) runs locally with no API keys. The steps
below need a credential, a Docker image build or a VM. Keys go in
`backend/.env` (copy `backend/.env.example`), which is git-ignored. Never
commit it, and never paste a key into an issue or a chat.

Prerequisites: start.md steps 1 and 3 (setup done, database up).

---

## 1. Real prices — Twelve Data

Set `TWELVEDATA_API_KEY` in `backend/.env` and restart the server. The badge
changes from simulated to live, and `/api/v1/health` reports
`"provider": "twelvedata"`.

The free plan prices US listings only and allows 8 requests a minute. A
portfolio with more than 8 new symbols fills in over a couple of minutes,
with a message saying so. Bars are cached in Postgres, so later loads fetch
only new days ([docs/04-database-schema.md](docs/04-database-schema.md#market-data-cache)).

## 2. Headlines — NewsAPI

Set `NEWSAPI_KEY`. The free developer plan answers only requests from
localhost, so news stays empty on a deployed server even with a key.

## 3. Ask InvestEdge, and its evaluation — Gemini

Set `GEMINI_API_KEY` (free, from Google AI Studio). On the free tier Google
may use what is sent to improve its products; the Ask page says so.

```bash
npm --prefix backend run eval:ask
```

Asks the demo book 8 fixed questions, spaced 13 s apart (about 2 minutes).
Exit 0 means all passed; 1 means an answer cited a number the engine didn't
produce, missed the figure asked about, recommended a trade, or presented the
simulation as a prediction; 3 means the model was unavailable for some.
Last recorded: 8/8 on 2026-12-08 with `gemini-3.5-flash-lite`. Record the date
and model in [docs/06-evaluation.md](docs/06-evaluation.md) when you re-run it.

## 4. Re-record the walkthrough

With the app running:

```bash
npm --prefix backend run demo:walkthrough                # against http://localhost:5055
npm --prefix backend run demo:walkthrough -- https://... # or another address
```

Drives your installed Google Chrome through the whole workflow, writes
`docs/walkthrough/NN-*.png`, `walkthrough.webm` (git-ignored) and the README's
`screenshots/*.png`. It starts a guest session, which it deletes by signing
out, and signs up a throwaway account that it deletes at the end, also when a
step fails.
Last recorded 2026-12-13 with live Twelve Data prices and Gemini, about
2 minutes. Update the figures quoted in [docs/walkthrough.md](docs/walkthrough.md)
after a re-run; they change with the prices.

## 5. Regenerate the demo datasets

```bash
npm --prefix backend run demo:datasets
```

Rewrites `docs/demo-data/*.csv`. Each trade is priced at that day's close
from the provider in use (Twelve Data with a key, otherwise the simulation),
and it refuses to write a book whose cash would go negative. Run
`npm --prefix backend test` afterwards: `demo-data.test.ts` checks they still
import.

## 6. Build the production image locally

```bash
docker build -t investedge .
```

Runs the engine tests inside the build, then installs Chromium for the
one-click PDF. Expect about 1.4 GB (357 MB to 1.39 GB measured on arm64,
2026-12-11). CI builds the same image on every push.

## 7. Deploy

[docs/07-deployment.md](docs/07-deployment.md) covers a free Google Cloud
e2-micro VM end to end: the VM, a domain, swap, Docker, `.env`, one
`docker compose -f compose.prod.yml up -d --build`, nightly backups, an
uptime monitor and updates. Set a billing budget alert before creating the VM.

## 8. Rotate a key

If a key has been exposed (pasted somewhere, committed, shared), revoke it at
the provider, create a new one, update `backend/.env` (or the server's `.env`)
and restart. Removing it from a file does not un-expose it.

---

## Not in this runbook

- Indian listings: out of scope (needs a paid data plan or another provider).
- Setting up the backup bucket: a one-time step, described in
  [docs/07-deployment.md](docs/07-deployment.md#6-backups-off-the-vm).
