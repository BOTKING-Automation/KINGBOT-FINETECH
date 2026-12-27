"""Cost-aware, non-overlapping trade simulation for offline model evaluation."""
from __future__ import annotations

import math
from collections import defaultdict
from typing import Any

import numpy as np


def _validate_vector(name: str, values: Any, size: int) -> np.ndarray:
    array = np.asarray(values)
    if array.ndim != 1 or len(array) != size:
        raise ValueError(f"QUANT_BACKTEST_{name.upper()}_SHAPE_INVALID")
    return array


def _trade_metrics(
    trades: list[dict[str, Any]],
    candidates: int,
    skipped: int,
    sample_count: int,
) -> dict[str, Any]:
    if not trades:
        return {
            "status": "NO_QUALIFYING_TRADES",
            "trades": 0,
            "candidates": candidates,
            "overlapSkipped": skipped,
            "candidateAcceptanceRate": 0.0,
            "sampleTradeRate": 0.0,
            "grossExpectancyR": None,
            "netExpectancyR": None,
            "totalNetR": 0.0,
            "winRateAfterCosts": None,
            "profitFactor": None,
            "profitFactorStatus": "NO_TRADES",
            "maxDrawdownR": 0.0,
            "costsPaidR": 0.0,
        }

    gross = np.asarray([trade["grossR"] for trade in trades], dtype=np.float64)
    net = np.asarray([trade["netR"] for trade in trades], dtype=np.float64)
    # Concurrent positions settling on the same candle are combined before
    # measuring drawdown; R is per-trade risk, not account-equity return.
    by_exit_time: dict[float, float] = defaultdict(float)
    for trade in trades:
        by_exit_time[trade["exitTime"]] += trade["netR"]
    equity = 0.0
    peak = 0.0
    max_drawdown = 0.0
    for exit_time in sorted(by_exit_time):
        equity += by_exit_time[exit_time]
        peak = max(peak, equity)
        max_drawdown = max(max_drawdown, peak - equity)

    wins = float(net[net > 0].sum())
    losses = float(-net[net < 0].sum())
    profit_factor = wins / losses if losses > 0 else None
    return {
        "status": "SIMULATED",
        "trades": len(trades),
        "candidates": candidates,
        "overlapSkipped": skipped,
        "candidateAcceptanceRate": len(trades) / max(candidates, 1),
        "sampleTradeRate": len(trades) / max(sample_count, 1),
        "grossExpectancyR": float(gross.mean()),
        "netExpectancyR": float(net.mean()),
        "totalNetR": float(net.sum()),
        "winRateAfterCosts": float(np.mean(net > 0)),
        "profitFactor": profit_factor,
        "profitFactorStatus": "DEFINED" if profit_factor is not None else "NO_NET_LOSSES",
        "maxDrawdownR": float(max_drawdown),
        "costsPaidR": float(len(trades) * trades[0]["costR"]),
    }


