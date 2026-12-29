/**
 * Research-only settlement of immutable archived forecasts.
 * This module never creates signals, changes models, or places orders.
 */
import crypto from "node:crypto";
import { writeFile } from "node:fs/promises";

const TIMEFRAME_MS = Object.freeze({
  "1m": 60_000, "5m": 300_000, "15m": 900_000, "1h": 3_600_000, "4h": 14_400_000
});
const LABEL_METHOD = "TRIPLE_BARRIER_FIRST_TOUCH_BAR_V1";
const SCHEMA = "kingbot_private.ml_prediction_archive";
const finite = value => Number.isFinite(Number(value));
const positive = value => finite(value) && Number(value) > 0;
const asText = value => String(value ?? "").trim();

function parseInstant(value, field) {
  if (value instanceof Date && Number.isFinite(value.getTime())) return value.getTime();
  if (typeof value === "number" && Number.isFinite(value)) {
    const milliseconds = value < 100_000_000_000 ? value * 1000 : value;
    if (Number.isFinite(milliseconds)) return milliseconds;
  }
  if (typeof value === "string" && /(?:Z|[+-]\d{2}:?\d{2})$/i.test(value.trim())) {
    const milliseconds = Date.parse(value);
    if (Number.isFinite(milliseconds)) return milliseconds;
  }
  throw new Error("OUTCOME_TIMESTAMP_INVALID_" + field);
}

function normalizeOutcomeBars(response, row) {
  if (!response || typeof response !== "object" || Array.isArray(response)) {
    throw new Error("OUTCOME_PROVIDER_RESPONSE_INVALID");
  }
  const sourceId = asText(response.sourceId);
  if (!/^[a-z0-9][a-z0-9._:-]{1,79}$/i.test(sourceId)) {
    throw new Error("OUTCOME_PROVIDER_SOURCE_ID_INVALID");
  }
  if (response.timestampMode !== "candle-open-time") {
    throw new Error("OUTCOME_PROVIDER_TIMESTAMP_MODE_UNSUPPORTED");
  }
  if (response.finalized !== true) {
    throw new Error("OUTCOME_PROVIDER_WINDOW_NOT_FINALIZED");
  }
  if (!Array.isArray(response.bars)) throw new Error("OUTCOME_PROVIDER_BARS_INVALID");

  const timeframeMs = TIMEFRAME_MS[asText(row.timeframe).toLowerCase()];
  const horizon = Number(row.forward_horizon_bars);
  const startMs = parseInstant(row.target_start_at, "TARGET_START");
  const endMs = parseInstant(row.target_end_at, "TARGET_END");
  if (!timeframeMs || !Number.isInteger(horizon) || horizon < 1 || horizon > 100) {
    throw new Error("OUTCOME_ARCHIVE_TIMEFRAME_OR_HORIZON_INVALID");
  }
  if (endMs - startMs !== horizon * timeframeMs || startMs % timeframeMs !== 0) {
    throw new Error("OUTCOME_ARCHIVE_WINDOW_ALIGNMENT_INVALID");
  }
  if (response.bars.length !== horizon) throw new Error("OUTCOME_PROVIDER_BAR_COUNT_MISMATCH");

  const bars = [];
  let previousTimestamp = -Infinity;
  for (let index = 0; index < response.bars.length; index += 1) {
    const source = response.bars[index];
    if (!source || typeof source !== "object" || Array.isArray(source)) {
      throw new Error("OUTCOME_PROVIDER_BAR_INVALID_" + index);
    }
    const rawTime = source.time ?? source.datetime ?? source.timestamp;
    const timestampMs = parseInstant(rawTime, "BAR_TIME");
    const expectedMs = startMs + index * timeframeMs;
    if (timestampMs !== expectedMs || timestampMs <= previousTimestamp) {
      throw new Error("OUTCOME_PROVIDER_BAR_TIME_GAP_OR_DUPLICATE_" + index);
    }
    previousTimestamp = timestampMs;

    const open = Number(source.open);
    const high = Number(source.high);
    const low = Number(source.low);
    const close = Number(source.close);
    if (![open, high, low, close].every(Number.isFinite)
      || open <= 0 || high <= 0 || low <= 0 || close <= 0
      || high < Math.max(open, low, close)
      || low > Math.min(open, high, close)) {
      throw new Error("OUTCOME_PROVIDER_OHLC_INVALID_" + index);
    }
    bars.push({ time: new Date(timestampMs).toISOString(), open, high, low, close });
  }
  return { sourceId, bars, startMs, endMs };
}

/**
 * Replays service.py's triple_barrier_label rules with the archived issue-time
 * entry price and only post-issue target candles. A same-candle double touch
 * is FLAT because OHLC cannot reveal intrabar barrier order.
 */
