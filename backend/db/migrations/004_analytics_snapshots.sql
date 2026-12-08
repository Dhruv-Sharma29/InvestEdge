-- Phase 4: saved analytics, reproducible later. The exact engine input is kept (prices included),
-- so a snapshot can be re-run and compared with what was saved, even after prices change.
CREATE TABLE analytics_snapshots (
  id             BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  portfolio_id   BIGINT NOT NULL REFERENCES portfolios (id) ON DELETE CASCADE,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  note           TEXT CHECK (length(note) <= 200),
  contract       TEXT NOT NULL,   -- engine contract version of the input and output
  engine_version TEXT NOT NULL,
  input_sha256   TEXT NOT NULL,   -- of the uncompressed input
  input          BYTEA NOT NULL,  -- gzip of the engine input
  report         JSONB NOT NULL,  -- the engine's output
  context        JSONB NOT NULL   -- what the API added: source, baseCurrency, fx, labels, warning
);
CREATE INDEX analytics_snapshots_portfolio_idx ON analytics_snapshots (portfolio_id, created_at DESC);
