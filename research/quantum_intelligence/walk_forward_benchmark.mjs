/**
 * KINGBOT chronological walk-forward forecast benchmark.
 *
 * Scores archived forecasts against verified outcomes that became observable
 * after each forecast. It does not train, promote, route, or execute models.
 */
import { readFile, writeFile } from "node:fs/promises";

export const OUTCOMES = Object.freeze(["UP", "FLAT", "DOWN"]);
const CLASS_INDEX = Object.freeze({ UP: 0, FLAT: 1, DOWN: 2 });
const DEFAULTS = Object.freeze({
  minTrainEvents: 60,
  minTestPredictions: 20,
  minBaselineEvents: 30,
  testWindowDays: 30,
  stepDays: 30,
  embargoMinutes: 0,
  probabilityTolerance: 0.005,
  laplaceAlpha: 1
});

const finite = value => typeof value === "number" && Number.isFinite(value);
const normalized = value => String(value ?? "").trim().toUpperCase();
const DAY_MS = 86_400_000;

function parseTimestamp(value, field, rowNumber) {
  if (typeof value !== "string" || !/(?:Z|[+-]\d{2}:?\d{2})$/i.test(value.trim())) {
    throw new Error("WALK_FORWARD_TIMEZONE_REQUIRED_" + field + "_ROW_" + rowNumber);
  }
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed)) throw new Error("WALK_FORWARD_TIMESTAMP_INVALID_" + field + "_ROW_" + rowNumber);
  return parsed;
}

function requireText(value, field, rowNumber) {
  const text = String(value ?? "").trim();
  if (!text) throw new Error("WALK_FORWARD_FIELD_REQUIRED_" + field + "_ROW_" + rowNumber);
  return text;
}

function eventContextKey(record) {
  return [
    record.eventId,
    record.symbol,
    record.timeframe,
    record.regime,
    record.issuedAtMs,
    record.targetStartAtMs,
    record.targetEndAtMs,
    record.outcomeObservedAtMs,
    record.actualOutcome,
    record.outcomeSource
  ].join("|");
}

