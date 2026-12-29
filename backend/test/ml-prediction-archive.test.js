import test from "node:test";
import assert from "node:assert/strict";
import {
  ensureMlPredictionArchiveSchema,
  prepareMlPredictionArchiveRows,
  recordMlPredictionArchive
} from "../src/ml-prediction-archive.js";

const issuedAt = Date.parse("2026-12-29T10:04:30.000Z");

function forecast(overrides = {}) {
  return {
    role: "execution",
    ready: true,
    status: "LIVE_ML_SIGNAL",
    symbol: "XAUUSD",
    timeframe: "5m",
    regime: "TREND",
    modelKey: "strategic:5m",
    featureVersion: "ai-strategies-v10",
    validationType: "global-common-window-purged-holdout",
    trainedAt: (issuedAt - 10 * 86_400_000) / 1000,
    trainingDataAvailableThroughAt: (issuedAt - 2 * 86_400_000) / 1000,
    marketAsOfAt: (issuedAt - 30_000) / 1000,
    marketEntryPrice: 2650.25,
    marketAtr: 3.75,
    generatedAt: issuedAt / 1000,
    forwardHorizonBars: 6,
    timeframeSeconds: 300,
    labelMethod: "TRIPLE_BARRIER_FIRST_TOUCH_BAR_V1",
    labelAtr: 0.6,
    labelFallbackAtr: 0.35,
    probabilities: { buy: 62.5, hold: 17.5, sell: 20 },
    ...overrides
  };
}

test("builds a provenance-complete forecast and starts evaluation after issuance", () => {
  const result = prepareMlPredictionArchiveRows({
    forecasts: [forecast()],
    symbol: "XAUUSD"
  });

  assert.equal(result.rows.length, 1);
  assert.deepEqual(result.excluded, {});
  const row = result.rows[0];
  assert.equal(row.symbol, "XAUUSD");
  assert.equal(row.timeframe, "5m");
  assert.equal(row.model_id, "strategic:5m@ai-strategies-v10@" + String(Math.trunc(issuedAt - 10 * 86_400_000)));
  assert.equal(row.correlation_group, "strategic@ai-strategies-v10");
  assert.equal(row.market_entry_price, 2650.25);
  assert.equal(row.market_atr, 3.75);
  assert.equal(Date.parse(row.issued_at), issuedAt);
  assert.ok(Date.parse(row.model_trained_at) <= Date.parse(row.issued_at));
  assert.ok(Date.parse(row.training_data_available_through_at) <= Date.parse(row.issued_at));
  assert.ok(Date.parse(row.issued_at) < Date.parse(row.target_start_at));
  assert.equal(Date.parse(row.target_start_at), Date.parse("2026-12-29T10:05:00.000Z"));
  assert.equal(Date.parse(row.target_end_at), Date.parse("2026-12-29T10:35:00.000Z"));
  assert.ok(Math.abs(row.probability_up + row.probability_flat + row.probability_down - 1) < 1e-12);
});

test("excludes inconsistent timeframe-duration metadata", () => {
  const result = prepareMlPredictionArchiveRows({
    forecasts: [forecast({ timeframeSeconds: 60 })],
    symbol: "XAUUSD"
  });
  assert.equal(result.rows.length, 0);
  assert.equal(result.excluded.TIMEFRAME_DURATION_MISMATCH, 1);
});

test("excludes forecasts without a common-window validation provenance", () => {
  const result = prepareMlPredictionArchiveRows({
    forecasts: [forecast({ validationType: "per-market-temporal-holdout-with-label-embargo" })],
    symbol: "XAUUSD"
  });
  assert.equal(result.rows.length, 0);
  assert.equal(result.excluded.MODEL_VALIDATION_NOT_COMMON_WINDOW_PURGED, 1);
});

test("excludes forecasts whose training information is later than issue time", () => {
  const result = prepareMlPredictionArchiveRows({
    forecasts: [forecast({ trainingDataAvailableThroughAt: (issuedAt + 60_000) / 1000 })],
    symbol: "XAUUSD"
  });
  assert.equal(result.rows.length, 0);
  assert.equal(result.excluded.TRAINING_DATA_CUTOFF_AFTER_FORECAST, 1);
});

test("excludes forecasts whose model training completed after issue time", () => {
  const result = prepareMlPredictionArchiveRows({
    forecasts: [forecast({ trainedAt: (issuedAt + 60_000) / 1000 })],
    symbol: "XAUUSD"
  });
  assert.equal(result.rows.length, 0);
  assert.equal(result.excluded.MODEL_TRAINED_AFTER_FORECAST, 1);
});

