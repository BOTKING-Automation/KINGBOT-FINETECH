import test from "node:test";
import assert from "node:assert/strict";
import { evaluateRisk } from "../src/risk-engine.js";

const safeMarket = {
  equity: 10000,
  dayStartEquity: 10000,
  peakEquity: 10000,
  openPositions: 0,
  requestedRiskPct: 0.5,
  spread: 0.1,
  atr: 1,
  dataAgeMs: 500,
  consecutiveLosses: 0
};

test("blocks risk authorization when market-data age is missing or null", () => {
  for (const dataAgeMs of [undefined, null, ""]) {
    const result = evaluateRisk({ ...safeMarket, dataAgeMs });
    assert.equal(result.allowed, false);
    assert.ok(result.blockedReasons.includes("STALE_MARKET_DATA"));
  }
});

test("blocks the spread gate when ATR is missing or invalid", () => {
  const result = evaluateRisk({ ...safeMarket, atr: null });
  assert.equal(result.allowed, false);
  assert.ok(result.blockedReasons.includes("SPREAD_DATA_UNAVAILABLE"));
  assert.ok(result.blockedReasons.includes("SPREAD_FILTER"));
});

test("blocks negative or non-finite spread measurements", () => {
  for (const spread of [-0.1, Infinity, undefined, null, ""]) {
    const result = evaluateRisk({ ...safeMarket, spread });
    assert.equal(result.allowed, false);
    assert.ok(result.blockedReasons.includes("SPREAD_DATA_UNAVAILABLE"));
  }
});

test("only allows spread/ATR bypass when the provider-specific skip is explicit", () => {
  const result = evaluateRisk({
    ...safeMarket,
    spread: undefined,
    atr: undefined,
    skipSpreadAtr: true
  });
  assert.equal(result.allowed, true);
  assert.ok(!result.blockedReasons.includes("SPREAD_DATA_UNAVAILABLE"));
});

test("continues to enforce spread/ATR ratio when market measurements are present", () => {
  const result = evaluateRisk({ ...safeMarket, spread: 0.5, atr: 1 });
  assert.equal(result.allowed, false);
  assert.ok(result.blockedReasons.includes("SPREAD_FILTER"));
});