export function validatePredictionRecords(records, { probabilityTolerance = DEFAULTS.probabilityTolerance } = {}) {
  if (!Array.isArray(records) || records.length === 0) {
    throw new Error("WALK_FORWARD_PREDICTION_RECORDS_EMPTY");
  }
  if (!finite(probabilityTolerance) || probabilityTolerance < 0 || probabilityTolerance > 0.05) {
    throw new Error("WALK_FORWARD_PROBABILITY_TOLERANCE_INVALID");
  }

  const seenPredictionIds = new Set();
  const seenModelEvents = new Set();
  const eventContexts = new Map();
  const modelLineages = new Map();
  const normalizedRecords = [];
  let previousIssuedAt = -Infinity;

  for (let index = 0; index < records.length; index += 1) {
    const row = records[index];
    const rowNumber = index + 1;
    if (!row || typeof row !== "object" || Array.isArray(row)) {
      throw new Error("WALK_FORWARD_RECORD_INVALID_ROW_" + rowNumber);
    }

    const predictionId = requireText(row.predictionId, "predictionId", rowNumber);
    const eventId = requireText(row.eventId, "eventId", rowNumber);
    const modelId = requireText(row.modelId, "modelId", rowNumber);
    const correlationGroup = requireText(row.correlationGroup, "correlationGroup", rowNumber);
    const priorLineage = modelLineages.get(modelId);
    if (priorLineage && priorLineage !== correlationGroup) {
      throw new Error("WALK_FORWARD_MODEL_CORRELATION_GROUP_MISMATCH_ROW_" + rowNumber);
    }
    modelLineages.set(modelId, correlationGroup);
    const symbol = requireText(row.symbol, "symbol", rowNumber).toUpperCase();
    const timeframe = requireText(row.timeframe, "timeframe", rowNumber).toLowerCase();
    const regime = requireText(row.regime, "regime", rowNumber).toUpperCase();
    const actualOutcome = normalized(row.actualOutcome);
    const outcomeSource = requireText(row.outcomeSource, "outcomeSource", rowNumber);

    if (seenPredictionIds.has(predictionId)) {
      throw new Error("WALK_FORWARD_DUPLICATE_PREDICTION_ID_ROW_" + rowNumber);
    }
    seenPredictionIds.add(predictionId);
    if (!OUTCOMES.includes(actualOutcome)) {
      throw new Error("WALK_FORWARD_ACTUAL_OUTCOME_INVALID_ROW_" + rowNumber);
    }
    if (row.outcomeVerified !== true) {
      throw new Error("WALK_FORWARD_OUTCOME_NOT_VERIFIED_ROW_" + rowNumber);
    }

    const issuedAtMs = parseTimestamp(row.issuedAt, "issuedAt", rowNumber);
    const modelTrainedAtMs = parseTimestamp(row.modelTrainedAt, "modelTrainedAt", rowNumber);
    const trainingDataAvailableThroughAtMs = parseTimestamp(
      row.trainingDataAvailableThroughAt,
      "trainingDataAvailableThroughAt",
      rowNumber
    );
    const targetStartAtMs = parseTimestamp(row.targetStartAt, "targetStartAt", rowNumber);
    const targetEndAtMs = parseTimestamp(row.targetEndAt, "targetEndAt", rowNumber);
    const outcomeObservedAtMs = parseTimestamp(row.outcomeObservedAt, "outcomeObservedAt", rowNumber);

    if (modelTrainedAtMs > issuedAtMs) {
      throw new Error("WALK_FORWARD_MODEL_TRAINED_AFTER_FORECAST_ROW_" + rowNumber);
    }
    if (trainingDataAvailableThroughAtMs > issuedAtMs) {
      throw new Error("WALK_FORWARD_TRAINING_DATA_CUTOFF_AFTER_FORECAST_ROW_" + rowNumber);
    }
    if (!(issuedAtMs <= targetStartAtMs && targetStartAtMs < targetEndAtMs)) {
      throw new Error("WALK_FORWARD_TARGET_WINDOW_INVALID_ROW_" + rowNumber);
    }
    if (outcomeObservedAtMs < targetEndAtMs) {
      throw new Error("WALK_FORWARD_OUTCOME_OBSERVED_BEFORE_TARGET_END_ROW_" + rowNumber);
    }
    if (issuedAtMs < previousIssuedAt) {
      throw new Error("WALK_FORWARD_RECORDS_NOT_CHRONOLOGICAL_ROW_" + rowNumber);
    }
    previousIssuedAt = issuedAtMs;

    const probabilityUp = row.probabilityUp;
    const probabilityFlat = row.probabilityFlat;
    const probabilityDown = row.probabilityDown;
    if (![probabilityUp, probabilityFlat, probabilityDown].every(finite)
      || [probabilityUp, probabilityFlat, probabilityDown].some(value => value < 0 || value > 1)) {
      throw new Error("WALK_FORWARD_PROBABILITIES_INVALID_ROW_" + rowNumber);
    }
    const probabilitySum = probabilityUp + probabilityFlat + probabilityDown;
    if (Math.abs(probabilitySum - 1) > probabilityTolerance) {
      throw new Error("WALK_FORWARD_PROBABILITIES_DO_NOT_SUM_TO_ONE_ROW_" + rowNumber);
    }

    const modelEventKey = modelId + "|" + eventId;
    if (seenModelEvents.has(modelEventKey)) {
      throw new Error("WALK_FORWARD_DUPLICATE_MODEL_EVENT_ROW_" + rowNumber);
    }
    seenModelEvents.add(modelEventKey);

    const record = {
      predictionId,
      eventId,
      modelId,
      correlationGroup,
      symbol,
      timeframe,
      regime,
      issuedAtMs,
      modelTrainedAtMs,
      trainingDataAvailableThroughAtMs,
      targetStartAtMs,
      targetEndAtMs,
      outcomeObservedAtMs,
      probabilityUp: probabilityUp / probabilitySum,
      probabilityFlat: probabilityFlat / probabilitySum,
      probabilityDown: probabilityDown / probabilitySum,
      actualOutcome,
      outcomeSource
    };

    const context = eventContextKey(record);
    const previousContext = eventContexts.get(eventId);
    if (previousContext && previousContext !== context) {
      throw new Error("WALK_FORWARD_EVENT_CONTEXT_MISMATCH_" + eventId);
    }
    eventContexts.set(eventId, context);
    normalizedRecords.push(record);
  }

  return normalizedRecords;
}

