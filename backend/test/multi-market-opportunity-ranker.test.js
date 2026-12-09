import assert from "node:assert/strict";
import test from "node:test";
import { rankMarketOpportunities } from "../src/multi-market-opportunity-ranker.js";

function readyRow(symbol, overrides = {}) {
  return {
    symbol,
    quote: {
      available: true, timestampVerified: true, venueAgeMs: 250,
      price: 2000, bid: 1999.9, ask: 2000.1, source: "test-feed"
    },
    multiTimeframeVerified: true,
    entryDecision: {
      signal: "ENTRY_CONFIRMING", entryEligible: true, side: "BUY",
      entry: 2000.1, sl: 1998.1, tp1: 2002.1, tp2: 2004.1,
      riskReward: 2, confluenceScore: 100, spreadAtrRatio: 0.05,
      gates: { trend: true, structure: true, trigger: true, spread: true },
      timeframeStack: ["1d", "4h", "1h", "15m", "5m"],
      reason: "Verified test setup.",
      councilApproval: { approved: true, state: "BUY", selectedEngine: "smc-pro" }
    },
    ...overrides
  };
}

test("ranks only fully verified, council-approved candidates", () => {
  const result = rankMarketOpportunities([
    readyRow("XAUUSD"),
    readyRow("EURUSD", { entryDecision: {
      ...readyRow("EURUSD").entryDecision,
      councilApproval: { approved: false, state: "WAIT", selectedEngine: null }
    } })
  ]);
  assert.equal(result.rankedOpportunities.length, 1);
  assert.equal(result.rankedOpportunities[0].symbol, "XAUUSD");
  assert.equal(result.watchlist[0].status, "COUNCIL_REJECTED");
  assert.equal(result.executionAuthority, "NONE");
});

test("better spread and venue freshness improve rank without changing risk levels", () => {
  const better = readyRow("XAUUSD");
  const weaker = readyRow("EURUSD", {
    quote: { available: true, timestampVerified: true, venueAgeMs: 1800, price: 2000, bid: 1999.8, ask: 2000.2 },
    entryDecision: { ...readyRow("EURUSD").entryDecision, spreadAtrRatio: 0.11 }
  });
  const result = rankMarketOpportunities([weaker, better]);
  assert.deepEqual(result.rankedOpportunities.map(row => row.symbol), ["XAUUSD", "EURUSD"]);
  assert.equal(result.rankedOpportunities[0].sl, 1998.1);
  assert.equal(result.rankedOpportunities[0].rankingScoreMeaning.includes("not a probability"), true);
});

test("stale, one-sided and unapproved data are watchlist-only with no entry prices", () => {
  const stale = readyRow("GBPUSD", {
    quote: { available: true, timestampVerified: true, venueAgeMs: 4000, price: 1.2, bid: 1.19, ask: 1.21 }
  });
  const oneSided = readyRow("USDJPY", {
    quote: { available: true, timestampVerified: false, venueAgeMs: 100, price: 150, bid: null, ask: null }
  });
  const result = rankMarketOpportunities([stale, oneSided]);
  assert.equal(result.rankedOpportunities.length, 0);
  assert.equal(result.watchlist.length, 2);
  assert.ok(result.watchlist.every(row => row.entry === null && row.sl === null && row.tp2 === null));
  assert.ok(result.watchlist.every(row => row.status === "DATA_INSUFFICIENT"));
});

test("malformed price geometry and reward/risk below 1.8 never qualify", () => {
  const malformed = readyRow("BTCUSD", {
    entryDecision: { ...readyRow("BTCUSD").entryDecision, sl: 2001, riskReward: 2 }
  });
  const weakRR = readyRow("XAUUSD", {
    entryDecision: { ...readyRow("XAUUSD").entryDecision, riskReward: 1.5 }
  });
  const result = rankMarketOpportunities([malformed, weakRR]);
  assert.equal(result.rankedOpportunities.length, 0);
  assert.ok(result.watchlist.every(row => row.entry === null));
});
