import test from "node:test";
import assert from "node:assert/strict";
import { evaluateMetaIntelligence } from "./meta_intelligence.mjs";

const asOf = "2026-12-29T10:00:00+03:00";
const market = {
  regime: "TREND_UP",
  dataFresh: true,
  timestampsAligned: true,
  spreadToAtr: 0.08,
};

function forecast(modelId, correlationGroup, probabilityUp, overrides = {}) {
  return {
    modelId,
    correlationGroup,
    probabilityUp,
    validation: {
      outOfSample: true,
      independentHoldout: true,
      sampleCount: 400,
      brierSkillScore: 0.18,
      calibrationError: 0.035,
      regime: "TREND_UP",
      windowEnd: "2026-12-28T16:00:00+03:00",
      ...overrides,
    },
  };
}

test("returns a BUY candidate when independent, validated groups agree", () => {
  const result = evaluateMetaIntelligence({
    forecasts: [
      forecast("smc-v2", "price-action", 0.79),
      forecast("breakout-v4", "volatility-breakout", 0.74),
      forecast("trend-v3", "trend-following", 0.72),
    ],
    market,
    asOf,
  });

  assert.equal(result.decision, "BUY_CANDIDATE");
  assert.equal(result.independentGroupCount, 3);
  assert.equal(result.independentGroupAgreement, 1);
  assert.equal(result.canGenerateTradeSignal, false);
  assert.equal(result.canPlaceOrder, false);
});

test("correlated specialists cannot manufacture independent group diversity", () => {
  const result = evaluateMetaIntelligence({
    forecasts: [
      forecast("smc-v1", "same-model-family", 0.82),
      forecast("smc-v2", "same-model-family", 0.80),
      forecast("smc-v3", "same-model-family", 0.78),
    ],
    market,
    asOf,
  });

  assert.equal(result.decision, "WAIT");
  assert.ok(result.reasons.includes("INDEPENDENT_MODEL_GROUPS_INSUFFICIENT"));
  assert.equal(result.independentGroupCount, 1);
});

test("rejects forecasts without independent out-of-sample evidence", () => {
  const result = evaluateMetaIntelligence({
    forecasts: [
      forecast("model-a", "family-a", 0.80, { independentHoldout: false }),
      forecast("model-b", "family-b", 0.75, { sampleCount: 12 }),
    ],
    market,
    asOf,
  });

  assert.equal(result.decision, "WAIT");
  assert.equal(result.excluded.length, 2);
  assert.ok(result.excluded.some(item => item.reason === "INDEPENDENT_OUT_OF_SAMPLE_VALIDATION_REQUIRED"));
  assert.ok(result.excluded.some(item => item.reason === "VALIDATION_SAMPLE_COUNT_INSUFFICIENT"));
});

test("rejects stale validation and regime-mismatched forecasts", () => {
  const result = evaluateMetaIntelligence({
    forecasts: [
      forecast("stale", "family-a", 0.85, { windowEnd: "2026-08-01T00:00:00Z" }),
      forecast("wrong-regime", "family-b", 0.78, { regime: "RANGE" }),
    ],
    market,
    asOf,
  });

  assert.equal(result.decision, "WAIT");
  assert.ok(result.excluded.some(item => item.reason === "VALIDATION_EVIDENCE_STALE"));
  assert.ok(result.excluded.some(item => item.reason === "VALIDATION_REGIME_MISMATCH"));
});

test("fails closed when market data is stale or trading costs are excessive", () => {
  const stale = evaluateMetaIntelligence({
    forecasts: [forecast("a", "a", 0.8), forecast("b", "b", 0.8)],
    market: { ...market, dataFresh: false },
    asOf,
  });
  const expensive = evaluateMetaIntelligence({
    forecasts: [forecast("a", "a", 0.8), forecast("b", "b", 0.8)],
    market: { ...market, spreadToAtr: 0.6 },
    asOf,
  });

  assert.equal(stale.decision, "WAIT");
  assert.ok(stale.reasons.includes("MARKET_DATA_NOT_CONFIRMED_FRESH"));
  assert.equal(expensive.decision, "WAIT");
  assert.ok(expensive.reasons.includes("SPREAD_TO_ATR_ABOVE_LIMIT"));
});

test("returns WAIT when independent groups strongly contradict each other", () => {
  const result = evaluateMetaIntelligence({
    forecasts: [
      forecast("bull", "bull-family", 0.91),
      forecast("bear", "bear-family", 0.12),
      forecast("neutral", "neutral-family", 0.54),
    ],
    market,
    asOf,
  });

  assert.equal(result.decision, "WAIT");
  assert.ok(result.reasons.includes("ENSEMBLE_EDGE_BELOW_DECISION_THRESHOLD") || result.reasons.includes("INDEPENDENT_GROUP_DISPERSION_TOO_HIGH"));
});

test("rejects duplicate model identifiers rather than double-counting them", () => {
  const result = evaluateMetaIntelligence({
    forecasts: [
      forecast("duplicate", "family-a", 0.84),
      forecast("duplicate", "family-b", 0.86),
      forecast("independent", "family-c", 0.78),
    ],
    market,
    asOf,
  });

  assert.equal(result.decision, "WAIT");
  assert.equal(result.excluded.filter(item => item.reason === "DUPLICATE_MODEL_ID").length, 2);
});

test("requires explicit correlation lineage instead of assuming models are independent", () => {
  const result = evaluateMetaIntelligence({
    forecasts: [
      { ...forecast("model-a", "family-a", 0.8), correlationGroup: undefined },
      forecast("model-b", "family-b", 0.8),
    ],
    market,
    asOf,
  });

  assert.equal(result.decision, "WAIT");
  assert.ok(result.excluded.some(item => item.reason === "CORRELATION_GROUP_MISSING"));
});