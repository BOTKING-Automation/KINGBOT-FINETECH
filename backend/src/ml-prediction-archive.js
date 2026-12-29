import crypto from "node:crypto";

const SCHEMA = "kingbot_private";
const VALIDATION_TYPE = "global-common-window-purged-holdout";
const VALID_ROLES = new Set(["regime", "setup", "execution"]);
const RECENT_ARCHIVE_IDS = new Set();
const IN_FLIGHT_ARCHIVE_IDS = new Set();
const MAX_RECENT_ARCHIVE_IDS = 25_000;
const TIMEFRAME_SECONDS = Object.freeze({
  "1m": 60,
  "5m": 300,
  "15m": 900,
  "1h": 3600,
  "4h": 14400
});

const finite = value => typeof value === "number" && Number.isFinite(value);
const text = value => String(value ?? "").trim();
const upper = value => text(value).toUpperCase();

function epochMilliseconds(value) {
  if (finite(value)) {
    const milliseconds = value < 100_000_000_000 ? value * 1000 : value;
    return Number.isFinite(milliseconds) ? milliseconds : null;
  }
  if (typeof value !== "string" || !/(?:Z|[+-]\d{2}:?\d{2})$/i.test(value.trim())) return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function iso(milliseconds) {
  return new Date(milliseconds).toISOString();
}

function digest(value) {
  return crypto.createHash("sha256").update(value).digest("hex");
}

function parseProbabilities(value) {
  if (!value || typeof value !== "object") return null;
  const raw = [value.buy, value.hold, value.sell];
  if (!raw.every(finite) || raw.some(number => number < 0 || number > 100)) return null;
  const total = raw.reduce((sum, number) => sum + number, 0);
  if (Math.abs(total - 100) > 0.06 || total <= 0) return null;
  return { up: raw[0] / total, flat: raw[1] / total, down: raw[2] / total };
}

/**
 * Converts live ML response rows into immutable forecast rows.
 * Only timestamped models trained with the common-window purged validation
 * enter the archive. Older or unprovenanced responses are excluded.
 */
export function prepareMlPredictionArchiveRows({ forecasts, symbol } = {}) {
  const rows = [];
  const excluded = {};
  const seen = new Set();
  const requestedSymbol = upper(symbol);
  const reject = reason => { excluded[reason] = (excluded[reason] || 0) + 1; };

  if (!Array.isArray(forecasts)) return { rows, excluded: { FORECASTS_NOT_AN_ARRAY: 1 } };

  for (const forecast of forecasts) {
    if (!forecast || forecast.ready !== true) {
      reject("MODEL_FORECAST_NOT_READY");
      continue;
    }

    const modelKey = text(forecast.modelKey);
    const featureVersion = text(forecast.featureVersion);
    const modelParts = modelKey.split(":");
    const strategy = text(modelParts[0]).toLowerCase();
    const timeframe = text(forecast.timeframe || modelParts[1]).toLowerCase();
    const marketSymbol = upper(forecast.symbol || requestedSymbol);
    const regime = text(forecast.regime).toUpperCase();
    const role = text(forecast.role).toLowerCase();

    if (!modelKey || modelParts.length !== 2 || !strategy || !featureVersion) {
      reject("MODEL_IDENTITY_OR_FEATURE_VERSION_MISSING");
      continue;
    }
    if (!TIMEFRAME_SECONDS[timeframe]) {
      reject("TIMEFRAME_UNSUPPORTED");
      continue;
    }
    if (!marketSymbol || !regime || !VALID_ROLES.has(role)) {
      reject("MARKET_CONTEXT_INCOMPLETE");
      continue;
    }
    if (text(forecast.validationType) !== VALIDATION_TYPE) {
      reject("MODEL_VALIDATION_NOT_COMMON_WINDOW_PURGED");
      continue;
    }

    const issuedAtMs = epochMilliseconds(forecast.generatedAt);
    const trainedAtMs = epochMilliseconds(forecast.trainedAt);
    const trainingCutoffMs = epochMilliseconds(forecast.trainingDataAvailableThroughAt);
    const marketAsOfMs = epochMilliseconds(forecast.marketAsOfAt);
    if ([issuedAtMs, trainedAtMs, trainingCutoffMs, marketAsOfMs].some(value => value === null)) {
      reject("FORECAST_PROVENANCE_TIMESTAMPS_MISSING");
      continue;
    }
    if (trainedAtMs > issuedAtMs) {
      reject("MODEL_TRAINED_AFTER_FORECAST");
      continue;
    }
    if (trainingCutoffMs > issuedAtMs) {
      reject("TRAINING_DATA_CUTOFF_AFTER_FORECAST");
      continue;
    }
    if (marketAsOfMs > issuedAtMs) {
      reject("MARKET_DATA_AFTER_FORECAST");
      continue;
    }
    const expectedTimeframeSeconds = TIMEFRAME_SECONDS[timeframe];
    if (Number(forecast.timeframeSeconds) !== expectedTimeframeSeconds) {
      reject("TIMEFRAME_DURATION_MISMATCH");
      continue;
    }
    const marketAgeMs = issuedAtMs - marketAsOfMs;
    if (marketAgeMs > expectedTimeframeSeconds * 2 * 1000) {
      reject("MARKET_DATA_STALE_AT_FORECAST");
      continue;
    }
    if (trainingCutoffMs > marketAsOfMs) {
      reject("TRAINING_DATA_CUTOFF_AFTER_MARKET_SNAPSHOT");
      continue;
    }

    const timeframeMs = TIMEFRAME_SECONDS[timeframe] * 1000;
    const horizonBars = Number(forecast.forwardHorizonBars);
    const labelAtr = Number(forecast.labelAtr);
    const labelFallbackAtr = Number(forecast.labelFallbackAtr);
    const labelMethod = text(forecast.labelMethod);
    if (!Number.isInteger(horizonBars) || horizonBars < 1 || horizonBars > 100
      || !finite(labelAtr) || labelAtr <= 0
      || !finite(labelFallbackAtr) || labelFallbackAtr <= 0
      || !labelMethod) {
      reject("LABEL_CONFIGURATION_INVALID");
      continue;
    }

    const marketEntryPrice = Number(forecast.marketEntryPrice);
    const marketAtr = Number(forecast.marketAtr);
    if (!finite(marketEntryPrice) || marketEntryPrice <= 0 || !finite(marketAtr) || marketAtr <= 0) {
      reject("MARKET_REFERENCE_PRICE_OR_ATR_INVALID");
      continue;
    }

    const probabilities = parseProbabilities(forecast.probabilities);
    if (!probabilities) {
      reject("FORECAST_PROBABILITIES_INVALID");
      continue;
    }

    // Begin with the first candle boundary strictly after issue time. This
    // prevents a partly elapsed candle from contaminating the future label.
    const targetStartMs = (Math.floor(issuedAtMs / timeframeMs) + 1) * timeframeMs;
    const targetEndMs = targetStartMs + horizonBars * timeframeMs;
    if (!(issuedAtMs < targetStartMs && targetStartMs < targetEndMs)) {
      reject("TARGET_WINDOW_INVALID");
      continue;
    }

    const modelId = modelKey + "@" + featureVersion + "@" + String(Math.trunc(trainedAtMs));
    const correlationGroup = strategy + "@" + featureVersion;
    const eventId = digest([
      marketSymbol, timeframe, regime, targetStartMs, targetEndMs,
      labelMethod, labelAtr, labelFallbackAtr
    ].join("|"));
    const predictionId = digest(modelId + "|" + eventId);
    if (seen.has(predictionId)) continue;
    seen.add(predictionId);

    rows.push({
      prediction_id: predictionId,
      event_id: eventId,
      model_id: modelId,
      correlation_group: correlationGroup,
      model_key: modelKey,
      feature_version: featureVersion,
      prediction_role: role,
      symbol: marketSymbol,
      timeframe,
      regime,
      issued_at: iso(issuedAtMs),
      model_trained_at: iso(trainedAtMs),
      training_data_available_through_at: iso(trainingCutoffMs),
      market_as_of_at: iso(marketAsOfMs),
      market_entry_price: marketEntryPrice,
      market_atr: marketAtr,
      target_start_at: iso(targetStartMs),
      target_end_at: iso(targetEndMs),
      forward_horizon_bars: horizonBars,
      label_method: labelMethod,
      label_atr: labelAtr,
      label_fallback_atr: labelFallbackAtr,
      probability_up: probabilities.up,
      probability_flat: probabilities.flat,
      probability_down: probabilities.down
    });
  }

  return { rows, excluded };
}

export async function ensureMlPredictionArchiveSchema(pool) {
  if (!pool) throw new Error("ML_PREDICTION_ARCHIVE_DATABASE_UNAVAILABLE");
  const sql = [
    "CREATE SCHEMA IF NOT EXISTS " + SCHEMA + ";",
    "REVOKE ALL ON SCHEMA " + SCHEMA + " FROM PUBLIC;",
    "CREATE TABLE IF NOT EXISTS " + SCHEMA + ".ml_prediction_archive (",
    "  prediction_id char(64) PRIMARY KEY,",
    "  event_id char(64) NOT NULL,",
    "  model_id text NOT NULL,",
    "  correlation_group text NOT NULL,",
    "  model_key text NOT NULL,",
    "  feature_version text NOT NULL,",
    "  prediction_role text NOT NULL CHECK (prediction_role IN ('regime','setup','execution')),",
    "  symbol text NOT NULL,",
    "  timeframe text NOT NULL CHECK (timeframe IN ('1m','5m','15m','1h','4h')),",
    "  regime text NOT NULL,",
    "  issued_at timestamptz NOT NULL,",
    "  model_trained_at timestamptz NOT NULL,",
    "  training_data_available_through_at timestamptz NOT NULL,",
    "  market_as_of_at timestamptz NOT NULL,",
    "  market_entry_price numeric NOT NULL CHECK (market_entry_price > 0),",
    "  market_atr numeric NOT NULL CHECK (market_atr > 0),",
    "  target_start_at timestamptz NOT NULL,",
    "  target_end_at timestamptz NOT NULL,",
    "  forward_horizon_bars integer NOT NULL CHECK (forward_horizon_bars BETWEEN 1 AND 100),",
    "  label_method text NOT NULL,",
    "  label_atr numeric NOT NULL CHECK (label_atr > 0),",
    "  label_fallback_atr numeric NOT NULL CHECK (label_fallback_atr > 0),",
    "  probability_up numeric NOT NULL CHECK (probability_up BETWEEN 0 AND 1),",
    "  probability_flat numeric NOT NULL CHECK (probability_flat BETWEEN 0 AND 1),",
    "  probability_down numeric NOT NULL CHECK (probability_down BETWEEN 0 AND 1),",
    "  actual_outcome text CHECK (actual_outcome IN ('UP','FLAT','DOWN')),",
    "  outcome_observed_at timestamptz,",
    "  outcome_source text,",
    "  outcome_bars_sha256 text,",
    "  outcome_bar_count integer,",
    "  outcome_verified boolean NOT NULL DEFAULT false,",
    "  created_at timestamptz NOT NULL DEFAULT NOW(),",
    "  UNIQUE(model_id, event_id),",
    "  CHECK (model_trained_at <= issued_at),",
    "  CHECK (training_data_available_through_at <= issued_at),",
    "  CHECK (market_as_of_at <= issued_at),",
    "  CHECK (issued_at < target_start_at),",
    "  CHECK (target_start_at < target_end_at),",
    "  CHECK (probability_up + probability_flat + probability_down BETWEEN 0.999 AND 1.001),",
    "  CHECK (outcome_verified = FALSE OR (actual_outcome IS NOT NULL AND outcome_observed_at IS NOT NULL AND outcome_observed_at >= target_end_at AND outcome_source IS NOT NULL AND length(trim(outcome_source)) > 0))",
    ");",
    "ALTER TABLE " + SCHEMA + ".ml_prediction_archive ADD COLUMN IF NOT EXISTS outcome_bars_sha256 text;",
    "ALTER TABLE " + SCHEMA + ".ml_prediction_archive ADD COLUMN IF NOT EXISTS outcome_bar_count integer;",
    "DO $ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ck_kb_ml_archive_outcome_bar_provenance' AND conrelid = ('" + SCHEMA + ".ml_prediction_archive')::regclass) THEN ALTER TABLE " + SCHEMA + ".ml_prediction_archive ADD CONSTRAINT ck_kb_ml_archive_outcome_bar_provenance CHECK (outcome_verified = FALSE OR (outcome_bars_sha256 ~ '^[0-9a-f]{64}
    "CREATE INDEX IF NOT EXISTS idx_kb_ml_prediction_archive_event ON " + SCHEMA + ".ml_prediction_archive(symbol,timeframe,regime,target_start_at);",
    "CREATE INDEX IF NOT EXISTS idx_kb_ml_prediction_archive_unlabelled ON " + SCHEMA + ".ml_prediction_archive(outcome_verified,target_end_at) WHERE outcome_verified = FALSE;",
    "ALTER TABLE " + SCHEMA + ".ml_prediction_archive ENABLE ROW LEVEL SECURITY;",
    "REVOKE ALL ON TABLE " + SCHEMA + ".ml_prediction_archive FROM PUBLIC;"
  ].join("\n");
  await pool.query(sql);
}

export async function recordMlPredictionArchive(pool, { forecasts, symbol } = {}) {
  if (!pool) throw new Error("ML_PREDICTION_ARCHIVE_DATABASE_UNAVAILABLE");
  const prepared = prepareMlPredictionArchiveRows({ forecasts, symbol });
  const freshRows = prepared.rows.filter(row =>
    !RECENT_ARCHIVE_IDS.has(row.prediction_id) && !IN_FLIGHT_ARCHIVE_IDS.has(row.prediction_id)
  );
  if (!freshRows.length) {
    return {
      attempted: prepared.rows.length,
      inserted: 0,
      skippedRecent: prepared.rows.length,
      excluded: prepared.excluded
    };
  }

  for (const row of freshRows) IN_FLIGHT_ARCHIVE_IDS.add(row.prediction_id);
  const sql = [
    "INSERT INTO " + SCHEMA + ".ml_prediction_archive (",
    " prediction_id,event_id,model_id,correlation_group,model_key,feature_version,",
    " prediction_role,symbol,timeframe,regime,issued_at,model_trained_at,",
    " training_data_available_through_at,market_as_of_at,market_entry_price,market_atr,target_start_at,target_end_at,",
    " forward_horizon_bars,label_method,label_atr,label_fallback_atr,",
    " probability_up,probability_flat,probability_down",
    ")",
    "SELECT",
    " row.prediction_id,row.event_id,row.model_id,row.correlation_group,row.model_key,row.feature_version,",
    " row.prediction_role,row.symbol,row.timeframe,row.regime,row.issued_at,row.model_trained_at,",
    " row.training_data_available_through_at,row.market_as_of_at,row.market_entry_price,row.market_atr,row.target_start_at,row.target_end_at,",
    " row.forward_horizon_bars,row.label_method,row.label_atr,row.label_fallback_atr,",
    " row.probability_up,row.probability_flat,row.probability_down",
    "FROM jsonb_to_recordset($1::jsonb) AS row(",
    " prediction_id text,event_id text,model_id text,correlation_group text,model_key text,feature_version text,",
    " prediction_role text,symbol text,timeframe text,regime text,issued_at timestamptz,model_trained_at timestamptz,",
    " training_data_available_through_at timestamptz,market_as_of_at timestamptz,market_entry_price numeric,market_atr numeric,target_start_at timestamptz,",
    " target_end_at timestamptz,forward_horizon_bars integer,label_method text,label_atr numeric,",
    " label_fallback_atr numeric,probability_up numeric,probability_flat numeric,probability_down numeric",
    ")",
    "ON CONFLICT(model_id,event_id) DO NOTHING",
    "RETURNING prediction_id"
  ].join("\n");

  let result;
  try {
    result = await pool.query(sql, [JSON.stringify(freshRows)]);
    for (const row of freshRows) RECENT_ARCHIVE_IDS.add(row.prediction_id);
    if (RECENT_ARCHIVE_IDS.size > MAX_RECENT_ARCHIVE_IDS) {
      const removeCount = RECENT_ARCHIVE_IDS.size - 15_000;
      let removed = 0;
      for (const key of RECENT_ARCHIVE_IDS) {
        RECENT_ARCHIVE_IDS.delete(key);
        removed += 1;
        if (removed >= removeCount) break;
      }
    }
  } finally {
    for (const row of freshRows) IN_FLIGHT_ARCHIVE_IDS.delete(row.prediction_id);
  }

  return {
    attempted: prepared.rows.length,
    inserted: Number(result?.rowCount ?? result?.rows?.length ?? 0),
    skippedRecent: prepared.rows.length - freshRows.length,
    excluded: prepared.excluded
  };
}

// Research telemetry: deliberately isolated from production signal selection and order execution.
 AND outcome_bar_count = forward_horizon_bars)); END IF; END $;",
    "CREATE INDEX IF NOT EXISTS idx_kb_ml_prediction_archive_event ON " + SCHEMA + ".ml_prediction_archive(symbol,timeframe,regime,target_start_at);",
    "CREATE INDEX IF NOT EXISTS idx_kb_ml_prediction_archive_unlabelled ON " + SCHEMA + ".ml_prediction_archive(outcome_verified,target_end_at) WHERE outcome_verified = FALSE;",
    "ALTER TABLE " + SCHEMA + ".ml_prediction_archive ENABLE ROW LEVEL SECURITY;",
    "REVOKE ALL ON TABLE " + SCHEMA + ".ml_prediction_archive FROM PUBLIC;"
  ].join("\n");
  await pool.query(sql);
}

