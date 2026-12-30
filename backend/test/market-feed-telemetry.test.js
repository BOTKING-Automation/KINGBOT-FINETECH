import test from "node:test";
import assert from "node:assert/strict";
import { createMarketFeedTelemetry } from "../src/market-feed-telemetry.js";

test("reports provider age and transport p95/p99 for the rolling window", () => {
  const telemetry = createMarketFeedTelemetry({ windowMs: 60_000 });
  const now = 1_800_000_000_000;
  for (let i = 1; i <= 100; i++) {
    telemetry.record({
      provider: i % 2 ? "deriv" : "twelve-data",
      symbol: "XAUUSD",
      ageMs: i * 2,
      transportAgeMs: i
    }, now + i);
  }
  const result = telemetry.snapshot(now + 100);
  assert.equal(result.state, "RECEIVING_TICKS");
  assert.equal(result.sampleCount, 100);
  assert.equal(result.providerAgeMs.p95, 190);
  assert.equal(result.providerAgeMs.p99, 198);
  assert.equal(result.transportAgeMs.p95, 95);
  assert.equal(result.transportAgeMs.p99, 99);
  assert.deepEqual(result.providerSamples, { deriv: 50, "twelve-data": 50 });
});

test("rejects invalid latency samples and identifies an empty feed", () => {
  const telemetry = createMarketFeedTelemetry();
  const now = 1_800_000_000_000;
  assert.equal(telemetry.record({ ageMs: null, transportAgeMs: 2 }, now), false);
  assert.equal(telemetry.snapshot(now).state, "NO_RECENT_TICKS");
  assert.equal(telemetry.snapshot(now).rejectedSamples, 1);
});

test("prunes samples outside its rolling measurement window", () => {
  const telemetry = createMarketFeedTelemetry({ windowMs: 1_000 });
  const now = 1_800_000_000_000;
  telemetry.record({ ageMs: 10, transportAgeMs: 2, symbol: "XAUUSD", provider: "deriv" }, now);
  telemetry.record({ ageMs: 20, transportAgeMs: 3, symbol: "XAUUSD", provider: "deriv" }, now + 2_000);
  const result = telemetry.snapshot(now + 2_000);
  assert.equal(result.sampleCount, 1);
  assert.equal(result.providerAgeMs.p95, 20);
});