function eventRows(records) {
  const byId = new Map();
  for (const record of records) {
    if (!byId.has(record.eventId)) byId.set(record.eventId, record);
  }
  return [...byId.values()].sort((a, b) => a.issuedAtMs - b.issuedAtMs);
}

function sameMarketBucket(a, b) {
  return a.symbol === b.symbol && a.timeframe === b.timeframe && a.regime === b.regime;
}

function baselineFor(testRecord, trainingEvents, config) {
  const exact = trainingEvents.filter(row => sameMarketBucket(row, testRecord));
  const instrumentTimeframe = trainingEvents.filter(row =>
    row.symbol === testRecord.symbol && row.timeframe === testRecord.timeframe
  );
  let selected = exact;
  let scope = "SYMBOL_TIMEFRAME_REGIME";
  if (selected.length < config.minBaselineEvents) {
    selected = instrumentTimeframe;
    scope = "SYMBOL_TIMEFRAME";
  }
  if (selected.length < config.minBaselineEvents) {
    selected = trainingEvents;
    scope = "GLOBAL_TRAINING_HISTORY";
  }

  const counts = { UP: 0, FLAT: 0, DOWN: 0 };
  for (const row of selected) counts[row.actualOutcome] += 1;
  const alpha = config.laplaceAlpha;
  const denominator = selected.length + alpha * OUTCOMES.length;
  const probabilities = OUTCOMES.map(label => (counts[label] + alpha) / denominator);
  return { probabilities, scope, baselineEvents: selected.length };
}

function predictedClass(probabilities) {
  let best = 0;
  for (let index = 1; index < probabilities.length; index += 1) {
    if (probabilities[index] > probabilities[best]) best = index;
  }
  return OUTCOMES[best];
}

function scoreProbabilities(rows, probabilitySelector) {
  let brierTotal = 0;
  let logLossTotal = 0;
  const confusion = Object.fromEntries(OUTCOMES.map(actual => [
    actual,
    Object.fromEntries(OUTCOMES.map(predicted => [predicted, 0]))
  ]));

  for (const row of rows) {
    const probabilities = probabilitySelector(row);
    const actualIndex = CLASS_INDEX[row.actualOutcome];
    for (let index = 0; index < OUTCOMES.length; index += 1) {
      const target = index === actualIndex ? 1 : 0;
      brierTotal += (probabilities[index] - target) ** 2;
    }
    logLossTotal -= Math.log(Math.max(1e-15, probabilities[actualIndex]));
    confusion[row.actualOutcome][predictedClass(probabilities)] += 1;
  }

  const sampleCount = rows.length;
  let correct = 0;
  let total = 0;
  const observedRecalls = [];
  const f1Scores = [];
  const perClass = {};

  for (const actual of OUTCOMES) {
    const truePositive = confusion[actual][actual];
    const actualCount = OUTCOMES.reduce((sum, predicted) => sum + confusion[actual][predicted], 0);
    const predictedCount = OUTCOMES.reduce((sum, label) => sum + confusion[label][actual], 0);
    const falseNegative = actualCount - truePositive;
    const falsePositive = predictedCount - truePositive;
    const recall = actualCount ? truePositive / actualCount : null;
    const precision = predictedCount ? truePositive / predictedCount : 0;
    const f1 = precision + (recall ?? 0)
      ? (2 * precision * (recall ?? 0)) / (precision + (recall ?? 0))
      : 0;
    if (actualCount) observedRecalls.push(recall);
    f1Scores.push(f1);
    perClass[actual] = {
      support: actualCount,
      precision: Number(precision.toFixed(6)),
      recall: recall === null ? null : Number(recall.toFixed(6)),
      f1: Number(f1.toFixed(6))
    };
    correct += truePositive;
    total += actualCount;
  }

  return {
    sampleCount,
    accuracy: sampleCount ? correct / sampleCount : null,
    balancedAccuracy: observedRecalls.length
      ? observedRecalls.reduce((sum, value) => sum + value, 0) / observedRecalls.length
      : null,
    macroF1: f1Scores.reduce((sum, value) => sum + value, 0) / OUTCOMES.length,
    brierScore: sampleCount ? brierTotal / sampleCount : null,
    logLoss: sampleCount ? logLossTotal / sampleCount : null,
    confusionMatrix: confusion,
    perClass
  };
}

