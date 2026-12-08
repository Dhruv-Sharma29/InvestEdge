-- Phase 3: cache for live market data, so the free plan's 8 calls a minute and 800 a day go a
-- long way. Demo prices are computed on the fly and never stored here.

-- Instrument metadata from the provider's search, refreshed after 30 days.
CREATE TABLE instruments (
  symbol     TEXT PRIMARY KEY,
  name       TEXT NOT NULL,
  exchange   TEXT,
  currency   CHAR(3) NOT NULL,
  type       TEXT,
  country    TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- One row per price series (a ticker, or a currency pair such as USD/INR).
CREATE TABLE price_series (
  symbol       TEXT PRIMARY KEY,
  covered_from DATE NOT NULL,        -- earliest date asked of the provider; older bars may simply not exist
  fetched_at   TIMESTAMPTZ NOT NULL  -- last successful fetch; the series is topped up after 15 minutes
);

CREATE TABLE price_bars (
  symbol TEXT NOT NULL REFERENCES price_series (symbol) ON DELETE CASCADE,
  date   DATE NOT NULL,
  close  NUMERIC NOT NULL CHECK (close > 0),
  PRIMARY KEY (symbol, date)
);
