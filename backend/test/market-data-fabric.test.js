import test from "node:test";
import assert from "node:assert/strict";
import { MarketDataFabric, classifyMarketSymbol, normalizeMarketSymbol } from "../src/market-data-fabric.js";

test("normalizes provider aliases without changing existing USDT market ids", () => {
  assert.equal(normalizeMarketSymbol("XAU/USD"), "XAUUSD");
  assert.equal(normalizeMarketSymbol("gold"), "XAUUSD");
  assert.equal(normalizeMarketSymbol("BTC/USD"), "BTCUSD");
  assert.equal(normalizeMarketSymbol("BTCUSDT"), "BTCUSDT");
});

test("classifies core market families", () => {
  assert.equal(classifyMarketSymbol("XAUUSD"), "metals");
  assert.equal(classifyMarketSymbol("EURUSD"), "forex");
  assert.equal(classifyMarketSymbol("BTCUSDT"), "crypto");
  assert.equal(classifyMarketSymbol("SPX"), "indices");
  assert.equal(classifyMarketSymbol("AAPL"), "stocks");
});

test("prefers the persistent Deriv stream for XAUUSD over the Gold API reference", async () => {
  const fabric = new MarketDataFabric({
    goldFeed: { async getQuote() { return { symbol: "XAUUSD", price: 4142.25, timestamp: Date.now(), available: true, source: "test-gold", provider: "gold-api.com" }; } },
    twelveData: { enabled: false },
    derivFeed: { async getQuote() { return { symbol: "XAUUSD", price: 4143.50, bid: 4143.40, ask: 4143.60, epoch: Math.floor(Date.now() / 1000), source: "deriv-shared-live-feed" }; } }
  });

  const quote = await fabric.getQuote("XAUUSD");
  assert.equal(quote.ok, true);
  assert.equal(quote.symbol, "XAUUSD");
  assert.equal(quote.provider, "deriv");
  assert.equal(quote.quoteMode, "LIVE_WEBSOCKET");
  assert.equal(quote.verified, true);
  assert.equal(quote.fallbackUsed, false);
  assert.equal(quote.executionAuthorized, false);
});

test("uses Deriv as the primary live stream when Twelve Data is not configured", async () => {
  const fabric = new MarketDataFabric({
    twelveData: { enabled: false },
    derivFeed: {
      async getQuote() {
        return {
          price: 1.1723,
          bid: 1.1722,
          ask: 1.1724,
          epoch: Math.floor(Date.now() / 1000),
          source: "test-deriv"
        };
      }
    },
    goldFeed: { async getQuote() { throw new Error("not-gold"); } }
  });

  const quote = await fabric.getQuote("EURUSD");
  assert.equal(quote.ok, true);
  assert.equal(quote.symbol, "EURUSD");
  assert.equal(quote.provider, "deriv");
  assert.equal(quote.quoteMode, "LIVE_WEBSOCKET");
  assert.equal(quote.fallbackUsed, false);
  assert.deepEqual(quote.failedProviders, []);
});

test("uses timestamped Twelve Data WebSocket quotes before Binance snapshots for crypto", async () => {
  const fabric = new MarketDataFabric({
    twelveData: {
      enabled: true,
      async latestQuotes(_symbols, options) {
        assert.deepEqual(options, { allowRestFallback: false });
        return [{ symbol: "BTCUSD", price: 67500, bid: 67499, ask: 67501, timestamp: Date.now(), source: "Twelve Data WebSocket", quoteMode: "LIVE_WEBSOCKET", available: true }];
      }
    },
    derivFeed: { async getQuote() { throw new Error("DERIV_NOT_USED_FOR_CRYPTO"); } },
    goldFeed: { async getQuote() { throw new Error("GOLD_NOT_USED_FOR_CRYPTO"); } }
  });
  const quote = await fabric.getQuote("BTCUSD");
  assert.equal(quote.ok, true);
  assert.equal(quote.provider, "twelve-data");
  assert.equal(quote.quoteMode, "LIVE_WEBSOCKET");
  assert.equal(quote.verified, true);
  assert.equal(quote.executionAuthorized, false);
});

test("fails closed when no provider returns a fresh quote", async () => {
  const fabric = new MarketDataFabric({
    twelveData: { enabled: false },
    derivFeed: {
      async getQuote() {
        throw new Error("NO_DERIV");
      }
    },
    goldFeed: { async getQuote() { throw new Error("NO_GOLD"); } },
    massiveApiKey: ""
  });

  const quote = await fabric.getQuote("EURUSD");
  assert.equal(quote.ok, false);
  assert.equal(quote.available, false);
  assert.equal(quote.verified, false);
  assert.equal(quote.executionAuthority, "NONE");
  assert.ok(Array.isArray(quote.failures));
  assert.ok(quote.failures.length >= 2);
});

test("does not invent a current timestamp when a provider omits source time", async () => {
  const fabric = new MarketDataFabric({
    goldFeed: { async getQuote() { return { symbol: "XAUUSD", price: 4142.25, available: true, source: "untimed-test", provider: "gold-api.com" }; } },
    twelveData: { enabled: false },
    derivFeed: { async getQuote() { throw new Error("NO_DERIV"); } }
  });
  const quote = await fabric.getQuote("XAUUSD");
  assert.equal(quote.ok, false);
  assert.equal(quote.available, false);
  assert.equal(quote.verified, false);
  assert.equal(quote.timestamp, null);
  assert.ok(quote.failures.some(item => item.error === "STALE_QUOTE"));
});

test("does not use Twelve Data REST fallback as a WebSocket live quote", async () => {
  let optionsSeen = null;
  const fabric = new MarketDataFabric({
    goldFeed: { async getQuote() { throw new Error("NO_GOLD"); } },
    twelveData: { enabled: true, async latestQuotes(_symbols, options) { optionsSeen = options; return [{ symbol: "EURUSD", price: 1.08, timestamp: Date.now(), available: true, quoteMode: "REFERENCE_SNAPSHOT" }]; } },
    derivFeed: { async getQuote() { throw new Error("NO_DERIV"); } }
  });
  const quote = await fabric.getQuote("EURUSD");
  assert.deepEqual(optionsSeen, { allowRestFallback: false });
  assert.equal(quote.ok, false);
});

test("snapshot exposes provider and verification counts", async () => {
  const fabric = new MarketDataFabric({
    twelveData: { enabled: false },
    derivFeed: {
      async getQuote(symbol) {
        return {
          price: symbol === "EURUSD" ? 1.17 : 1.08,
          epoch: Math.floor(Date.now() / 1000),
          source: "test-deriv"
        };
      }
    },
    goldFeed: { async getQuote() { throw new Error("NO_GOLD"); } }
  });

  const snapshot = await fabric.snapshot(["EURUSD", "GBPUSD"]);
  assert.equal(snapshot.requestedCount, 2);
  assert.equal(snapshot.liveCount, 2);
  assert.equal(snapshot.verifiedCount, 2);
  assert.equal(snapshot.executionAuthority, undefined);
});