export async function recordMlPredictionArchive(pool, { forecasts, symbol } = {}) {
  if (!pool) throw new Error("ML_PREDICTION_ARCHIVE_DATABASE_UNAVAILABLE");
  const prepared = prepareMlPredictionArchiveRows({ forecasts, symbol });
  const freshRows = prepared.rows.filter(row =>
    !RECENT_ARCHIVE_IDS.has(row.prediction_id) && !IN_FLIGHT_ARCHIVE_IDS.has(row.prediction_id)
  );
  if (!freshRows.length) {
    return {
      attempted: prepared.rows.length,
      inserted: 0,
      skippedRecent: prepared.rows.length,
      excluded: prepared.excluded
    };
  }

  for (const row of freshRows) IN_FLIGHT_ARCHIVE_IDS.add(row.prediction_id);
  const sql = [
    "INSERT INTO " + SCHEMA + ".ml_prediction_archive (",
    " prediction_id,event_id,model_id,correlation_group,model_key,feature_version,",
    " prediction_role,symbol,timeframe,regime,issued_at,model_trained_at,",
    " training_data_available_through_at,market_as_of_at,market_entry_price,market_atr,target_start_at,target_end_at,",
    " forward_horizon_bars,label_method,label_atr,label_fallback_atr,",
    " probability_up,probability_flat,probability_down",
    ")",
    "SELECT",
    " row.prediction_id,row.event_id,row.model_id,row.correlation_group,row.model_key,row.feature_version,",
    " row.prediction_role,row.symbol,row.timeframe,row.regime,row.issued_at,row.model_trained_at,",
    " row.training_data_available_through_at,row.market_as_of_at,row.market_entry_price,row.market_atr,row.target_start_at,row.target_end_at,",
    " row.forward_horizon_bars,row.label_method,row.label_atr,row.label_fallback_atr,",
    " row.probability_up,row.probability_flat,row.probability_down",
    "FROM jsonb_to_recordset($1::jsonb) AS row(",
    " prediction_id text,event_id text,model_id text,correlation_group text,model_key text,feature_version text,",
    " prediction_role text,symbol text,timeframe text,regime text,issued_at timestamptz,model_trained_at timestamptz,",
    " training_data_available_through_at timestamptz,market_as_of_at timestamptz,market_entry_price numeric,market_atr numeric,target_start_at timestamptz,",
    " target_end_at timestamptz,forward_horizon_bars integer,label_method text,label_atr numeric,",
    " label_fallback_atr numeric,probability_up numeric,probability_flat numeric,probability_down numeric",
    ")",
    "ON CONFLICT(model_id,event_id) DO NOTHING",
    "RETURNING prediction_id"
  ].join("\n");

  let result;
  try {
    result = await pool.query(sql, [JSON.stringify(freshRows)]);
    for (const row of freshRows) RECENT_ARCHIVE_IDS.add(row.prediction_id);
    if (RECENT_ARCHIVE_IDS.size > MAX_RECENT_ARCHIVE_IDS) {
      const removeCount = RECENT_ARCHIVE_IDS.size - 15_000;
      let removed = 0;
      for (const key of RECENT_ARCHIVE_IDS) {
        RECENT_ARCHIVE_IDS.delete(key);
        removed += 1;
        if (removed >= removeCount) break;
      }
    }
  } finally {
    for (const row of freshRows) IN_FLIGHT_ARCHIVE_IDS.delete(row.prediction_id);
  }

  return {
    attempted: prepared.rows.length,
    inserted: Number(result?.rowCount ?? result?.rows?.length ?? 0),
    skippedRecent: prepared.rows.length - freshRows.length,
    excluded: prepared.excluded
  };
}

// Research telemetry: deliberately isolated from production signal selection and order execution.
