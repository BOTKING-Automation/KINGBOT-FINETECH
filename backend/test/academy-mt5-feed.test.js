import test from "node:test";
import assert from "node:assert/strict";
import { validateAcademyMarketPayload } from "../src/academy-mt5-feed.js";

function validPayload() {
  const makeRows = () => [
    { time: 1700000000, open: 2000.0, high: 2001.0, low: 1999.0, close: 2000.5, tickVolume: 100, closed: true },
    { time: 1700000060, open: 2000.5, high: 2002.0, low: 2000.0, close: 2001.5, tickVolume: 110, closed: true }
  ];
  return {
    market: "XAUUSD",
    brokerSymbol: "XAUUSDm",
    quote: { bid: 2000.0, ask: 2000.2, timeMsc: Date.now(), spreadPoints: 20, point: 0.01, digits: 2 },
    specs: { point: 0.01, tickSize: 0.01, tickValue: 1, contractSize: 100, digits: 2, stopsLevel: 0 },
    candles: { M1: makeRows(), M5: makeRows(), M15: makeRows(), H1: makeRows(), H4: makeRows(), D1: makeRows() },
    health: { terminalConnected: true }
  };
}

test("accepts a well-formed closed-candle XAUUSD feed", () => {
  const result = validateAcademyMarketPayload(validPayload());
  assert.equal(result.ok, true);
  assert.equal(result.brokerSymbol, "XAUUSDm");
  assert.deepEqual(Object.keys(result.timeframeCounts).sort(), ["D1", "H1", "H4", "M1", "M15", "M5"]);
});

test("rejects a non-XAUUSD market", () => {
  const payload = validPayload();
  payload.market = "EURUSD";
  assert.equal(validateAcademyMarketPayload(payload).error, "MARKET_NOT_ALLOWED");
});

test("rejects a forming candle", () => {
  const payload = validPayload();
  payload.candles.M5[1].closed = false;
  assert.equal(validateAcademyMarketPayload(payload).error, "CANDLE_NOT_CLOSED_M5");
});

test("rejects invalid OHLC relationships", () => {
  const payload = validPayload();
  payload.candles.H1[0].low = 2001.0;
  assert.equal(validateAcademyMarketPayload(payload).error, "CANDLE_OHLC_INVALID_H1");
});
