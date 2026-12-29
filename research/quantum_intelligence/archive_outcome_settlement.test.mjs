import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  exportVerifiedMlPredictionArchive,
  labelArchivedForecastOutcome,
  settlePendingMlPredictionArchive
} from "./archive_outcome_settlement.mjs";

const startAt = "2026-12-29T10:05:00.000Z";
const endAt = "2026-12-29T10:35:00.000Z";
const baseRow = {
  prediction_id: "prediction-1", symbol: "XAUUSD", timeframe: "5m",
  issued_at: "2026-12-29T10:04:30.000Z",
  target_start_at: startAt, target_end_at: endAt,
  market_entry_price: 100, market_atr: 10, forward_horizon_bars: 6,
  label_method: "TRIPLE_BARRIER_FIRST_TOUCH_BAR_V1",
  label_atr: 0.6, label_fallback_atr: 0.35
};

function bar(time, overrides = {}) {
  return { time, open: 100, high: 101, low: 99, close: 100, ...overrides };
}
function validResponse(overrides = {}) {
  const bars = Array.from({ length: 6 }, (_, index) =>
    bar(new Date(Date.parse(startAt) + index * 300_000).toISOString())
  );
  return { sourceId: "test-market-feed-v1", timestampMode: "candle-open-time", finalized: true, bars, ...overrides };
}

test("labels the first upper barrier touch UP", () => {
  const response = validResponse();
  response.bars[1] = bar("2026-12-29T10:10:00.000Z", { high: 107, close: 106 });
  const result = labelArchivedForecastOutcome(baseRow, response);
  assert.equal(result.actualOutcome, "UP");
  assert.equal(result.firstTouch, "UPPER_BARRIER");
  assert.equal(result.outcomeBarCount, 6);
  assert.match(result.outcomeBarsSha256, /^[a-f0-9]{64}$/);
  assert.equal(result.outcomeSource, "test-market-feed-v1:ohlc-candle-open-time-v1");
});

test("labels the first lower barrier touch DOWN", () => {
  const response = validResponse();
  response.bars[0] = bar(startAt, { low: 93, close: 94 });
  const result = labelArchivedForecastOutcome(baseRow, response);
  assert.equal(result.actualOutcome, "DOWN");
  assert.equal(result.firstTouch, "LOWER_BARRIER");
});

test("marks same-candle touches of both barriers FLAT as ambiguous", () => {
  const response = validResponse();
  response.bars[0] = bar(startAt, { high: 107, low: 93 });
  response.bars[1] = bar("2026-12-29T10:10:00.000Z", { high: 109 });
  const result = labelArchivedForecastOutcome(baseRow, response);
  assert.equal(result.actualOutcome, "FLAT");
  assert.equal(result.firstTouch, "AMBIGUOUS_SAME_CANDLE");
});

test("uses archived fallback ATR threshold when neither barrier is touched", () => {
  const up = validResponse();
  up.bars[5] = bar("2026-12-29T10:30:00.000Z", { high: 104, close: 104 });
  assert.equal(labelArchivedForecastOutcome(baseRow, up).actualOutcome, "UP");
  const down = validResponse();
  down.bars[5] = bar("2026-12-29T10:30:00.000Z", { low: 96, close: 96 });
  assert.equal(labelArchivedForecastOutcome(baseRow, down).actualOutcome, "DOWN");
  const flat = validResponse();
  flat.bars[5] = bar("2026-12-29T10:30:00.000Z", { high: 102, close: 102 });
  assert.equal(labelArchivedForecastOutcome(baseRow, flat).actualOutcome, "FLAT");
});

test("rejects unknown candle timestamp contract and unfinalized windows", () => {
  assert.throws(() => labelArchivedForecastOutcome(baseRow, validResponse({ timestampMode: "unknown" })),
    /OUTCOME_PROVIDER_TIMESTAMP_MODE_UNSUPPORTED/);
  assert.throws(() => labelArchivedForecastOutcome(baseRow, validResponse({ finalized: false })),
    /OUTCOME_PROVIDER_WINDOW_NOT_FINALIZED/);
});

test("rejects missing, duplicate, out-of-order, and gapped candles", () => {
  const missing = validResponse();
  missing.bars.pop();
  assert.throws(() => labelArchivedForecastOutcome(baseRow, missing), /BAR_COUNT_MISMATCH/);
  const duplicate = validResponse();
  duplicate.bars[1].time = duplicate.bars[0].time;
  assert.throws(() => labelArchivedForecastOutcome(baseRow, duplicate), /BAR_TIME_GAP_OR_DUPLICATE/);
  const gap = validResponse();
  gap.bars[2].time = "2026-12-29T10:20:00.000Z";
  assert.throws(() => labelArchivedForecastOutcome(baseRow, gap), /BAR_TIME_GAP_OR_DUPLICATE/);
});

