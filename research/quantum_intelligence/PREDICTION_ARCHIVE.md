# KINGBOT ML Prediction Archive

**Status: research-branch telemetry candidate. Not merged or deployed.**

This addition closes a data-provenance gap in the current ML pipeline. The ML service returns model probability vectors and metadata, but the worker previously reduced the persisted strategy result to direction, confirmation status and a trigger description. That is not enough to audit historical calibration.

## What is captured

The worker asynchronously submits ready multi-timeframe model forecasts to the private kingbot_private.ml_prediction_archive table. Each archived row contains:

- Stable model identity (modelKey, feature version and model training timestamp) and a declared strategy/feature correlation group.
- Forecast issue time, model-fit completion time, training-data-available-through cutoff and latest OHLC bar timestamp.
- The latest OHLC close and ATR(14) used as the reference price and volatility scale for the future triple-barrier label.
- Symbol, timeframe, model regime and MTF role.
- BUY / HOLD / SELL probability vector normalized to UP / FLAT / DOWN.
- Label method, ATR barriers, forward-bar horizon and the future target interval.

The table contains no customer ID, account number, broker credential, position identifier or trade balance. It has row-level security enabled and public table access revoked. A unique (model_id,event_id) key and an in-process idempotency cache prevent repeated worker ticks from duplicating the same model forecast.

## Provenance gates

Only predictions whose model validation type is global-common-window-purged-holdout are accepted. The model must expose a numeric training split cutoff, a model training timestamp, a timestamped market bar and the generation timestamp. The training cutoff must be no later than both forecast issuance and the market snapshot. The market bar timestamp must be no more than two timeframe windows old at forecast issuance. The worker rejects missing, stale or future provenance and invalid probability vectors rather than filling fields with estimates.

marketAsOfAt is the timestamp of the last source OHLC bar. issuedAt is the model service's generation time. The target begins at the first timeframe candle boundary strictly after issuedAt; it ends after the model's configured forward horizon. This prevents an already-started candle from being included in the future evaluation window.

Model IDs include the model training timestamp, so a retrained artifact with the same feature schema is not silently merged with an older set of weights. The correlation group remains stable across timeframes for the same strategy and feature schema.

## Forecasts are not outcomes

New rows start with actual_outcome = NULL, outcome_observed_at = NULL, outcome_source = NULL and outcome_verified = FALSE.

This PR does not yet include the future-candle labeler or an archive export pipeline. A real walk-forward report must wait until a separate process has retrieved the complete target-window OHLC candles, applied the exact documented triple-barrier label method, handled ambiguous bars, and marked the outcome verified with provenance. The existing walk-forward benchmark must not be populated with synthetic labels or retrospectively regenerated model predictions.

## Runtime impact and rollout

The worker issues the archive insert asynchronously after the AI strategy analysis. It does not await the write before risk checks or broker execution, and archive errors are logged without changing the trading decision. The code is confined to this research branch and has not been merged, deployed or enabled in production.

Before any merge, review the database migration, retention policy, write volume, permissions, data-source freshness and the follow-on outcome labeler. Forecast capture is telemetry only; it does not promote models, adjust confidence thresholds, modify V9/V10 champions, generate a trade signal or authorize an order.
