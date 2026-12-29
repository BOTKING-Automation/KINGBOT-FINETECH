import test from "node:test";
import assert from "node:assert/strict";
import { runWalkForwardBenchmark, validatePredictionRecords } from "./walk_forward_benchmark.mjs";

const DAY = 86_400_000;
const iso = value => new Date(value).toISOString();

function makeRecords({ eventCount = 100, observationDelayDays = 0 } = {}) {
  const start = Date.parse("2026-01-01T09:00:00Z");
  const outcomes = ["UP", "DOWN", "FLAT"];
  const records = [];

  for (let index = 0; index < eventCount; index += 1) {
    const issued = start + index * DAY;
    const actualOutcome = outcomes[index % outcomes.length];
    const targetStart = issued + 60_000;
    const targetEnd = issued + 120_000;
    const observed = targetEnd + observationDelayDays * DAY;
    const correctProbabilities = actualOutcome === "UP"
      ? [0.80, 0.10, 0.10]
      : actualOutcome === "FLAT"
        ? [0.10, 0.80, 0.10]
        : [0.10, 0.10, 0.80];

    for (const model of [
      { modelId: "temporal-good-v1", correlationGroup: "temporal-family", probabilities: correctProbabilities },
      { modelId: "baseline-like-v1", correlationGroup: "tree-family", probabilities: [0.34, 0.33, 0.33] }
    ]) {
      records.push({
        predictionId: model.modelId + "-" + index,
        eventId: "event-" + index,
        modelId: model.modelId,
        correlationGroup: model.correlationGroup,
        symbol: "XAUUSD",
        timeframe: "5m",
        regime: "TREND_UP",
        issuedAt: iso(issued),
        modelTrainedAt: iso(issued - 60_000),
        trainingDataAvailableThroughAt: iso(issued - DAY),
        targetStartAt: iso(targetStart),
        targetEndAt: iso(targetEnd),
        outcomeObservedAt: iso(observed),
        probabilityUp: model.probabilities[0],
        probabilityFlat: model.probabilities[1],
        probabilityDown: model.probabilities[2],
        actualOutcome,
        outcomeVerified: true,
        outcomeSource: "VERIFIED_HISTORICAL_CANDLE_LABEL"
      });
    }
  }
  return records;
}

const options = {
  minTrainEvents: 20,
  minTestPredictions: 5,
  minBaselineEvents: 10,
  testWindowDays: 10,
  stepDays: 10
};

test("walk-forward benchmark scores forecasts only after earlier training labels are observable", () => {
  const report = runWalkForwardBenchmark(makeRecords(), options);
  assert.equal(report.mode, "RESEARCH_ONLY");
  assert.equal(report.canPromoteModel, false);
  assert.equal(report.canGenerateTradeSignal, false);
  assert.equal(report.canPlaceOrder, false);
  assert.ok(report.foldCount >= 5);
  assert.ok(report.scoredPredictionCount > 0);

  const strong = report.modelGroups.find(group => group.modelId === "temporal-good-v1");
  assert.ok(strong);
  assert.ok(strong.model.brierScore < strong.baseline.brierScore);
  assert.ok(strong.brierSkillScore > 0);
  assert.equal(strong.model.sampleCount, report.scoredPredictionCount / 2);
});

test("purges prior events whose verified outcomes were not yet observable at the fold boundary", () => {
  const report = runWalkForwardBenchmark(
    makeRecords({ observationDelayDays: 15 }),
    options
  );
  assert.ok(report.totalPurgedUnsettledEventCount > 0);
  assert.ok(report.folds.some(fold => fold.purgedUnsettledEventCount > 0));
});

test("rejects model training completed after forecast issuance", () => {
  const rows = makeRecords({ eventCount: 30 });
  rows[0].modelTrainedAt = "2026-01-02T00:00:00Z";
  assert.throws(() => validatePredictionRecords(rows), /MODEL_TRAINED_AFTER_FORECAST/);
});

test("rejects training data that was not yet available at forecast issuance", () => {
  const rows = makeRecords({ eventCount: 30 });
  rows[0].trainingDataAvailableThroughAt = "2026-01-02T00:00:00Z";
  assert.throws(() => validatePredictionRecords(rows), /TRAINING_DATA_CUTOFF_AFTER_FORECAST/);
});

test("rejects unverified actual outcomes", () => {
  const rows = makeRecords({ eventCount: 30 });
  rows[0].outcomeVerified = false;
  assert.throws(() => validatePredictionRecords(rows), /OUTCOME_NOT_VERIFIED/);
});

test("rejects timestamps without explicit timezone offsets", () => {
  const rows = makeRecords({ eventCount: 30 });
  rows[0].issuedAt = "2026-01-01T09:00:00";
  assert.throws(() => validatePredictionRecords(rows), /TIMEZONE_REQUIRED_issuedAt/);
});

test("rejects probabilities that do not sum to one", () => {
  const rows = makeRecords({ eventCount: 30 });
  rows[0].probabilityUp = 0.8;
  rows[0].probabilityFlat = 0.1;
  rows[0].probabilityDown = 0.2;
  assert.throws(() => validatePredictionRecords(rows), /DO_NOT_SUM_TO_ONE/);
});

test("rejects duplicate model forecasts for the same event", () => {
  const rows = makeRecords({ eventCount: 30 });
  rows[1] = { ...rows[0], predictionId: "different-prediction-id" };
  assert.throws(() => validatePredictionRecords(rows), /DUPLICATE_MODEL_EVENT/);
});

test("rejects inconsistent outcomes or provenance for a shared event", () => {
  const rows = makeRecords({ eventCount: 30 });
  rows[1].outcomeSource = "DIFFERENT_LABEL_SOURCE";
  assert.throws(() => validatePredictionRecords(rows), /EVENT_CONTEXT_MISMATCH/);
});

test("requires a stable correlation lineage for each model identifier", () => {
  const rows = makeRecords({ eventCount: 30 });
  rows[2].correlationGroup = "unrelated-lineage";
  assert.throws(() => validatePredictionRecords(rows), /MODEL_CORRELATION_GROUP_MISMATCH/);
});

test("rejects non-chronological prediction archives", () => {
  const rows = makeRecords({ eventCount: 30 });
  [rows[0], rows[2]] = [rows[2], rows[0]];
  assert.throws(() => validatePredictionRecords(rows), /RECORDS_NOT_CHRONOLOGICAL/);
});

test("returns insufficient history rather than scoring without a warm-up sample", () => {
  const report = runWalkForwardBenchmark(makeRecords({ eventCount: 15 }), options);
  assert.equal(report.decision, "INSUFFICIENT_HISTORY");
  assert.equal(report.foldCount, 0);
  assert.equal(report.canPromoteModel, false);
});

test("rejects overlapping walk-forward test windows", () => {
  assert.throws(
    () => runWalkForwardBenchmark(makeRecords(), { ...options, stepDays: 5 }),
    /TEST_WINDOWS_MUST_NOT_OVERLAP/
  );
});