export function labelArchivedForecastOutcome(row, response) {
  if (!row || typeof row !== "object" || Array.isArray(row)) {
    throw new Error("OUTCOME_ARCHIVE_ROW_INVALID");
  }
  if (asText(row.label_method) !== LABEL_METHOD) {
    throw new Error("OUTCOME_LABEL_METHOD_UNSUPPORTED");
  }
  if (!positive(row.market_entry_price) || !positive(row.market_atr)
    || !positive(row.label_atr) || !positive(row.label_fallback_atr)) {
    throw new Error("OUTCOME_ARCHIVE_PRICE_ATR_INVALID");
  }

  const normalized = normalizeOutcomeBars(response, row);
  const entry = Number(row.market_entry_price);
  const atr = Number(row.market_atr);
  const barrier = Number(row.label_atr);
  const fallback = Number(row.label_fallback_atr);
  const upper = entry + atr * barrier;
  const lower = entry - atr * barrier;
  let outcome = "FLAT";
  let firstTouch = "NONE";

  for (const bar of normalized.bars) {
    const hitUp = bar.high >= upper;
    const hitDown = bar.low <= lower;
    if (hitUp && hitDown) {
      outcome = "FLAT";
      firstTouch = "AMBIGUOUS_SAME_CANDLE";
      break;
    }
    if (hitUp) {
      outcome = "UP";
      firstTouch = "UPPER_BARRIER";
      break;
    }
    if (hitDown) {
      outcome = "DOWN";
      firstTouch = "LOWER_BARRIER";
      break;
    }
  }
  if (firstTouch === "NONE") {
    const finalMoveAtr = (normalized.bars.at(-1).close - entry) / atr;
    if (finalMoveAtr >= fallback) outcome = "UP";
    else if (finalMoveAtr <= -fallback) outcome = "DOWN";
  }

  const canonicalBars = normalized.bars.map(bar => [
    bar.time, String(bar.open), String(bar.high), String(bar.low), String(bar.close)
  ]);
  const barsSha256 = crypto.createHash("sha256")
    .update(JSON.stringify(canonicalBars))
    .digest("hex");

  return {
    actualOutcome: outcome,
    firstTouch,
    outcomeSource: normalized.sourceId + ":ohlc-candle-open-time-v1",
    outcomeBarsSha256: barsSha256,
    outcomeBarCount: normalized.bars.length,
    targetStartAt: new Date(normalized.startMs).toISOString(),
    targetEndAt: new Date(normalized.endMs).toISOString(),
    bars: normalized.bars
  };
}

function settlementGroupKey(row) {
  return JSON.stringify([
    asText(row.symbol).toUpperCase(), asText(row.timeframe).toLowerCase(),
    parseInstant(row.target_start_at, "TARGET_START"),
    parseInstant(row.target_end_at, "TARGET_END"),
    Number(row.market_entry_price), Number(row.market_atr),
    Number(row.forward_horizon_bars), asText(row.label_method),
    Number(row.label_atr), Number(row.label_fallback_atr)
  ]);
}

function countFailure(failures, error) {
  const key = String(error?.message || "OUTCOME_SETTLEMENT_FAILED").slice(0, 160);
  failures[key] = (failures[key] || 0) + 1;
}

export async function settlePendingMlPredictionArchive(
  pool,
  { fetchCandles, limit = 100, settlementGraceMs = 5_000, now = Date.now } = {}
) {
  if (!pool || typeof pool.query !== "function") throw new Error("OUTCOME_SETTLEMENT_DATABASE_UNAVAILABLE");
  if (typeof fetchCandles !== "function") throw new Error("OUTCOME_SETTLEMENT_CANDLE_ADAPTER_REQUIRED");
  if (!Number.isInteger(limit) || limit < 1 || limit > 1_000) throw new Error("OUTCOME_SETTLEMENT_LIMIT_INVALID");
  if (!Number.isFinite(settlementGraceMs) || settlementGraceMs < 0 || settlementGraceMs > 3_600_000) {
    throw new Error("OUTCOME_SETTLEMENT_GRACE_INVALID");
  }
  if (typeof now !== "function") throw new Error("OUTCOME_SETTLEMENT_CLOCK_INVALID");

  const queryNow = Number(now());
  if (!Number.isFinite(queryNow)) throw new Error("OUTCOME_SETTLEMENT_CLOCK_INVALID");
  const dueBefore = new Date(queryNow - settlementGraceMs).toISOString();
  const pending = await pool.query(
    "SELECT prediction_id, symbol, timeframe, issued_at, target_start_at, target_end_at, " +
    "market_entry_price, market_atr, forward_horizon_bars, label_method, label_atr, label_fallback_atr " +
    "FROM " + SCHEMA + " WHERE outcome_verified = FALSE AND actual_outcome IS NULL " +
    "AND target_end_at <= $1 ORDER BY target_end_at ASC, prediction_id ASC LIMIT $2",
    [dueBefore, limit]
  );

  const groups = new Map();
  for (const row of pending.rows || []) {
    const key = settlementGroupKey(row);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(row);
  }

  const failures = {};
  let fetchedWindows = 0;
  let labeled = 0;
  let alreadySettled = 0;

  for (const rows of groups.values()) {
    const row = rows[0];
    try {
      const startMs = parseInstant(row.target_start_at, "TARGET_START");
      const endMs = parseInstant(row.target_end_at, "TARGET_END");
      const response = await fetchCandles({
        symbol: asText(row.symbol).toUpperCase(),
        timeframe: asText(row.timeframe).toLowerCase(),
        startAt: new Date(startMs).toISOString(),
        endAt: new Date(endMs).toISOString(),
        limit: Number(row.forward_horizon_bars)
      });
      fetchedWindows += 1;
      const outcome = labelArchivedForecastOutcome(row, response);
      const observedAtMs = Number(now());
      if (!Number.isFinite(observedAtMs) || observedAtMs < endMs + settlementGraceMs) {
        throw new Error("OUTCOME_WINDOW_NOT_SETTLED_AFTER_GRACE");
      }

      for (const candidate of rows) {
        const update = await pool.query(
          "UPDATE " + SCHEMA + " SET actual_outcome = $2, outcome_observed_at = $3, " +
          "outcome_source = $4, outcome_bars_sha256 = $5, outcome_bar_count = $6, outcome_verified = TRUE " +
          "WHERE prediction_id = $1 AND outcome_verified = FALSE AND actual_outcome IS NULL " +
          "AND target_end_at <= $3 RETURNING prediction_id",
          [
            candidate.prediction_id, outcome.actualOutcome,
            new Date(observedAtMs).toISOString(), outcome.outcomeSource,
            outcome.outcomeBarsSha256, outcome.outcomeBarCount
          ]
        );
        if (Number(update?.rowCount ?? update?.rows?.length ?? 0) > 0) labeled += 1;
        else alreadySettled += 1;
      }
    } catch (error) {
      countFailure(failures, error);
    }
  }

  return {
    mode: "RESEARCH_ONLY",
    pendingRows: Number(pending.rowCount ?? pending.rows?.length ?? 0),
    uniqueWindows: groups.size,
    fetchedWindows,
    labeled,
    alreadySettled,
    failures,
    canGenerateTradeSignal: false,
    canPlaceOrder: false
  };
}

