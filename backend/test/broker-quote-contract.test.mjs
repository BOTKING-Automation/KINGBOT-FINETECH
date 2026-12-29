import test from "node:test";
import assert from "node:assert/strict";
import { validateBrokerExecutionQuote, sourceQuoteTimestampMs } from "../src/broker-quote-contract.js";

test("accepts a fresh timestamped broker bid/ask quote", () => {
  const now = 1_800_000_000_000;
  const result = validateBrokerExecutionQuote({
    symbol: "XAUUSD", bid: 4300.1, ask: 4300.3, time: new Date(now - 300).toISOString()
  }, { now, maxAgeMs: 5000 });
  assert.equal(result.ok, true);
  assert.ok(Math.abs(result.quote.spread - 0.2) < 1e-9);
  assert.equal(result.quote.quoteRole, "BROKER_EXECUTION");
});

test("rejects a broker quote without a provider timestamp", () => {
  assert.deepEqual(
    validateBrokerExecutionQuote({ bid: 4300.1, ask: 4300.3 }, { now: 1_800_000_000_000 }),
    { ok: false, reason: "BROKER_QUOTE_TIMESTAMP_MISSING" }
  );
});

test("rejects future-dated broker prices", () => {
  const now = 1_800_000_000_000;
  const result = validateBrokerExecutionQuote({
    bid: 4300.1, ask: 4300.3, timestamp: now + 5000
  }, { now });
  assert.equal(result.ok, false);
  assert.equal(result.reason, "FUTURE_DATED_BROKER_QUOTE");
});

test("rejects stale quotes even when they contain valid bid and ask", () => {
  const now = 1_800_000_000_000;
  const result = validateBrokerExecutionQuote({
    bid: 4300.1, ask: 4300.3, timestamp: now - 20_000
  }, { now, maxAgeMs: 5000 });
  assert.equal(result.ok, false);
  assert.equal(result.reason, "STALE_BROKER_QUOTE");
});

test("supports epoch seconds and epoch milliseconds without conflating them", () => {
  assert.equal(sourceQuoteTimestampMs(1_800_000_000), 1_800_000_000_000);
  assert.equal(sourceQuoteTimestampMs(1_800_000_000_000), 1_800_000_000_000);
});
