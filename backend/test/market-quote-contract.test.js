import test from "node:test";
import assert from "node:assert/strict";
import { normalizeMarketReferenceTick } from "../src/market-quote-contract.js";

test("accepts a fresh Deriv WebSocket tick using its provider epoch", () => {
  const now = 1_800_000_000_000;
  const result = normalizeMarketReferenceTick({
    symbol: "frxXAUUSD", price: 4321.25, bid: 4321.20, ask: 4321.30,
    epoch: now / 1000 - 0.2, receivedAt: now - 100,
    source: "deriv-shared-live-feed", provider: "deriv"
  }, { symbol: "XAUUSD", now, maxAgeMs: 5000 });
  assert.equal(result.ok, true);
  assert.equal(result.quote.symbol, "XAUUSD");
  assert.equal(result.quote.quoteRole, "MARKET_REFERENCE");
  assert.equal(result.quote.executionAuthorized, false);
  assert.equal(result.quote.quoteMode, "LIVE_WEBSOCKET");
});

test("accepts a timestamped Twelve Data WebSocket tick and preserves provider age", () => {
  const now = 1_800_000_000_000;
  const result = normalizeMarketReferenceTick({
    symbol: "XAUUSD", price: 4322.1, bid: 4322.0, ask: 4322.2,
    timestamp: now - 300, receivedAt: now - 100,
    source: "Twelve Data WebSocket", provider: "twelve-data"
  }, { symbol: "XAUUSD", now, maxAgeMs: 5000 });
  assert.equal(result.ok, true);
  assert.equal(result.quote.provider, "twelve-data");
  assert.equal(result.quote.ageMs, 300);
});

test("rejects a source tick without its own timestamp", () => {
  const result = normalizeMarketReferenceTick({ symbol: "XAUUSD", price: 4321.25, receivedAt: Date.now() });
  assert.equal(result.ok, false);
  assert.equal(result.error, "MARKET_TICK_SOURCE_TIMESTAMP_MISSING");
});

test("rejects stale provider ticks even when the local socket just received them", () => {
  const now = 1_800_000_000_000;
  const result = normalizeMarketReferenceTick({ symbol: "XAUUSD", price: 4321.25, epoch: now / 1000 - 20, receivedAt: now }, { symbol: "XAUUSD", now, maxAgeMs: 5000 });
  assert.equal(result.ok, false);
  assert.equal(result.error, "MARKET_TICK_STALE");
});

test("rejects provider timestamps materially in the future", () => {
  const now = 1_800_000_000_000;
  const result = normalizeMarketReferenceTick({ symbol: "XAUUSD", price: 4321.25, timestamp: now + 60000 }, { symbol: "XAUUSD", now });
  assert.equal(result.ok, false);
  assert.equal(result.error, "MARKET_TICK_SOURCE_TIMESTAMP_IN_FUTURE");
});
