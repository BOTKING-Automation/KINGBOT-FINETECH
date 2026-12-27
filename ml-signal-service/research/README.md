# KINGBOT V13 Advanced Intelligence Research

## Objective

Test whether a compact multivariate sequence Transformer improves the intelligence of KINGBOT's five existing specialist bots:

- Strategic
- Flipper
- Breakout
- SMC-Pro
- Ladder Flip

This is a research challenger, not a production model. It does not change live inference, model artifacts, broker connections, execution gates, Render configuration, or the current champion models.

## What is being compared

The challenger consumes 16 consecutive closed-candle feature rows and uses a two-layer Transformer encoder to classify SELL / HOLD / BUY. It reuses the incumbent feature extractor, strategy feature masks, and triple-barrier labels so the comparison remains tied to the current feature and target definitions.

The matched baseline re-trains the incumbent Random Forest + PyTorch MLP architecture on the same training partition; it is not a direct replay of a persisted V10 champion artifact. Both approaches receive the same markets, timestamps, labels, training samples, development samples, and untouched final samples. The report explicitly records this comparison type.

## Validation design

A single shared UTC market window is used across the supplied symbols. Samples are partitioned chronologically into:

- 60% training period.
- 20% development period for early stopping and temperature calibration.
- 20% untouched future final period for the matched comparison.

Forward labels are purged at both split boundaries. The scaler is fitted only on training sequences. Final-period predictions are not used for model selection, early stopping, calibration, or threshold tuning.

The market-regime slices are computed from the incumbent regime taxonomy supplied with actual causal OHLC indicators at each decision candle: EMA20, EMA50, ATR14, ADX14, OHLC-derived momentum/volatility, breakout state and ATR-scaled velocity. The earlier prototype's synthetic EMA values derived from a trend flag have been removed. The report includes balanced accuracy, macro-F1, per-class recall and support, NLL, multiclass Brier score, ECE, and final-period metrics by market regime.

The initial research gate retains KINGBOT's minimum balanced accuracy (0.36), macro-F1 (0.34), at least 30 final samples, and nonzero SELL/HOLD/BUY support and recall. The challenger must also beat the matched baseline selection score by at least 0.005 on the untouched final period.

A green CI run validates code and tests only. It does not demonstrate trading edge or approve a model. Passing this first experiment is not sufficient for shadow or production use: multiple non-overlapping walk-forward periods, regime robustness, cost-aware simulation, shadow deployment, and explicit approval remain mandatory.

## Input data

Supply a JSON file containing at least three synchronized market histories, each with timestamped, closed OHLC candles. Timestamps must be epoch seconds/milliseconds or ISO-8601 values. Keep each candle chronological and include positive open, high, low, and close values. Volume may be zero if the feed does not provide it.

Example shape:

~~~json
{
  "markets": [
    {
      "symbol": "XAUUSD",
      "bars": [
        {
          "time": 1790000000,
          "open": 2000.0,
          "high": 2001.0,
          "low": 1999.5,
          "close": 2000.5,
          "volume": 120
        }
      ]
    }
  ]
}
~~~

The example is only a schema illustration; one candle is not a trainable dataset. Do not commit broker credentials, client data, or private trading histories to the repository. CI also runs a deterministic synthetic end-to-end test through sequence construction, Transformer fitting, development calibration, matched baseline fitting and untouched final evaluation; that fixture validates the pipeline only and is not performance evidence.

## Collect real candles without a paid data key

KINGBOT already uses Deriv's public historical-candle WebSocket for its native OHLC research/training fallback. This isolated collector reuses the same public endpoint and the existing XAUUSD/EURUSD/GBPUSD symbol mapping. It does not require a Twelve Data API key or a trading-account token, and it does not connect to an account or submit orders.

Run from the repository root with Node.js 22 or newer:

~~~bash
node ml-signal-service/research/collect_deriv_candles.mjs   --symbols XAUUSD,EURUSD,GBPUSD   --timeframe 5m   --count 1000   --min-aligned 360   --output ml-signal-service/research/data/v13-deriv-5m-closed-candles.json
~~~

The collector requests public candles sequentially, removes any candle whose full interval has not elapsed, validates OHLC values, intersects timestamps across all three markets, and writes only synchronized closed bars. It fails when fewer than 360 common bars are available rather than silently training on unsynchronized histories. Public-feed availability, instrument coverage and provider limits can change; a failed collection is reported and does not fall back to fabricated data.

The output is a local research dataset. Keep it out of commits unless its provenance and redistribution rights are confirmed. The CI tests cover timestamp alignment and closed-candle filtering using deterministic fixtures; CI does not contact Deriv.

## Run the experiment

From the repository root, after installing the existing ML dependencies:

~~~bash
python ml-signal-service/research/v13_sequence_transformer.py --input ml-signal-service/research/data/v13-deriv-5m-closed-candles.json --strategy all --timeframe 5m --sequence-length 16 --epochs 18 --report /path/to/v13-sequence-transformer-report.json
~~~

The research runner requires an explicit `--round-trip-cost-atr` value: estimate
the full round-trip spread, commission, swap and slippage cost divided by the
signal-time ATR for the tested broker and market. For example, append
`--round-trip-cost-atr 0.08` only if that value is supported by your own fill and
cost data. The optional `--probability-threshold` defaults to 0.60 and is fixed
before the final-period evaluation. The report compares both models on the same
untouched final period using next-bar-open entries, fixed-horizon-close exits,
and non-overlapping trades per symbol. Results are per-trade R, not portfolio
returns; they do not prove profitability or authorize production use.

Use --strategy strategic, flipper, breakout, smc-pro, or ladder-flip to run one specialist. Repeat with other available timeframe histories and record each data file's SHA-256 report value. Each invocation requires a sufficient common historical window across at least three markets.

## Status

PROMOTION_ALLOWED is always false in this package. No model artifact is saved, and no live signal path imports this module. A promising report authorizes only the next research stage.