test("rejects market data older than two timeframe windows", () => {
  const result = prepareMlPredictionArchiveRows({
    forecasts: [forecast({ marketAsOfAt: (issuedAt - 11 * 60_000) / 1000 })],
    symbol: "XAUUSD"
  });
  assert.equal(result.rows.length, 0);
  assert.equal(result.excluded.MARKET_DATA_STALE_AT_FORECAST, 1);
});

test("rejects a model training cutoff later than the market snapshot", () => {
  const result = prepareMlPredictionArchiveRows({
    forecasts: [forecast({ trainingDataAvailableThroughAt: (issuedAt - 10_000) / 1000 })],
    symbol: "XAUUSD"
  });
  assert.equal(result.rows.length, 0);
  assert.equal(result.excluded.TRAINING_DATA_CUTOFF_AFTER_MARKET_SNAPSHOT, 1);
});

test("excludes forecasts without a positive market reference price and ATR", () => {
  const result = prepareMlPredictionArchiveRows({
    forecasts: [forecast({ marketAtr: 0 })],
    symbol: "XAUUSD"
  });
  assert.equal(result.rows.length, 0);
  assert.equal(result.excluded.MARKET_REFERENCE_PRICE_OR_ATR_INVALID, 1);
});

test("excludes invalid probability vectors", () => {
  const result = prepareMlPredictionArchiveRows({
    forecasts: [forecast({ probabilities: { buy: 60, hold: 20, sell: 30 } })],
    symbol: "XAUUSD"
  });
  assert.equal(result.rows.length, 0);
  assert.equal(result.excluded.FORECAST_PROBABILITIES_INVALID, 1);
});

test("deduplicates duplicate model forecasts for the same outcome window", () => {
  const result = prepareMlPredictionArchiveRows({
    forecasts: [
      forecast(),
      forecast({ role: "setup", generatedAt: issuedAt / 1000 + 0.2 })
    ],
    symbol: "XAUUSD"
  });
  assert.equal(result.rows.length, 1);
});

test("does not query the database when no forecast passes archive gates", async () => {
  let called = false;
  const result = await recordMlPredictionArchive(
    { query: async () => { called = true; return { rowCount: 0 }; } },
    { forecasts: [forecast({ ready: false })], symbol: "XAUUSD" }
  );
  assert.equal(called, false);
  assert.equal(result.attempted, 0);
  assert.equal(result.inserted, 0);
});

test("stores prepared rows using a parameterized JSON recordset", async () => {
  let statement = "";
  let payload;
  const result = await recordMlPredictionArchive({
    query: async (sql, values) => {
      statement = sql;
      payload = JSON.parse(values[0]);
      return { rowCount: 1, rows: [{ prediction_id: "forecast-id" }] };
    }
  }, { forecasts: [forecast()], symbol: "XAUUSD" });

  assert.match(statement, /jsonb_to_recordset\(\$1::jsonb\)/);
  assert.match(statement, /ON CONFLICT\(model_id,event_id\) DO NOTHING/);
  assert.equal(payload.length, 1);
  assert.equal(result.attempted, 1);
  assert.equal(result.inserted, 1);
});

test("creates an isolated private archive schema", async () => {
  let statement = "";
  await ensureMlPredictionArchiveSchema({
    query: async sql => { statement = sql; return { rowCount: 0 }; }
  });
  assert.match(statement, /CREATE TABLE IF NOT EXISTS kingbot_private\.ml_prediction_archive/);
  assert.match(statement, /ENABLE ROW LEVEL SECURITY/);
  assert.match(statement, /REVOKE ALL ON TABLE kingbot_private\.ml_prediction_archive FROM PUBLIC/);
  assert.match(statement, /UNIQUE\(model_id, event_id\)/);
  assert.match(statement, /outcome_bars_sha256 text/);
  assert.match(statement, /outcome_bar_count integer/);
  assert.match(statement, /ADD COLUMN IF NOT EXISTS outcome_bars_sha256/);
  assert.match(statement, /DO \$\$ BEGIN IF NOT EXISTS/);
  assert.match(statement, /ADD CONSTRAINT ck_kb_ml_archive_outcome_bar_provenance/);
  assert.match(statement, /outcome_bars_sha256 ~/);
  assert.match(statement, /NOT VALID; END IF; END \$\$;/);
});