test("rejects malformed OHLC candles and unsupported label methods", () => {
  const malformed = validResponse();
  malformed.bars[0] = bar(startAt, { high: 98 });
  assert.throws(() => labelArchivedForecastOutcome(baseRow, malformed), /OHLC_INVALID/);
  assert.throws(() => labelArchivedForecastOutcome({ ...baseRow, label_method: "OTHER" }, validResponse()),
    /OUTCOME_LABEL_METHOD_UNSUPPORTED/);
});

test("settles a due window once and records source plus bar hash", async () => {
  const statements = [];
  let fetchCount = 0;
  const pool = {
    query: async (sql, params) => {
      statements.push({ sql, params });
      if (sql.startsWith("SELECT prediction_id")) return { rows: [baseRow], rowCount: 1 };
      return { rows: [{ prediction_id: params[0] }], rowCount: 1 };
    }
  };
  const result = await settlePendingMlPredictionArchive(pool, {
    now: () => Date.parse("2026-12-29T10:36:00.000Z"),
    fetchCandles: async request => {
      fetchCount += 1;
      assert.equal(request.startAt, startAt);
      assert.equal(request.endAt, endAt);
      assert.equal(request.limit, 6);
      return validResponse();
    }
  });
  assert.equal(fetchCount, 1);
  assert.equal(result.labeled, 1);
  assert.equal(Object.keys(result.failures).length, 0);
  const update = statements.find(entry => entry.sql.startsWith("UPDATE"));
  assert.match(update.sql, /outcome_bars_sha256 = \$5/);
  assert.match(update.sql, /outcome_verified = TRUE/);
  assert.equal(update.params[1], "FLAT");
  assert.match(update.params[4], /^[a-f0-9]{64}$/);
  assert.equal(update.params[5], 6);
});

test("does not request candles until target end plus settlement grace", async () => {
  let fetchCount = 0;
  const pool = { query: async sql => sql.startsWith("SELECT prediction_id")
    ? { rows: [], rowCount: 0 } : { rows: [], rowCount: 0 } };
  const result = await settlePendingMlPredictionArchive(pool, {
    now: () => Date.parse("2026-12-29T10:35:02.000Z"),
    settlementGraceMs: 5_000,
    fetchCandles: async () => { fetchCount += 1; return validResponse(); }
  });
  assert.equal(fetchCount, 0);
  assert.equal(result.pendingRows, 0);
});

test("does not label an unfinalized provider response", async () => {
  let updates = 0;
  const pool = {
    query: async sql => {
      if (sql.startsWith("SELECT prediction_id")) return { rows: [baseRow], rowCount: 1 };
      updates += 1;
      return { rows: [], rowCount: 0 };
    }
  };
  const result = await settlePendingMlPredictionArchive(pool, {
    now: () => Date.parse("2026-12-29T10:36:00.000Z"),
    fetchCandles: async () => validResponse({ finalized: false })
  });
  assert.equal(updates, 0);
  assert.equal(result.labeled, 0);
  assert.equal(result.failures.OUTCOME_PROVIDER_WINDOW_NOT_FINALIZED, 1);
});

test("exports verified archive rows in walk-forward benchmark format", async () => {
  const tempDir = await mkdtemp(path.join(os.tmpdir(), "kingbot-archive-export-"));
  const outputPath = path.join(tempDir, "predictions.json");
  try {
    const pool = {
      query: async sql => {
        assert.match(sql, /outcome_verified = TRUE/);
        assert.match(sql, /outcome_bars_sha256/);
        return { rows: [{
          prediction_id: "p1", event_id: "e1", model_id: "strategic:5m@v1@1",
          correlation_group: "strategic@v1", symbol: "XAUUSD", timeframe: "5m", regime: "TREND",
          issued_at: "2026-12-29T10:04:30.000Z", model_trained_at: "2026-12-19T10:04:30.000Z",
          training_data_available_through_at: "2026-12-27T10:04:30.000Z",
          target_start_at: startAt, target_end_at: endAt, outcome_observed_at: "2026-12-29T10:36:00.000Z",
          probability_up: "0.62", probability_flat: "0.18", probability_down: "0.20",
          actual_outcome: "UP", outcome_source: "feed-v1:ohlc-candle-open-time-v1",
          outcome_bars_sha256: "a".repeat(64), outcome_bar_count: 6
        }] };
      }
    };
    const result = await exportVerifiedMlPredictionArchive(pool, outputPath);
    const document = JSON.parse(await readFile(outputPath, "utf8"));
    assert.equal(result.recordCount, 1);
    assert.equal(document.records[0].predictionId, "p1");
    assert.equal(document.records[0].actualOutcome, "UP");
    assert.equal(document.records[0].outcomeVerified, true);
    assert.equal(document.records[0].probabilityUp, 0.62);
    assert.equal(document.records[0].outcomeBarCount, 6);
    assert.equal(document.canPlaceOrder, false);
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
});
