# KINGBOT Quantum Intelligence — Research Foundation

**Status: isolated research prototype. Not connected to production.**

This directory introduces a deterministic meta-intelligence evaluator for combining independently validated specialist forecasts. The implementation is classical software; it is not quantum-enhanced, does not execute quantum circuits, does not produce calibrated probabilities, and cannot generate live trade signals or place orders. The existing `research/quantum_lab` remains a separate offline quantum-algorithm resource-estimation project.

## Why this foundation exists

KINGBOT already contains strategy specialists, a strategy council, adaptive-intelligence records, CORTEX trade validation, global risk controls, and an ML feedback monitor. Before connecting another decision layer, we need a reproducible way to decide whether specialist forecasts contain independent, recent, out-of-sample evidence for the current market regime.

## Inputs

`evaluateMetaIntelligence({ forecasts, market, asOf, config })` accepts a set of specialist forecasts. Every forecast must include:

- `modelId`: stable unique model identifier.
- `correlationGroup`: identifier for models that share data, features, architecture, or training lineage. Closely related models must share a group.
- `probabilityUp`: forecast probability in the interval `[0, 1]`.
- `validation.outOfSample` and `validation.independentHoldout`: both must be `true`.
- `validation.sampleCount`: at least 50 independent validation observations by default.
- `validation.brierSkillScore`: positive out-of-sample Brier skill against a documented baseline.
- `validation.calibrationError`: no greater than 0.10 by default.
- `validation.regime`: must match the current market regime.
- `validation.windowEnd`: timezone-aware timestamp for the end of the validation window.

The market snapshot must explicitly confirm fresh data, aligned timestamps, a regime label, and a finite non-negative spread/ATR ratio. The caller supplies `asOf`; the evaluator does not read a local clock or fetch data.

## Decision method

1. Reject duplicate model IDs, weak/invalid validation, stale evidence, regime mismatch, and missing independent holdout evidence.
2. Weight eligible forecasts using positive Brier skill, validation sample depth, calibration error, and evidence recency.
3. Aggregate models within their declared correlation group.
4. Give independent groups equal weight so a large family of similar models cannot manufacture consensus.
5. Return `BUY_CANDIDATE` or `SELL_CANDIDATE` only when the aggregate probability, directional agreement, independent group count, and dispersion gates pass. Otherwise return `WAIT`.

The output is an ensemble research estimate, **not** a calibrated probability or a trade recommendation. Thresholds are conservative defaults for research and must be justified on chronological, untouched holdout data before any future production integration.

## Run tests

From the repository root, using Node.js 22 or later:

```bash
node --test research/quantum_intelligence/meta_intelligence.test.mjs
```

The tests use synthetic fixtures only. They validate input gates and deterministic behaviour; they do not establish trading profitability or model skill.

## Production integration gates (not yet implemented)

Do not import this package from `backend/src`, the ML signal service, the worker, strategy council, broker adapters, risk governor, or order executor. Before any signal-facing experiment, require:

- Real, timestamped, provenance-tracked specialist predictions and closed-trade outcomes.
- Chronological walk-forward evaluation with leakage checks and a genuinely untouched holdout.
- Brier score, Brier skill, log loss, calibration curves, class-wise recall, and confidence intervals.
- Comparison against each existing champion and a simple base-rate/majority baseline.
- Transaction costs, spread, commissions, swap, slippage, latency, and broker rejection modelling.
- Multiple market regimes and instruments, with sample-size and multiple-testing controls.
- Shadow deployment, alerting, rollback, and explicit human approval.
- Independent risk-gate approval. This evaluator must never gain direct execution authority.

No V9/V10 benchmark, champion, challenger, blend, calibration threshold, production signal, or live order path is modified by this research foundation.