export async function exportVerifiedMlPredictionArchive(pool, outputPath) {
  if (!pool || typeof pool.query !== "function") throw new Error("OUTCOME_EXPORT_DATABASE_UNAVAILABLE");
  if (!asText(outputPath)) throw new Error("OUTCOME_EXPORT_PATH_REQUIRED");

  const result = await pool.query(
    "SELECT prediction_id, event_id, model_id, correlation_group, symbol, timeframe, regime, " +
    "issued_at, model_trained_at, training_data_available_through_at, target_start_at, target_end_at, " +
    "outcome_observed_at, probability_up, probability_flat, probability_down, actual_outcome, " +
    "outcome_source, outcome_bars_sha256, outcome_bar_count, forward_horizon_bars " +
    "FROM " + SCHEMA + " WHERE outcome_verified = TRUE AND actual_outcome IS NOT NULL " +
    "AND outcome_observed_at >= target_end_at AND outcome_source IS NOT NULL " +
    "AND outcome_bars_sha256 IS NOT NULL AND length(outcome_bars_sha256) = 64 " +
    "AND outcome_bar_count = forward_horizon_bars ORDER BY issued_at ASC, prediction_id ASC"
  );
  const records = (result.rows || []).map(row => ({
    predictionId: asText(row.prediction_id),
    eventId: asText(row.event_id),
    modelId: asText(row.model_id),
    correlationGroup: asText(row.correlation_group),
    symbol: asText(row.symbol).toUpperCase(),
    timeframe: asText(row.timeframe).toLowerCase(),
    regime: asText(row.regime).toUpperCase(),
    issuedAt: new Date(parseInstant(row.issued_at, "ISSUED_AT")).toISOString(),
    modelTrainedAt: new Date(parseInstant(row.model_trained_at, "MODEL_TRAINED_AT")).toISOString(),
    trainingDataAvailableThroughAt: new Date(
      parseInstant(row.training_data_available_through_at, "TRAINING_CUTOFF")
    ).toISOString(),
    targetStartAt: new Date(parseInstant(row.target_start_at, "TARGET_START")).toISOString(),
    targetEndAt: new Date(parseInstant(row.target_end_at, "TARGET_END")).toISOString(),
    outcomeObservedAt: new Date(parseInstant(row.outcome_observed_at, "OUTCOME_OBSERVED_AT")).toISOString(),
    probabilityUp: Number(row.probability_up),
    probabilityFlat: Number(row.probability_flat),
    probabilityDown: Number(row.probability_down),
    actualOutcome: asText(row.actual_outcome).toUpperCase(),
    outcomeSource: asText(row.outcome_source),
    outcomeBarsSha256: asText(row.outcome_bars_sha256),
    outcomeBarCount: Number(row.outcome_bar_count),
    outcomeVerified: true
  }));
  const document = {
    mode: "RESEARCH_ONLY",
    exportedAt: new Date().toISOString(),
    recordCount: records.length,
    records,
    options: {},
    canPromoteModel: false,
    canGenerateTradeSignal: false,
    canPlaceOrder: false
  };
  await writeFile(outputPath, JSON.stringify(document, null, 2) + "\n", "utf8");
  return { outputPath, recordCount: records.length, mode: document.mode };
}
