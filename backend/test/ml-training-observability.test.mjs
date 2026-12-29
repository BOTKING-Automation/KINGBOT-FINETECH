import test from "node:test";
import assert from "node:assert/strict";
import { buildMlModelReadiness, summarizeMlTrainingCycle } from "../src/ml-training-observability.js";

test("requires every configured strategy/timeframe model to pass the quality gate", () => {
  const result = buildMlModelReadiness(
    ["strategic:4h", "strategic:15m", "strategic:5m"],
    [
      { key: "strategic:4h", ready: true, qualityGate: true, samples: 240, testSamples: 60 },
      { key: "strategic:15m", ready: true, qualityGate: false, samples: 240, testSamples: 60 }
    ]
  );
  assert.equal(result.ready, false);
  assert.equal(result.readyModels, 1);
  assert.deepEqual(result.missingModels, ["strategic:15m", "strategic:5m"]);
});

test("returns ready only when every expected model is present and quality-gated", () => {
  const result = buildMlModelReadiness(
    ["strategic:4h", "strategic:15m"],
    [
      { key: "strategic:4h", ready: true, qualityGate: true, samples: 240, testSamples: 60 },
      { key: "strategic:15m", ready: true, qualityGate: true, samples: 220, testSamples: 55 }
    ]
  );
  assert.equal(result.ready, true);
  assert.equal(result.readyModels, 2);
  assert.deepEqual(result.missingModels, []);
});

test("summarizes failure reasons without exposing full model artifacts", () => {
  const result = summarizeMlTrainingCycle({
    state: "DEGRADED", configured: true, trained: 1, targetModels: 3,
    startedAt: "2026-12-29T20:00:00.000Z", durationMs: 1200,
    reports: [{ botId: "strategic", timeframe: "5m", ok: false, error: "ML_MODEL_QUALITY_GATE_FAILED" }]
  });
  assert.equal(result.state, "DEGRADED");
  assert.equal(result.reports[0].error, "ML_MODEL_QUALITY_GATE_FAILED");
  assert.equal(result.reports[0].model, undefined);
});
