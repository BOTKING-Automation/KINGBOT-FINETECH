# Archived forecast outcome settlement

This is a research-only workflow. It labels historical outcomes for archived
forecasts and exports verified records to the chronological walk-forward
benchmark. It does not alter live signal selection, model weights, risk rules,
broker connectivity, or order execution.

## Label definition

The archive stores the market reference price and ATR present at forecast
issuance. The outcome window begins at the first candle boundary strictly
after the forecast timestamp. Settlement compares that stored issue-time
entry price with only the future candles in the target window; it does not
include the partly elapsed candle containing the forecast.

The label method reproduces the triple_barrier_label rules in
ml-signal-service/service.py:

1. Compute upper and lower barriers as entry price +/- archived ATR times
   label_atr.
2. Scan target candles in chronological order.
3. First upper touch is UP; first lower touch is DOWN.
4. If one OHLC candle touches both barriers, ordering is unknowable from OHLC
   data and the result is FLAT.
5. If neither barrier is touched, compare the final close with the archived
   entry price using label_fallback_atr.

Only label parameters captured with each forecast are used. Current
environment variables are not consulted when settling an older row.

## Historical candle adapter contract

There is intentionally no implicit default provider. Pass an adapter module
that exports fetchCandles({symbol,timeframe,startAt,endAt,limit}). It must
return an object in this shape:

- sourceId: stable provider identifier, 2–80 characters, using letters,
  digits, dots, underscores, colons, or hyphens.
- timestampMode: exactly candle-open-time; timestamps identify each candle's
  opening boundary.
- finalized: exactly true, only when the requested historical window is final
  and contains no still-forming candle.
- bars: exactly limit OHLC records with timezone-aware ISO timestamps or Unix
  timestamps in seconds/milliseconds. Every bar begins exactly one timeframe
  after the preceding bar, starting at startAt, and the last bar ends at endAt.

The settlement module checks complete coverage, order, duplicates, gaps,
timestamp alignment, OHLC geometry, archived label configuration and a
settlement grace period. An incomplete, stale, malformed or ambiguous
provider response is not silently repaired: the forecast remains unlabelled
and the failure is counted. The candle adapter is the trust boundary; its
finalized assertion must be based on provider historical-data semantics.

## Run settlement

From the repository root, after configuring DATABASE_URL and providing an
adapter file outside the repository:

    node research/quantum_intelligence/settle_prediction_archive.mjs --adapter /secure/path/market-history-adapter.mjs --limit 100 --grace-ms 5000

The default five-second grace period starts after the target window ends.
Use a longer delay when the selected provider needs more time to finalize
historical candles. Secrets and broker/customer identifiers are not written
into the result.

## Export and benchmark

    node research/quantum_intelligence/export_prediction_archive.mjs --output /secure/path/verified-predictions.json
    node research/quantum_intelligence/run_walk_forward_benchmark.mjs --input /secure/path/verified-predictions.json --output /secure/path/walk-forward-report.json

The exporter emits the record shape required by the walk-forward runner and
retains candle hash, source and bar-count provenance as additional audit
fields. The benchmark remains a forecast-quality test, not a profitability
or execution simulation.

## Current limitations

- The repository does not yet ship a historical candle provider adapter.
  Verified labels cannot be produced until a provider is selected, its
  timestamp/finality contract is checked, and the adapter is configured.
- Synthetic tests validate label mathematics and validation gates only.
  They are not market observations and must never be counted as performance.
- Rows are updated only while outcome_verified is FALSE and actual_outcome
  is NULL. This settlement routine never overwrites a verified label.
- Output remains RESEARCH_ONLY and cannot promote models, create trade
  signals, or place orders.
