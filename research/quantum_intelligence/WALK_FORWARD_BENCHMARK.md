# KINGBOT walk-forward predictive benchmark

**Status: offline research only.** This benchmark scores archived probabilistic forecasts. It does not train models, promote champions, create trade signals, or place orders.

## Input export

Use a JSON file with this shape:

\`\`\`json
{
  "schemaVersion": "kingbot-prediction-archive-v1",
  "options": {
    "minTrainEvents": 60,
    "minTestPredictions": 20,
    "minBaselineEvents": 30,
    "testWindowDays": 30,
    "stepDays": 30,
    "embargoMinutes": 0
  },
  "records": [
    {
      "predictionId": "unique-forecast-row-id",
      "eventId": "shared-market-event-id-across-models",
      "modelId": "model-name-and-version",
      "correlationGroup": "shared-model-data-or-training-lineage",
      "symbol": "XAUUSD",
      "timeframe": "5m",
      "regime": "TREND_UP",
      "issuedAt": "2026-01-01T09:00:00Z",
      "modelTrainedAt": "2025-12-31T00:30:00Z",
      "trainingDataAvailableThroughAt": "2025-12-30T23:59:59Z",
      "targetStartAt": "2026-01-01T09:05:00Z",
      "targetEndAt": "2026-01-01T09:10:00Z",
      "outcomeObservedAt": "2026-01-01T09:10:01Z",
      "probabilityUp": 0.62,
      "probabilityFlat": 0.18,
      "probabilityDown": 0.20,
      "actualOutcome": "UP",
      "outcomeVerified": true,
      "outcomeSource": "VERIFIED_CLOSED_CANDLE_FEED"
    }
  ]
}
\`\`\`

Each event represents one instrument/timeframe/target interval and may have multiple model forecasts. Every model may forecast a given event only once. Rows must be sorted by issuedAt; each event's model rows must agree on event time, target interval, instrument, regime, observed outcome and outcome provenance.

All timestamps must include Z or an explicit UTC offset. modelTrainedAt (fit completion) and trainingDataAvailableThroughAt (latest information used for fitting, including fully observed labels) must both be no later than issuedAt; issuedAt must be no later than targetStartAt; the target end must follow its start; and outcomeObservedAt must not precede targetEndAt. The outcome must be explicitly marked verified with its source. The three probabilities must be finite, within [0, 1], and sum to one within the configured tolerance.

The benchmark archive should be exported from immutable, timestamped model-prediction logs and joined to independently verified future market outcomes. Do not reconstruct historical probabilities by running today's model over old candles and call those historical forecasts. That is a different backtest and requires a separate leakage-controlled training/replay protocol.

## Walk-forward procedure

1. Build unique market events so multiple models forecasting the same event do not inflate the historical baseline sample.
2. For every test fold, include only prior events whose outcomes were already observable by the fold boundary, less any configured embargo. Unsettled prior events are purged from training history.
3. Use non-overlapping, chronological test windows. The baseline is Laplace-smoothed class frequency from completed prior events, preferring the same symbol/timeframe/regime, then the same symbol/timeframe, then global prior history.
4. Score each model separately for symbol, timeframe and regime. Synthetic examples are used only for unit tests.

## Metrics

The report includes multiclass accuracy, balanced accuracy, macro-F1, confusion matrix, per-class precision/recall/F1, multiclass Brier score and log loss. It compares Brier score and log loss with a baseline derived only from prior completed events, reporting skill as 1 - model_score / baseline_score.

This is a forecast-quality benchmark, **not** a profitability test. It does not model spreads, commissions, swaps, slippage, market impact, fill probability, execution latency, or position sizing. A positive Brier skill score does not prove an exploitable trading edge.

## Run

From the repository root with Node.js 22 or later:

\`\`\`bash
node research/quantum_intelligence/run_walk_forward_benchmark.mjs --input /secure/path/predictions.json --output /secure/path/walk-forward-report.json
\`\`\`

Optional command-line overrides:

- --min-train-events 60
- --min-test-predictions 20
- --min-baseline-events 30
- --test-window-days 30
- --step-days 30
- --embargo-minutes 5

The output is marked RESEARCH_ONLY and sets canPromoteModel, canGenerateTradeSignal and canPlaceOrder to false. If there is not enough completed history or test coverage, the benchmark returns an explicit insufficient-data status instead of inventing a score.

## Production promotion gates (not implemented here)

Before any future production use, require a genuine untampered archive; model-fit cutoff and feature-provenance verification; event-level deduplication; leakage and overlapping-label purge tests; sufficiently large untouched chronological holdouts; per-symbol/timeframe/regime sample checks; confidence intervals and multiple-comparison controls; comparison to each current champion and simple baselines; net-of-cost walk-forward strategy simulation; shadow deployment; independent risk review; and explicit human approval.

This benchmark is deliberately disconnected from backend/src, ml-signal-service/service.py, the worker, strategy council, risk governor, broker adapters, and order executor. It does not change V9/V10 or any production model.