def simulate_cost_aware_predictions(
    probabilities: np.ndarray,
    symbols: Any,
    decision_times: Any,
    exit_times: Any,
    entry_prices: Any,
    exit_prices: Any,
    atr_values: Any,
    *,
    round_trip_cost_atr: float,
    probability_threshold: float = 0.60,
) -> dict[str, Any]:
    """Simulate BUY/SELL probabilities with fixed horizon and explicit ATR costs.

    Entries use the next candle open; exits use the close at the configured
    label horizon. A symbol cannot have overlapping simulated positions.
    Costs must be supplied as round-trip price-cost divided by signal-time ATR.
    """
    probs = np.asarray(probabilities, dtype=np.float64)
    if probs.ndim != 2 or probs.shape[1] != 3 or not len(probs):
        raise ValueError("QUANT_BACKTEST_PROBABILITY_SHAPE_INVALID")
    if not np.isfinite(probs).all() or np.any(probs < 0):
        raise ValueError("QUANT_BACKTEST_PROBABILITIES_INVALID")
    row_sums = probs.sum(axis=1)
    if np.any(row_sums <= 0):
        raise ValueError("QUANT_BACKTEST_PROBABILITIES_INVALID")
    probs = probs / row_sums[:, None]

    count = len(probs)
    symbol_values = _validate_vector("symbols", symbols, count).astype(str)
    times = _validate_vector("decision_times", decision_times, count).astype(np.float64)
    exits = _validate_vector("exit_times", exit_times, count).astype(np.float64)
    entries = _validate_vector("entry_prices", entry_prices, count).astype(np.float64)
    closes = _validate_vector("exit_prices", exit_prices, count).astype(np.float64)
    atr = _validate_vector("atr_values", atr_values, count).astype(np.float64)
    if not all(np.isfinite(values).all() for values in (times, exits, entries, closes, atr)):
        raise ValueError("QUANT_BACKTEST_MARKET_VALUES_NONFINITE")
    if np.any(exits <= times) or np.any(entries <= 0) or np.any(closes <= 0) or np.any(atr <= 0):
        raise ValueError("QUANT_BACKTEST_MARKET_VALUES_INVALID")

    cost = float(round_trip_cost_atr)
    threshold = float(probability_threshold)
    if not math.isfinite(cost) or cost < 0:
        raise ValueError("QUANT_BACKTEST_COST_INVALID")
    if not math.isfinite(threshold) or not 0.5 < threshold <= 1.0:
        raise ValueError("QUANT_BACKTEST_THRESHOLD_INVALID")

    candidates: list[dict[str, Any]] = []
    for index, row in enumerate(probs):
        sell, hold, buy = row
        if buy > sell and buy >= hold and buy >= threshold:
            direction = 1.0
            confidence = float(buy)
        elif sell > buy and sell >= hold and sell >= threshold:
            direction = -1.0
            confidence = float(sell)
        else:
            continue
        candidates.append({
            "index": index,
            "symbol": symbol_values[index],
            "time": float(times[index]),
            "exitTime": float(exits[index]),
            "direction": direction,
            "confidence": confidence,
        })

    accepted: list[dict[str, Any]] = []
    overlap_skips: dict[str, int] = defaultdict(int)
    next_available: dict[str, float] = defaultdict(lambda: -math.inf)
    grouped: dict[str, list[dict[str, Any]]] = defaultdict(list)
    for candidate in candidates:
        grouped[candidate["symbol"]].append(candidate)
    for symbol in sorted(grouped):
        for candidate in sorted(grouped[symbol], key=lambda item: (item["time"], -item["confidence"])):
            if candidate["time"] <= next_available[symbol]:
                overlap_skips[symbol] += 1
                continue
            index = candidate["index"]
            gross_r = candidate["direction"] * (closes[index] - entries[index]) / atr[index]
            accepted.append({
                **candidate,
                "grossR": float(gross_r),
                "netR": float(gross_r - cost),
                "costR": cost,
            })
            next_available[symbol] = candidate["exitTime"]

    by_symbol = {}
    for symbol in sorted(set(symbol_values.tolist())):
        market_trades = [trade for trade in accepted if trade["symbol"] == symbol]
        market_candidates = sum(item["symbol"] == symbol for item in candidates)
        by_symbol[symbol] = _trade_metrics(
            market_trades,
            market_candidates,
            overlap_skips[symbol],
            int(np.sum(symbol_values == symbol)),
        )

    return {
        "status": "SIMULATED" if accepted else "NO_QUALIFYING_TRADES",
        "method": "next_bar_open_to_fixed_horizon_close_per_signal_atr",
        "positionPolicy": "non_overlapping_per_symbol",
        "costAssumption": {
            "roundTripCostAtr": cost,
            "includes": ["spread", "commission", "swap", "slippage"],
            "userSupplied": True,
        },
        "probabilityThreshold": threshold,
        "metrics": _trade_metrics(
            accepted,
            len(candidates),
            sum(overlap_skips.values()),
            count,
        ),
        "bySymbol": by_symbol,
        "returnsArePerTradeRNotPortfolioReturns": True,
    }