function safeSkill(modelScore, baselineScore) {
  if (!finite(modelScore) || !finite(baselineScore) || baselineScore <= 0) return null;
  return 1 - modelScore / baselineScore;
}

function groupKey(record) {
  return [record.modelId, record.symbol, record.timeframe, record.regime].join("|");
}

function summarizeRows(rows) {
  const modelMetrics = scoreProbabilities(rows, row => row.probabilities);
  const baselineMetrics = scoreProbabilities(rows, row => row.baselineProbabilities);
  const baselineScopes = {};
  for (const row of rows) baselineScopes[row.baselineScope] = (baselineScopes[row.baselineScope] || 0) + 1;

  return {
    modelId: rows[0].modelId,
    correlationGroup: rows[0].correlationGroup,
    symbol: rows[0].symbol,
    timeframe: rows[0].timeframe,
    regime: rows[0].regime,
    model: modelMetrics,
    baseline: baselineMetrics,
    brierSkillScore: safeSkill(modelMetrics.brierScore, baselineMetrics.brierScore),
    logLossSkill: safeSkill(modelMetrics.logLoss, baselineMetrics.logLoss),
    baselineScopes
  };
}

export function runWalkForwardBenchmark(records, options = {}) {
  const config = { ...DEFAULTS, ...options };
  for (const key of ["minTrainEvents", "minTestPredictions", "minBaselineEvents", "testWindowDays", "stepDays"]) {
    if (!Number.isInteger(config[key]) || config[key] < 1) {
      throw new Error("WALK_FORWARD_CONFIG_INVALID_" + key);
    }
  }
  if (config.stepDays < config.testWindowDays) {
    throw new Error("WALK_FORWARD_TEST_WINDOWS_MUST_NOT_OVERLAP");
  }
  if (!finite(config.embargoMinutes) || config.embargoMinutes < 0
    || !finite(config.laplaceAlpha) || config.laplaceAlpha <= 0) {
    throw new Error("WALK_FORWARD_CONFIG_INVALID_EMBARGO_OR_SMOOTHING");
  }

  const rows = validatePredictionRecords(records, config);
  const events = eventRows(rows);
  const embargoMs = config.embargoMinutes * 60_000;
  const testWindowMs = config.testWindowDays * DAY_MS;
  const stepMs = config.stepDays * DAY_MS;
  const foldResults = [];
  const scoredRows = [];
  let purgedUnsettledEventCount = 0;

  const firstCandidateIndex = events.findIndex((event, index) => {
    const start = event.issuedAtMs;
    const availableTraining = events.filter(candidate =>
      candidate.issuedAtMs < start && candidate.outcomeObservedAtMs <= start - embargoMs
    );
    return availableTraining.length >= config.minTrainEvents;
  });

  if (firstCandidateIndex < 0) {
    return {
      schemaVersion: "kingbot-walk-forward-benchmark-v1",
      mode: "RESEARCH_ONLY",
      decision: "INSUFFICIENT_HISTORY",
      eventCount: events.length,
      predictionCount: rows.length,
      foldCount: 0,
      modelGroups: [],
      folds: [],
      reasons: ["INSUFFICIENT_COMPLETED_TRAINING_EVENTS"],
      canPromoteModel: false,
      canGenerateTradeSignal: false,
      canPlaceOrder: false
    };
  }

  const firstTestStart = events[firstCandidateIndex].issuedAtMs;
  const lastIssuedAt = events[events.length - 1].issuedAtMs;
  for (let testStart = firstTestStart; testStart <= lastIssuedAt; testStart += stepMs) {
    const testEnd = testStart + testWindowMs;
    const candidateTraining = events.filter(event => event.issuedAtMs < testStart);
    const training = candidateTraining.filter(event =>
      event.outcomeObservedAtMs <= testStart - embargoMs
    );
    const purged = candidateTraining.length - training.length;
    const testEvents = events.filter(event =>
      event.issuedAtMs >= testStart && event.issuedAtMs < testEnd
    );
    if (training.length < config.minTrainEvents || testEvents.length === 0) continue;

    const testEventIds = new Set(testEvents.map(event => event.eventId));
    const testRows = rows.filter(row => testEventIds.has(row.eventId));
    const baselineCache = new Map();
    const scoredThisFold = [];

    for (const row of testRows) {
      const cacheKey = [
        row.symbol, row.timeframe, row.regime
      ].join("|");
      if (!baselineCache.has(cacheKey)) {
        baselineCache.set(cacheKey, baselineFor(row, training, config));
      }
      const baseline = baselineCache.get(cacheKey);
      scoredThisFold.push({
        ...row,
        probabilities: [row.probabilityUp, row.probabilityFlat, row.probabilityDown],
        baselineProbabilities: baseline.probabilities,
        baselineScope: baseline.scope,
        baselineEvents: baseline.baselineEvents
      });
    }

    const foldGroups = new Map();
    for (const row of scoredThisFold) {
      const key = groupKey(row);
      if (!foldGroups.has(key)) foldGroups.set(key, []);
      foldGroups.get(key).push(row);
    }

    const includedGroups = [];
    for (const [key, groupRows] of foldGroups) {
      if (groupRows.length < config.minTestPredictions) continue;
      scoredRows.push(...groupRows);
      includedGroups.push({
        key,
        sampleCount: groupRows.length,
        metrics: summarizeRows(groupRows)
      });
    }

    purgedUnsettledEventCount += purged;
    foldResults.push({
      fold: foldResults.length + 1,
      testStart: new Date(testStart).toISOString(),
      testEndExclusive: new Date(testEnd).toISOString(),
      trainingEventCount: training.length,
      candidatePriorEventCount: candidateTraining.length,
      purgedUnsettledEventCount: purged,
      testEventCount: testEvents.length,
      scoredPredictionCount: includedGroups.reduce((sum, group) => sum + group.sampleCount, 0),
      modelGroups: includedGroups
    });
  }

  const aggregateGroups = new Map();
  for (const row of scoredRows) {
    const key = groupKey(row);
    if (!aggregateGroups.has(key)) aggregateGroups.set(key, []);
    aggregateGroups.get(key).push(row);
  }
  const modelGroups = [...aggregateGroups.values()]
    .map(summarizeRows)
    .sort((a, b) => a.modelId.localeCompare(b.modelId)
      || a.symbol.localeCompare(b.symbol)
      || a.timeframe.localeCompare(b.timeframe)
      || a.regime.localeCompare(b.regime));

  return {
    schemaVersion: "kingbot-walk-forward-benchmark-v1",
    mode: "RESEARCH_ONLY",
    decision: modelGroups.length ? "EVALUATED_NO_PROMOTION" : "INSUFFICIENT_TEST_PREDICTIONS",
    eventCount: events.length,
    predictionCount: rows.length,
    scoredPredictionCount: scoredRows.length,
    foldCount: foldResults.length,
    totalPurgedUnsettledEventCount: purgedUnsettledEventCount,
    modelGroups,
    folds: foldResults,
    reasons: modelGroups.length ? [] : ["NO_MODEL_GROUP_REACHED_MINIMUM_TEST_SAMPLE"],
    canPromoteModel: false,
    canGenerateTradeSignal: false,
    canPlaceOrder: false
  };
}

export async function runBenchmarkFile({ inputPath, outputPath, options = {} }) {
  if (!inputPath || !outputPath) throw new Error("WALK_FORWARD_INPUT_AND_OUTPUT_REQUIRED");
  const input = JSON.parse(await readFile(inputPath, "utf8"));
  const report = runWalkForwardBenchmark(input.records, { ...input.options, ...options });
  await writeFile(outputPath, JSON.stringify(report, null, 2) + "\n", "utf8");
  return report;
}
