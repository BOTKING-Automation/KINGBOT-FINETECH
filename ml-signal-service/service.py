#!/usr/bin/env python3
"""
KINGBOT ML Signal Service
Purpose: supervised market-signal generation inside the AI STRATEGIES stage.

The service never places orders. It trains strategy-specific classifiers on
verified OHLC bars supplied by the KINGBOT market-data service and returns
BUY / SELL / HOLD probabilities from a scikit-learn + PyTorch ensemble.
"""
from __future__ import annotations

import hmac
import io
import json
import math
import os
import threading
import time
import uuid
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from datetime import datetime, timezone
from typing import Any

import numpy as np
import torch
from sklearn.ensemble import RandomForestClassifier
from sklearn.metrics import accuracy_score, balanced_accuracy_score, f1_score
from sklearn.preprocessing import StandardScaler
from torch import nn

from model_store import load_feedback_rows, load_model_artifacts, save_feedback_row, save_model_artifact


HOST = "0.0.0.0"
PORT = int(os.getenv("PORT", "10000"))
SECRET = os.getenv("KINGBOT_ML_SIGNAL_SECRET", "").strip()
MAX_BODY_BYTES = max(64_000, int(os.getenv("KINGBOT_ML_MAX_BODY_BYTES", "1500000")))
MIN_BARS = max(120, int(os.getenv("KINGBOT_ML_MIN_BARS", "150")))
FORWARD_HORIZON = max(1, int(os.getenv("KINGBOT_ML_FORWARD_BARS", "6")))
TIMEFRAME_SECONDS = {"1m": 60, "5m": 300, "15m": 900, "1h": 3600, "4h": 14400}
LABEL_ATR = max(0.1, min(3.0, float(os.getenv("KINGBOT_ML_LABEL_ATR", "0.6"))))
LABEL_FALLBACK_ATR = max(0.1, min(LABEL_ATR, float(os.getenv("KINGBOT_ML_LABEL_FALLBACK_ATR", "0.35"))))
LABEL_SENSITIVITY_FALLBACKS = (0.35, 0.45, 0.55, 0.60)
MAX_MODELS = max(10, int(os.getenv("KINGBOT_ML_MAX_MODELS", "50")))
MAX_MARKETS = max(1, int(os.getenv("KINGBOT_ML_MAX_MARKETS", "12")))
MIN_VALIDATION_MARKETS = min(
    MAX_MARKETS,
    max(1, int(os.getenv("KINGBOT_ML_MIN_VALIDATION_MARKETS", "3"))),
)
MAX_BARS_PER_MARKET = max(MIN_BARS, min(1500, int(os.getenv("KINGBOT_ML_MAX_BARS_PER_MARKET", "1000"))))
MAX_RF_TREES = max(40, min(300, int(os.getenv("KINGBOT_ML_RF_TREES", "120"))))
TORCH_EPOCHS = max(10, min(150, int(os.getenv("KINGBOT_ML_TORCH_EPOCHS", "40"))))
TORCH_THREADS = max(1, min(8, int(os.getenv("KINGBOT_ML_TORCH_THREADS", "1"))))
RF_ENSEMBLE_WEIGHT = 0.55
TORCH_ENSEMBLE_WEIGHT = 0.45
MAX_PREDICTIONS = max(2, min(64, int(os.getenv("KINGBOT_ML_MAX_PREDICTIONS", "16"))))
MAX_CONCURRENT_TRAINING = max(1, min(2, int(os.getenv("KINGBOT_ML_MAX_CONCURRENT_TRAINING", "1"))))
TRAINING_KEYS: set[str] = set()
TRAINING_SEMAPHORE = threading.BoundedSemaphore(MAX_CONCURRENT_TRAINING)
PREDICTION_SEMAPHORE = threading.BoundedSemaphore(MAX_PREDICTIONS)
MAX_FEEDBACK_ROWS = max(200, min(10000, int(os.getenv("KINGBOT_ML_MAX_FEEDBACK_ROWS", "4000"))))
MIN_FEEDBACK_RETRAIN = max(20, min(500, int(os.getenv("KINGBOT_ML_MIN_FEEDBACK_RETRAIN", "60"))))
FEEDBACK_ROWS: list[dict[str, Any]] = []
FEEDBACK_VERSION = "online-feedback-v2-persistent-settled"
PERSISTED_FEEDBACK_LOADED = 0
FEEDBACK_RESTORE_STATUS = "PENDING" if os.getenv("KINGBOT_ML_ARTIFACTS_URL", "").strip() else "DISABLED"

LABELS = [-1, 0, 1]
LABEL_TO_INDEX = {-1: 0, 0: 1, 1: 2}
INDEX_TO_LABEL = {0: -1, 1: 0, 2: 1}
FEATURE_NAMES = [
    "trend",
    "momentum",
    "volatility",
    "atr_pct",
    "rsi_norm",
    "adx_norm",
    "ema_gap",
    "spread_atr",
    "structure_bull",
    "structure_bear",
    "liquidity_sweep",
    "order_block",
    "fair_value_gap",
    "displacement",
    "breakout",
    "retest",
    "velocity",
    "relative_volume",
    "return_1_atr",
    "return_3_atr",
    "return_10_atr",
    "candle_body_atr",
    "candle_close_location",
    "upper_wick_ratio",
    "lower_wick_ratio",
    "range_position_20",
    "ema20_slope_atr",
    "efficiency_10",
]

STRATEGY_FOCUS = {
    "strategic": {"trend", "momentum", "volatility", "ema20_slope_atr", "return_3_atr", "return_10_atr", "efficiency_10"},
    "flipper": {"momentum", "velocity", "return_1_atr", "return_3_atr", "candle_body_atr", "candle_close_location", "upper_wick_ratio", "lower_wick_ratio"},
    "breakout": {"breakout", "retest", "volatility", "momentum", "relative_volume", "return_3_atr", "candle_close_location", "range_position_20", "efficiency_10"},
    "smc-pro": {"structure_bull", "structure_bear", "liquidity_sweep", "order_block", "fair_value_gap", "displacement", "candle_body_atr", "candle_close_location", "upper_wick_ratio", "lower_wick_ratio", "range_position_20"},
    "ladder-flip": {"ema_gap", "adx_norm", "rsi_norm", "velocity", "ema20_slope_atr", "return_1_atr", "return_3_atr"},
}

FEATURE_VERSION = "ai-strategies-v10-common-window-market-coverage-real-strategy-mask-barrier6-atr0.60-fallback0.35-global-time"

REGIME_ORDER = ["trend", "range", "breakout", "reversal", "volatile"]
REGIME_RISK_MODE = {
    "trend": "aggressive",
    "breakout": "aggressive",
    "range": "neutral",
    "reversal": "cautious",
    "volatile": "defensive",
}

MODELS: dict[str, dict[str, Any]] = {}
CHALLENGERS: dict[str, dict[str, Any]] = {}
LOCK = threading.Lock()
MODEL_RESTORE_EVENT = threading.Event()
MODEL_RESTORE_STATUS = "PENDING"
PERSISTED_MODELS_LOADED = 0
if not os.getenv("KINGBOT_ML_ARTIFACTS_URL", "").strip():
    MODEL_RESTORE_STATUS = "DISABLED"
    MODEL_RESTORE_EVENT.set()
torch.set_num_threads(TORCH_THREADS)
torch.set_num_interop_threads(max(1, min(4, TORCH_THREADS)))


def restore_persisted_models() -> None:
    """Restore trusted model artifacts asynchronously after the HTTP server starts."""
    global MODEL_RESTORE_STATUS, PERSISTED_MODELS_LOADED
    global PERSISTED_FEEDBACK_LOADED, FEEDBACK_RESTORE_STATUS

    if not os.getenv("KINGBOT_ML_ARTIFACTS_URL", "").strip():
        MODEL_RESTORE_STATUS = "DISABLED"
        MODEL_RESTORE_EVENT.set()
        return

    MODEL_RESTORE_STATUS = "RESTORING"
    for attempt in range(4):
        try:
            artifacts = load_model_artifacts()
            loaded = 0
            with LOCK:
                for artifact in artifacts:
                    if not isinstance(artifact, dict):
                        continue
                    kind = str(artifact.get("kind") or "")
                    key = str(artifact.get("modelKey") or "")
                    artifact_bytes = artifact.get("artifact")
                    if kind not in {"champion", "challenger"} or key.count(":") != 1 or not isinstance(artifact_bytes, bytes):
                        continue
                    strategy, timeframe = key.split(":", 1)
                    if strategy not in STRATEGY_FOCUS or not timeframe:
                        continue
                    record = deserialize_model_record(artifact_bytes)
                    if not isinstance(record, dict):
                        continue
                    # Load only artifacts produced by this exact feature/label schema version.
                    if record.get("feature_version") != FEATURE_VERSION:
                        continue
                    if kind == "champion":
                        MODELS[key] = record
                    else:
                        CHALLENGERS[key] = record
                    loaded += 1

                while len(MODELS) > MAX_MODELS:
                    oldest = min(MODELS.items(), key=lambda item: item[1].get("trained_at", 0))[0]
                    MODELS.pop(oldest, None)

            PERSISTED_MODELS_LOADED = loaded
            MODEL_RESTORE_STATUS = "RESTORED" if loaded else "EMPTY"
            try:
                restored_feedback = restore_feedback_records(load_feedback_rows())
                with LOCK:
                    FEEDBACK_ROWS[:] = restored_feedback[-MAX_FEEDBACK_ROWS:]
                PERSISTED_FEEDBACK_LOADED = len(FEEDBACK_ROWS)
                FEEDBACK_RESTORE_STATUS = "RESTORED" if PERSISTED_FEEDBACK_LOADED else "EMPTY"
            except Exception as feedback_error:
                FEEDBACK_RESTORE_STATUS = "FAILED"
                print("[KINGBOT ML FEEDBACK] restore failed", str(feedback_error)[:180])
            print("[KINGBOT ML STORE] restore complete", json.dumps({
                "loaded": loaded,
                "champions": len(MODELS),
                "challengers": len(CHALLENGERS),
            }))
            MODEL_RESTORE_EVENT.set()
            return
        except Exception as error:
            MODEL_RESTORE_STATUS = "RETRYING"
            print("[KINGBOT ML STORE] restore attempt failed", attempt + 1, str(error)[:180])
            if attempt < 3:
                time.sleep(5 * (attempt + 1))

    MODEL_RESTORE_STATUS = "FAILED"
    MODEL_RESTORE_EVENT.set()
    print("[KINGBOT ML STORE] restore deferred; training can repopulate artifacts")


def finite(value: Any, fallback: float = 0.0) -> float:
    try:
        number = float(value)
        return number if math.isfinite(number) else fallback
    except (TypeError, ValueError):
        return fallback


def clamp(value: float, low: float, high: float) -> float:
    return max(low, min(high, value))


def ema(values: list[float], period: int) -> float | None:
    if len(values) < period:
        return None
    alpha = 2.0 / (period + 1.0)
    result = sum(values[:period]) / period
    for value in values[period:]:
        result = value * alpha + result * (1.0 - alpha)
    return result


def rsi(values: list[float], period: int = 14) -> float | None:
    if len(values) <= period:
        return None
    gain = 0.0
    loss = 0.0
    for index in range(1, period + 1):
        delta = values[index] - values[index - 1]
        gain += max(delta, 0.0)
        loss += max(-delta, 0.0)
    avg_gain = gain / period
    avg_loss = loss / period
    for index in range(period + 1, len(values)):
        delta = values[index] - values[index - 1]
        avg_gain = (avg_gain * (period - 1) + max(delta, 0.0)) / period
        avg_loss = (avg_loss * (period - 1) + max(-delta, 0.0)) / period
    if avg_loss <= 1e-12:
        return 100.0
    return 100.0 - 100.0 / (1.0 + avg_gain / avg_loss)


def atr(bars: list[dict[str, float]], period: int = 14) -> float | None:
    if len(bars) <= period:
        return None
    ranges: list[float] = []
    for index in range(1, len(bars)):
        high = bars[index]["high"]
        low = bars[index]["low"]
        previous_close = bars[index - 1]["close"]
        ranges.append(max(
            high - low,
            abs(high - previous_close),
            abs(low - previous_close),
        ))
    if len(ranges) < period:
        return None
    return float(sum(ranges[-period:]) / period)


def adx(bars: list[dict[str, float]], period: int = 14) -> float | None:
    if len(bars) < period * 3:
        return None
    trs: list[float] = []
    plus_dm: list[float] = []
    minus_dm: list[float] = []
    for index in range(1, len(bars)):
        high = bars[index]["high"]
        low = bars[index]["low"]
        prev_high = bars[index - 1]["high"]
        prev_low = bars[index - 1]["low"]
        prev_close = bars[index - 1]["close"]
        up = high - prev_high
        down = prev_low - low
        trs.append(max(high - low, abs(high - prev_close), abs(low - prev_close)))
        plus_dm.append(up if up > down and up > 0 else 0.0)
        minus_dm.append(down if down > up and down > 0 else 0.0)
    if len(trs) < period * 2:
        return None
    dx_values: list[float] = []
    for i in range(period, len(trs)):
        tr_sum = max(sum(trs[i - period + 1:i + 1]), 1e-12)
        plus = 100.0 * sum(plus_dm[i - period + 1:i + 1]) / tr_sum
        minus = 100.0 * sum(minus_dm[i - period + 1:i + 1]) / tr_sum
        total = plus + minus
        dx_values.append(100.0 * abs(plus - minus) / total if total else 0.0)
    return float(sum(dx_values[-period:]) / max(1, min(period, len(dx_values)))) if dx_values else None


def sma(values: list[float], period: int) -> float | None:
    if len(values) < period:
        return None
    return float(sum(values[-period:]) / period)


def bool_feature(value: Any) -> float:
    if isinstance(value, bool):
        return 1.0 if value else 0.0
    return 1.0 if str(value).strip().lower() in {"1", "true", "yes", "bullish", "bearish", "confirmed"} else 0.0


def detect_order_block_feature(bars: list[dict[str, float]], atr_value: float) -> float:
    """Reconstruct an observable OHLC order-block proxy from closed candles."""
    if len(bars) < 3 or not math.isfinite(atr_value) or atr_value <= 0:
        return 0.0

    last = bars[-1]
    candle_range = max(last["high"] - last["low"], 1e-12)
    body = abs(last["close"] - last["open"])
    close_location = (last["close"] - last["low"]) / candle_range
    direction = (
        1 if last["close"] > last["open"] and close_location >= 0.72
        else -1 if last["close"] < last["open"] and close_location <= 0.28
        else 0
    )
    if direction == 0 or body < atr_value * 1.15 or body / candle_range < 0.65:
        return 0.0

    start = max(0, len(bars) - 12)
    for index in range(len(bars) - 2, start - 1, -1):
        candidate = bars[index]
        impulse = bars[index + 1]
        if (
            direction > 0
            and candidate["close"] < candidate["open"]
            and impulse["close"] > candidate["high"]
            and impulse["close"] - candidate["high"] >= atr_value * 0.15
        ):
            return 1.0
        if (
            direction < 0
            and candidate["close"] > candidate["open"]
            and impulse["close"] < candidate["low"]
            and candidate["low"] - impulse["close"] >= atr_value * 0.15
        ):
            return 1.0
    return 0.0


def extract_features_from_bars(bars: list[dict[str, float]], index: int) -> list[float] | None:
    """Extract causal OHLC features; every value is available at the close of index."""
    window = bars[: index + 1]
    if len(window) < 60:
        return None
    closes = [b["close"] for b in window]
    highs = [b["high"] for b in window]
    lows = [b["low"] for b in window]
    opens = [b["open"] for b in window]
    volumes = [b["volume"] for b in window]

    price = closes[-1]
    ema20 = ema(closes, 20)
    ema50 = ema(closes, 50)
    previous_ema20 = ema(closes[:-3], 20)
    rsi14 = rsi(closes, 14)
    atr14 = atr(window, 14)
    atr60 = atr(window, min(60, max(14, len(window) // 3)))
    adx14 = adx(window, 14)

    if not all(math.isfinite(x) and x > 0 for x in [price, ema20 or 0, ema50 or 0, atr14 or 0]):
        return None

    roc5 = (price - closes[-6]) / max(abs(closes[-6]), 1e-12) if len(closes) >= 6 else 0.0
    momentum = clamp(
        ((rsi14 or 50.0) - 50.0) / 20.0 * 0.65
        + clamp(roc5 / 0.003, -1.0, 1.0) * 0.35,
        -1.0, 1.0,
    )
    volatility = clamp(((atr14 / max(atr60 or atr14, 1e-12)) / 1.8), 0.0, 1.0)
    trend = 1.0 if ema20 > ema50 and price > ema20 else -1.0 if ema20 < ema50 and price < ema20 else 0.0
    recent_high = max(highs[-20:-1])
    recent_low = min(lows[-20:-1])
    structure_bull = 1.0 if price > ema50 else 0.0
    structure_bear = 1.0 if price < ema50 else 0.0
    liquidity = 1.0 if (lows[-1] < recent_low and price > recent_low) or (highs[-1] > recent_high and price < recent_high) else 0.0
    fvg = 1.0 if len(window) >= 3 and (lows[-1] > highs[-3] or highs[-1] < lows[-3]) else 0.0
    displacement = 1.0 if abs(price - opens[-1]) >= 1.25 * atr14 else 0.0
    breakout = 1.0 if price > recent_high or price < recent_low else 0.0
    retest = 1.0 if (price > recent_high and lows[-1] <= recent_high) or (price < recent_low and highs[-1] >= recent_low) else 0.0
    velocity_move = (price - closes[-4]) / max(atr14, 1e-12) if len(closes) >= 4 else 0.0
    velocity = clamp(velocity_move, -2.0, 2.0) / 2.0
    order_block = detect_order_block_feature(window, atr14)

    # OHLC history does not contain a reliable historical bid/ask spread.
    spread_atr = 0.0
    mean_volume = sum(volumes[-21:-1]) / max(1, len(volumes[-21:-1]))
    relative_volume = clamp((volumes[-1] / mean_volume) / 2.0, 0.0, 1.0) if mean_volume > 0 else 0.0
    ema_gap = clamp((ema20 - ema50) / max(price, 1e-12), -0.05, 0.05) / 0.01

    candle_range = max(highs[-1] - lows[-1], 1e-12)
    candle_body_atr = clamp((price - opens[-1]) / max(atr14, 1e-12), -3.0, 3.0) / 3.0
    candle_close_location = clamp(2.0 * ((price - lows[-1]) / candle_range) - 1.0, -1.0, 1.0)
    upper_wick_ratio = clamp((highs[-1] - max(opens[-1], price)) / candle_range, 0.0, 1.0)
    lower_wick_ratio = clamp((min(opens[-1], price) - lows[-1]) / candle_range, 0.0, 1.0)

    range_high_20 = max(highs[-20:])
    range_low_20 = min(lows[-20:])
    range_position_20 = clamp(
        2.0 * ((price - range_low_20) / max(range_high_20 - range_low_20, 1e-12)) - 1.0,
        -1.0, 1.0,
    )
    return_1_atr = clamp((price - closes[-2]) / max(atr14, 1e-12), -3.0, 3.0) / 3.0
    return_3_atr = clamp((price - closes[-4]) / max(atr14, 1e-12), -3.0, 3.0) / 3.0
    return_10_atr = clamp((price - closes[-11]) / max(atr14, 1e-12), -3.0, 3.0) / 3.0
    ema20_slope_atr = (
        clamp((ema20 - previous_ema20) / max(atr14, 1e-12), -2.0, 2.0) / 2.0
        if previous_ema20 is not None else 0.0
    )
    recent_closes = closes[-11:]
    path_length = sum(abs(recent_closes[i] - recent_closes[i - 1]) for i in range(1, len(recent_closes)))
    efficiency_10 = clamp((price - recent_closes[0]) / max(path_length, 1e-12), -1.0, 1.0)

    return [
        trend,
        momentum,
        volatility,
        clamp(atr14 / max(price, 1e-12) * 100.0, 0.0, 10.0) / 10.0,
        clamp(((rsi14 or 50.0) - 50.0) / 50.0, -1.0, 1.0),
        clamp((adx14 or 0.0) / 50.0, 0.0, 2.0),
        clamp(ema_gap, -5.0, 5.0) / 5.0,
        spread_atr,
        structure_bull,
        structure_bear,
        liquidity,
        order_block,
        fvg,
        displacement,
        breakout,
        retest,
        velocity,
        relative_volume,
        return_1_atr,
        return_3_atr,
        return_10_atr,
        candle_body_atr,
        candle_close_location,
        upper_wick_ratio,
        lower_wick_ratio,
        range_position_20,
        ema20_slope_atr,
        efficiency_10,
    ]

def apply_strategy_focus(features: list[float], strategy: str) -> list[float]:
    """Apply a true feature mask so StandardScaler cannot undo strategy specialization."""
    focus = STRATEGY_FOCUS.get(strategy)
    if focus is None:
        raise ValueError("ML_STRATEGY_FOCUS_NOT_CONFIGURED")
    if len(features) != len(FEATURE_NAMES):
        raise ValueError("ML_FEATURE_WIDTH_MISMATCH")
    return [
        float(value) if name in focus else 0.0
        for name, value in zip(FEATURE_NAMES, features)
    ]


def triple_barrier_label(
    bars: list[dict[str, float]],
    index: int,
    atr_value: float,
    horizon: int | None = None,
    barrier_atr: float | None = None,
    fallback_atr: float | None = None,
) -> int:
    """Label first barrier touch; fallback marks a directional close at the time barrier."""
    forward = FORWARD_HORIZON if horizon is None else max(1, int(horizon))
    barrier = LABEL_ATR if barrier_atr is None else max(0.1, float(barrier_atr))
    fallback = LABEL_FALLBACK_ATR if fallback_atr is None else max(0.1, float(fallback_atr))
    if atr_value <= 0 or index < 0 or index + forward >= len(bars):
        return 0

    entry = float(bars[index]["close"])
    upper = entry + atr_value * barrier
    lower = entry - atr_value * barrier
    for offset in range(1, forward + 1):
        future = bars[index + offset]
        hit_up = float(future["high"]) >= upper
        hit_down = float(future["low"]) <= lower
        if hit_up and hit_down:
            # OHLC cannot establish which barrier was first inside this candle.
            return 0
        if hit_up:
            return 1
        if hit_down:
            return -1

    final_move_atr = (float(bars[index + forward]["close"]) - entry) / atr_value
    if final_move_atr >= fallback:
        return 1
    if final_move_atr <= -fallback:
        return -1
    return 0


def bars_to_training_arrays(
    bars: list[dict[str, float]], strategy: str
) -> tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray, np.ndarray]:
    rows: list[list[float]] = []
    labels: list[int] = []
    weights: list[float] = []
    sample_times: list[float] = []
    label_end_times: list[float] = []

    for index in range(60, len(bars) - FORWARD_HORIZON):
        features = extract_features_from_bars(bars, index)
        if features is None:
            continue
        features = apply_strategy_focus(features, strategy)
        current = bars[index]["close"]
        current_atr = atr(bars[: index + 1], 14)
        if current <= 0 or not current_atr or current_atr <= 0:
            continue

        label = triple_barrier_label(bars, index, current_atr)
        rows.append(features)
        labels.append(label)
        # Class balancing is handled by the estimators; avoid heuristic event weighting.
        weights.append(1.0)
        sample_times.append(float(bars[index].get("_timestamp", math.nan)))
        label_end_times.append(float(bars[index + FORWARD_HORIZON].get("_timestamp", math.nan)))

    if not rows:
        return (
            np.empty((0, len(FEATURE_NAMES))),
            np.empty((0,), dtype=np.int64),
            np.empty((0,), dtype=np.float32),
            np.empty((0,), dtype=np.float64),
            np.empty((0,), dtype=np.float64),
        )
    return (
        np.asarray(rows, dtype=np.float32),
        np.asarray(labels, dtype=np.int64),
        np.asarray(weights, dtype=np.float32),
        np.asarray(sample_times, dtype=np.float64),
        np.asarray(label_end_times, dtype=np.float64),
    )

class MLP(nn.Module):
    def __init__(self, input_size: int, classes: int = 3):
        super().__init__()
        self.net = nn.Sequential(
            nn.Linear(input_size, 32),
            nn.ReLU(),
            nn.LayerNorm(32),
            nn.Linear(32, 16),
            nn.ReLU(),
            nn.Linear(16, classes),
        )

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        return self.net(x)


class PersistedForest:
    """Small, read-only inference adapter reconstructed from safe numeric arrays."""

    def __init__(self, classes: np.ndarray, trees: list[dict[str, np.ndarray]]):
        self.classes_ = np.asarray(classes).copy()
        self.trees = trees

    def predict_proba(self, features: np.ndarray) -> np.ndarray:
        X = np.asarray(features, dtype=np.float64)
        if X.ndim != 2 or not len(self.trees):
            raise ValueError("ML_PERSISTED_FOREST_INPUT_INVALID")
        output = np.zeros((len(X), len(self.classes_)), dtype=np.float64)

        for tree in self.trees:
            left = tree["children_left"]
            right = tree["children_right"]
            feature = tree["feature"]
            threshold = tree["threshold"]
            values = tree["values"]
            tree_classes = tree["classes"]
            nodes = np.zeros(len(X), dtype=np.int64)

            for _ in range(len(left) + 1):
                active = left[nodes] >= 0
                if not np.any(active):
                    break
                rows = np.flatnonzero(active)
                current_nodes = nodes[rows]
                columns = feature[current_nodes].astype(np.int64)
                if np.any(columns < 0) or np.any(columns >= X.shape[1]):
                    raise ValueError("ML_PERSISTED_FOREST_FEATURE_INVALID")
                go_left = X[rows, columns] <= threshold[current_nodes]
                nodes[rows] = np.where(go_left, left[current_nodes], right[current_nodes])
            else:
                raise ValueError("ML_PERSISTED_FOREST_TREE_DEPTH_INVALID")

            leaf_values = values[nodes, 0, :len(tree_classes)]
            row_totals = np.sum(leaf_values, axis=1, keepdims=True)
            row_totals = np.maximum(row_totals, 1e-12)
            leaf_probabilities = leaf_values / row_totals
            for local_column, encoded_class in enumerate(tree_classes):
                output_column = int(encoded_class)
                if 0 <= output_column < output.shape[1]:
                    output[:, output_column] += leaf_probabilities[:, local_column]

        output /= float(len(self.trees))
        return output


def serialize_model_record(record: dict[str, Any]) -> bytes:
    """Serialize RF, MLP and scaler without pickle/object arrays."""
    if not isinstance(record, dict) or not all(key in record for key in ("rf", "torch", "scaler")):
        raise ValueError("ML_MODEL_RECORD_INVALID")

    rf = record["rf"]
    torch_model = record["torch"]
    scaler = record["scaler"]
    arrays: dict[str, np.ndarray] = {
        "forest_classes": np.asarray(rf.classes_, dtype=np.float64),
        "scaler_mean": np.asarray(scaler.mean_, dtype=np.float64),
        "scaler_scale": np.asarray(scaler.scale_, dtype=np.float64),
        "scaler_var": np.asarray(scaler.var_, dtype=np.float64),
        "scaler_n_features": np.asarray([int(scaler.n_features_in_)], dtype=np.int64),
        "scaler_n_samples_seen": np.asarray(scaler.n_samples_seen_),
    }

    trees_meta: list[dict[str, str]] = []
    for index, estimator in enumerate(rf.estimators_):
        tree = estimator.tree_
        prefix = f"forest_{index:03d}_"
        names = {
            "children_left": prefix + "children_left",
            "children_right": prefix + "children_right",
            "feature": prefix + "feature",
            "threshold": prefix + "threshold",
            "values": prefix + "values",
            "classes": prefix + "classes",
        }
        arrays[names["children_left"]] = np.asarray(tree.children_left, dtype=np.int64)
        arrays[names["children_right"]] = np.asarray(tree.children_right, dtype=np.int64)
        arrays[names["feature"]] = np.asarray(tree.feature, dtype=np.int64)
        arrays[names["threshold"]] = np.asarray(tree.threshold, dtype=np.float64)
        arrays[names["values"]] = np.asarray(tree.value, dtype=np.float64)
        arrays[names["classes"]] = np.asarray(estimator.classes_, dtype=np.float64)
        trees_meta.append(names)

    torch_state_names: dict[str, str] = {}
    for index, (name, tensor) in enumerate(torch_model.state_dict().items()):
        array_name = f"torch_{index:03d}"
        arrays[array_name] = tensor.detach().cpu().numpy().copy()
        torch_state_names[name] = array_name

    excluded = {"rf", "torch", "scaler"}
    metadata = {
        "format": "kingbot-ml-npz-v1",
        "record": {key: value for key, value in record.items() if key not in excluded},
        "forestTreeArrays": trees_meta,
        "torchStateArrays": torch_state_names,
    }
    metadata_bytes = json.dumps(
        metadata,
        separators=(",", ":"),
        default=lambda value: value.item() if isinstance(value, np.generic) else (
            value.tolist() if isinstance(value, np.ndarray) else str(value)
        ),
    ).encode("utf-8")
    arrays["metadata_json"] = np.frombuffer(metadata_bytes, dtype=np.uint8)

    buffer = io.BytesIO()
    np.savez_compressed(buffer, **arrays)
    artifact = buffer.getvalue()
    if not artifact or len(artifact) > 4 * 1024 * 1024:
        raise ValueError("ML_MODEL_ARTIFACT_SIZE_LIMIT")
    return artifact


def deserialize_model_record(artifact: bytes) -> dict[str, Any]:
    """Restore models from NPZ numeric arrays only; object loading is explicitly disabled."""
    if not isinstance(artifact, bytes) or not artifact or len(artifact) > 4 * 1024 * 1024:
        raise ValueError("ML_MODEL_ARTIFACT_INVALID")
    try:
        with np.load(io.BytesIO(artifact), allow_pickle=False) as archive:
            metadata = json.loads(archive["metadata_json"].tobytes().decode("utf-8"))
            if metadata.get("format") != "kingbot-ml-npz-v1":
                raise ValueError("ML_MODEL_ARTIFACT_FORMAT_INVALID")

            def numeric_array(name: str) -> np.ndarray:
                if name not in archive.files:
                    raise ValueError("ML_MODEL_ARTIFACT_ARRAY_MISSING")
                value = np.asarray(archive[name])
                if value.dtype.hasobject or not np.isfinite(value).all():
                    raise ValueError("ML_MODEL_ARTIFACT_ARRAY_INVALID")
                return value.copy()

            trees: list[dict[str, np.ndarray]] = []
            for names in metadata.get("forestTreeArrays", []):
                trees.append({
                    key: numeric_array(array_name)
                    for key, array_name in names.items()
                })
            if not trees:
                raise ValueError("ML_MODEL_ARTIFACT_FOREST_EMPTY")

            forest = PersistedForest(numeric_array("forest_classes"), trees)
            scaler = StandardScaler()
            scaler.mean_ = numeric_array("scaler_mean")
            scaler.scale_ = numeric_array("scaler_scale")
            scaler.var_ = numeric_array("scaler_var")
            scaler.n_features_in_ = int(numeric_array("scaler_n_features")[0])
            n_samples_seen = numeric_array("scaler_n_samples_seen")
            scaler.n_samples_seen_ = n_samples_seen.item() if n_samples_seen.ndim == 0 else n_samples_seen

            torch_model = MLP(len(FEATURE_NAMES), 3)
            restored_state: dict[str, torch.Tensor] = {}
            for parameter_name, array_name in metadata.get("torchStateArrays", {}).items():
                restored_state[parameter_name] = torch.from_numpy(numeric_array(array_name))
            if not restored_state:
                raise ValueError("ML_MODEL_ARTIFACT_TORCH_STATE_EMPTY")
            torch_model.load_state_dict(restored_state, strict=True)
            torch_model.eval()

            record = metadata.get("record")
            if not isinstance(record, dict):
                raise ValueError("ML_MODEL_ARTIFACT_METADATA_INVALID")
            record["rf"] = forest
            record["torch"] = torch_model
            record["scaler"] = scaler
            return record
    except (KeyError, OSError, ValueError, TypeError, json.JSONDecodeError) as error:
        raise ValueError(f"ML_MODEL_ARTIFACT_DECODE_FAILED:{str(error)[:140]}") from error


def train_torch(
    X_train: np.ndarray,
    y_train: np.ndarray,
    X_test: np.ndarray,
    y_test: np.ndarray,
    scaler: StandardScaler,
    sample_weights: np.ndarray,
) -> tuple[MLP, dict[str, float]]:
    np.random.seed(42)
    torch.manual_seed(42)
    train_x = scaler.transform(X_train).astype(np.float32)
    test_x = scaler.transform(X_test).astype(np.float32)
    train_y = np.asarray([LABEL_TO_INDEX[int(value)] for value in y_train], dtype=np.int64)
    test_y = np.asarray([LABEL_TO_INDEX[int(value)] for value in y_test], dtype=np.int64)
    train_w = np.asarray(sample_weights, dtype=np.float32)

    model = MLP(train_x.shape[1], 3)
    optimizer = torch.optim.AdamW(model.parameters(), lr=0.008, weight_decay=0.001)

    counts = np.bincount(train_y, minlength=3).astype(np.float32)
    class_weights = np.where(counts > 0, len(train_y) / np.maximum(counts, 1.0), 0.0)
    class_weights = class_weights / max(class_weights[class_weights > 0].mean(), 1.0)
    loss_fn = nn.CrossEntropyLoss(weight=torch.tensor(class_weights, dtype=torch.float32), reduction="none")

    tx = torch.from_numpy(train_x)
    ty = torch.from_numpy(train_y)
    tw = torch.from_numpy(train_w)

    model.train()
    for _ in range(TORCH_EPOCHS):
        optimizer.zero_grad()
        logits = model(tx)
        losses = loss_fn(logits, ty)
        loss = (losses * tw).mean()
        loss.backward()
        optimizer.step()

    model.eval()
    with torch.no_grad():
        predictions = model(torch.from_numpy(test_x)).argmax(dim=1).numpy() if len(test_x) else np.empty((0,), dtype=np.int64)
    metrics = {
        "accuracy": float(accuracy_score(test_y, predictions)) if len(test_y) else 0.0,
        "balancedAccuracy": float(balanced_accuracy_score(test_y, predictions)) if len(test_y) else 0.0,
        "macroF1": float(f1_score(test_y, predictions, average="macro", zero_division=0)) if len(test_y) else 0.0,
    }
    return model, metrics


def parse_bar_timestamp(value: Any) -> float | None:
    """Parse common broker candle timestamps into UTC epoch seconds."""
    if value is None or value == "":
        return None
    if isinstance(value, (int, float)):
        numeric = float(value)
        if not math.isfinite(numeric) or numeric <= 0:
            return None
        return numeric / 1000.0 if numeric > 1e12 else numeric
    text = str(value).strip()
    if not text:
        return None
    try:
        numeric = float(text)
        if math.isfinite(numeric) and numeric > 0:
            return numeric / 1000.0 if numeric > 1e12 else numeric
        return None
    except ValueError:
        pass
    try:
        normalized = text[:-1] + "+00:00" if text.endswith(("Z", "z")) else text
        parsed = datetime.fromisoformat(normalized)
        if parsed.tzinfo is None:
            parsed = parsed.replace(tzinfo=timezone.utc)
        return parsed.timestamp()
    except (TypeError, ValueError, OverflowError, OSError):
        return None


def normalize_market_bars(bars: Any) -> list[dict[str, float]]:
    if not isinstance(bars, list):
        raise ValueError("ML_MARKET_BARS_INVALID")
    rows: list[dict[str, float]] = []
    timestamped_rows: list[tuple[float, int, dict[str, float]]] = []
    timestamp_presence: list[bool] = []
    for index, bar in enumerate(bars):
        if not isinstance(bar, dict):
            continue
        o = finite(bar.get("open"))
        h = finite(bar.get("high"))
        l = finite(bar.get("low"))
        close = finite(bar.get("close"))
        volume = finite(bar.get("volume"))
        if not all(math.isfinite(v) and v > 0 for v in (o, h, l, close)):
            continue
        if h < max(o, l, close) or l > min(o, h, close):
            continue
        row = {
            "open": o,
            "high": h,
            "low": l,
            "close": close,
            "volume": max(volume, 0.0),
        }
        raw_timestamp = bar.get("time", bar.get("datetime", bar.get("timestamp", bar.get("date"))))
        has_timestamp = raw_timestamp is not None and raw_timestamp != ""
        timestamp_presence.append(has_timestamp)
        if has_timestamp:
            timestamp = parse_bar_timestamp(raw_timestamp)
            if timestamp is None:
                raise ValueError("ML_MARKET_BAR_TIMESTAMP_INVALID")
            row["_timestamp"] = timestamp
            timestamped_rows.append((timestamp, index, row))
        rows.append(row)

    if any(timestamp_presence) and not all(timestamp_presence):
        raise ValueError("ML_MARKET_BAR_TIMESTAMPS_INCONSISTENT")
    if timestamp_presence and all(timestamp_presence):
        timestamped_rows.sort(key=lambda item: (item[0], item[1]))
        # Keep the last source row for a duplicate timestamp.
        deduplicated: dict[float, dict[str, float]] = {}
        for timestamp, _, row in timestamped_rows:
            deduplicated[timestamp] = row
        rows = list(deduplicated.values())

    if len(rows) > MAX_BARS_PER_MARKET:
        rows = rows[-MAX_BARS_PER_MARKET:]
    return rows


def detect_market_regime(market: dict[str, Any], strategy: str) -> str:
    if not isinstance(market, dict):
        return "range"

    explicit = str(market.get("regime") or "").strip().lower()
    if explicit in REGIME_ORDER:
        return explicit

    price = finite(market.get("price") or market.get("close"))
    atr_value = max(finite(market.get("atr") or market.get("atr14")), 1e-12)
    ema_fast = finite(market.get("emaFast") or market.get("ema20"))
    ema_slow = finite(market.get("emaSlow") or market.get("ema50"))
    momentum = clamp(finite(market.get("momentum")), -1.0, 1.0)
    volatility = clamp(finite(market.get("volatility")), 0.0, 1.0)
    adx_value = finite(market.get("adx") or market.get("adx14"), 0.0)
    velocity = clamp(finite(market.get("velocityPoints")) / max(atr_value / max(price, 1e-12), 1e-12), -2.0, 2.0)
    trend_bias = 1.0 if ema_fast > ema_slow else -1.0 if ema_fast < ema_slow else 0.0
    breakout_signal = bool_feature(market.get("breakout")) or bool_feature(market.get("breakoutScan"))
    range_signal = bool_feature(market.get("range")) or bool_feature(market.get("isRange"))
    structure = str(market.get("structure") or "").lower()

    if volatility > 0.8 and abs(momentum) < 0.35:
        return "volatile"
    if range_signal and adx_value < 22.5:
        return "range"
    if breakout_signal and abs(velocity) > 0.6:
        return "breakout"
    if adx_value >= 25.0 and abs(trend_bias) > 0.0:
        return "trend" if trend_bias > 0 else "reversal"
    if abs(momentum) < 0.22 and adx_value < 25.0:
        return "range"
    if momentum < -0.35:
        return "reversal"
    if structure in {"bullish", "bearish"} and abs(momentum) > 0.4:
        return "trend"
    return "trend" if trend_bias > 0 else "reversal" if trend_bias < 0 else "range"


def decide_action(probabilities: np.ndarray, regime: str, direction: int, confidence: float) -> tuple[str, str]:
    sell = float(probabilities[0])
    hold = float(probabilities[1])
    buy = float(probabilities[2])
    signed = buy - sell

    if confidence < 0.58:
        return "ABSTAIN", "low confidence"
    if regime == "volatile" and abs(signed) < 0.18:
        return "ABSTAIN", "volatile regime too unstable"
    if regime == "range" and abs(signed) < 0.16:
        return "HOLD", "range compression without conviction"
    if regime == "reversal" and abs(signed) < 0.14:
        return "HOLD", "reversal not confirmed"
    if regime == "breakout" and abs(signed) < 0.12:
        return "REDUCE", "breakout lacks follow-through"

    if direction > 0 and buy >= max(sell, hold) and buy > 0.36:
        return "BUY", "directional conviction in active regime"
    if direction < 0 and sell >= max(buy, hold) and sell > 0.36:
        return "SELL", "negative conviction in active regime"
    return "HOLD", "probability spread is not strong enough"


def temporal_split_bounds(sample_count: int, train_fraction: float = 0.78) -> tuple[int, int]:
    """Split chronologically and embargo overlapping forward labels."""
    split = max(40, min(sample_count - 20, int(sample_count * train_fraction)))
    train_end = split - FORWARD_HORIZON
    return train_end, split


def global_temporal_split_masks(
    sample_times: np.ndarray,
    label_end_times: np.ndarray,
    train_fraction: float = 0.78,
    group_slices: list[tuple[int, int]] | None = None,
) -> tuple[np.ndarray, np.ndarray, float]:
    """Split at one shared UTC boundary; grouped mode requires a common market window."""
    times = np.asarray(sample_times, dtype=np.float64)
    ends = np.asarray(label_end_times, dtype=np.float64)
    if times.ndim != 1 or ends.ndim != 1 or times.shape != ends.shape or not len(times):
        raise ValueError("ML_GLOBAL_TEMPORAL_SPLIT_INPUT_INVALID")
    if not np.isfinite(times).all() or not np.isfinite(ends).all():
        raise ValueError("ML_GLOBAL_TEMPORAL_SPLIT_TIMESTAMPS_REQUIRED")

    fraction = clamp(float(train_fraction), 0.50, 0.90)
    unique_times = np.unique(times)
    if len(unique_times) < 4:
        raise ValueError("ML_GLOBAL_TEMPORAL_SPLIT_HISTORY_INSUFFICIENT")

    if group_slices is not None:
        if not group_slices:
            raise ValueError("ML_GLOBAL_TEMPORAL_SPLIT_GROUPS_REQUIRED")
        normalized_slices: list[tuple[int, int]] = []
        previous_end = 0
        for raw_start, raw_end in group_slices:
            start, end = int(raw_start), int(raw_end)
            if start < previous_end or end <= start or end > len(times):
                raise ValueError("ML_GLOBAL_TEMPORAL_SPLIT_GROUPS_INVALID")
            normalized_slices.append((start, end))
            previous_end = end

        group_starts = [float(np.min(times[start:end])) for start, end in normalized_slices]
        group_ends = [float(np.max(times[start:end])) for start, end in normalized_slices]
        common_start = max(group_starts)
        common_end = min(group_ends)
        if common_start >= common_end:
            raise ValueError("ML_GLOBAL_TEMPORAL_SPLIT_NO_COMMON_MARKET_WINDOW")

        common_times = np.unique(times[(times >= common_start) & (times <= common_end)])
        if len(common_times) < 4:
            raise ValueError("ML_GLOBAL_TEMPORAL_SPLIT_COMMON_WINDOW_TOO_SHORT")
        desired_index = max(1, min(len(common_times) - 1, int(len(common_times) * fraction)))
        candidate_indices = sorted(
            range(1, len(common_times)),
            key=lambda index: (abs(index - desired_index), index),
        )
        for split_index in candidate_indices:
            cutoff = float(common_times[split_index])
            train_mask = (times < cutoff) & (ends < cutoff)
            test_mask = (times >= cutoff) & (times <= common_end)
            coverage_ok = all(
                int(train_mask[start:end].sum()) >= 40
                and int(test_mask[start:end].sum()) >= 20
                for start, end in normalized_slices
            )
            if coverage_ok:
                return train_mask, test_mask, cutoff
        raise ValueError("ML_GLOBAL_TEMPORAL_SPLIT_MARKET_COVERAGE_INSUFFICIENT")

    split_index = max(1, min(len(unique_times) - 1, int(len(unique_times) * fraction)))
    cutoff = float(unique_times[split_index])
    train_mask = (times < cutoff) & (ends < cutoff)
    test_mask = times >= cutoff
    if int(train_mask.sum()) < 40 or int(test_mask.sum()) < 20:
        raise ValueError("ML_GLOBAL_TEMPORAL_SPLIT_SAMPLES_INSUFFICIENT")
    return train_mask, test_mask, cutoff


def class_distribution(labels: np.ndarray) -> dict[str, Any]:
    """Expose SELL/HOLD/BUY sample counts and proportions for validation audit."""
    values = np.asarray(labels, dtype=np.int64)
    total = int(values.size)
    names = {-1: "SELL", 0: "HOLD", 1: "BUY"}
    counts = {name: int(np.sum(values == label)) for label, name in names.items()}
    ratios = {
        name: round(count / total, 4) if total else 0.0
        for name, count in counts.items()
    }
    return {"samples": total, "counts": counts, "ratios": ratios}

def label_sensitivity_distribution(
    bars: list[dict[str, float]],
    fallback_values: tuple[float, ...] = LABEL_SENSITIVITY_FALLBACKS,
) -> dict[str, dict[str, Any]]:
    """Audit SELL/HOLD/BUY balance across alternative time-barrier fallbacks.

    This is diagnostic only: it does not alter labels used by the current model.
    """
    labels_by_fallback: dict[str, list[int]] = {
        f"{float(value):.2f}": [] for value in fallback_values
    }
    for index in range(60, len(bars) - FORWARD_HORIZON):
        current_atr = atr(bars[:index + 1], 14)
        if current_atr is None or current_atr <= 0:
            continue
        for value in fallback_values:
            key = f"{float(value):.2f}"
            labels_by_fallback[key].append(
                triple_barrier_label(
                    bars,
                    index,
                    current_atr,
                    fallback_atr=float(value),
                )
            )
    return {
        key: class_distribution(np.asarray(values, dtype=np.int64))
        for key, values in labels_by_fallback.items()
    }


def ensemble_probabilities(rf: Any, torch_model: nn.Module, scaled_features: np.ndarray) -> np.ndarray:
    """Return the RF/PyTorch probability blend used during live inference."""
    rf_raw = rf.predict_proba(scaled_features)
    rf_aligned = np.zeros((len(scaled_features), len(LABELS)), dtype=np.float32)
    for column, label in enumerate(rf.classes_):
        label_index = LABEL_TO_INDEX.get(int(label))
        if label_index is not None:
            rf_aligned[:, label_index] = rf_raw[:, column]

    torch_model.eval()
    with torch.no_grad():
        torch_raw = torch.softmax(
            torch_model(torch.from_numpy(np.asarray(scaled_features, dtype=np.float32))),
            dim=1,
        ).cpu().numpy().astype(np.float32)

    blended = rf_aligned * RF_ENSEMBLE_WEIGHT + torch_raw * TORCH_ENSEMBLE_WEIGHT
    return blended / np.maximum(blended.sum(axis=1, keepdims=True), 1e-12)


def ensemble_class_metrics(y_true: np.ndarray, probabilities: np.ndarray) -> dict[str, float]:
    predicted_indices = np.argmax(probabilities, axis=1)
    predicted = np.asarray([INDEX_TO_LABEL[int(value)] for value in predicted_indices], dtype=np.int64)
    return {
        "accuracy": float(accuracy_score(y_true, predicted)),
        "balancedAccuracy": float(balanced_accuracy_score(y_true, predicted)),
        "macroF1": float(f1_score(y_true, predicted, average="macro", zero_division=0)),
    }


def train_model(strategy: str, timeframe: str, markets: list[dict[str, Any]]) -> dict[str, Any]:
    if not MODEL_RESTORE_EVENT.wait(timeout=max(30, int(os.getenv("KINGBOT_ML_RESTORE_WAIT_SEC", "180")))):
        raise RuntimeError("ML_MODEL_RESTORE_PENDING")
    key = f"{strategy}:{timeframe.lower()}"
    if not TRAINING_SEMAPHORE.acquire(blocking=False):
        raise RuntimeError("ML_TRAINING_CAPACITY_BUSY")
    with LOCK:
        if key in TRAINING_KEYS:
            TRAINING_SEMAPHORE.release()
            raise RuntimeError("ML_TRAINING_IN_PROGRESS")
        TRAINING_KEYS.add(key)

    try:
        if not isinstance(markets, list) or not markets:
            raise ValueError("ML_TRAIN_PAYLOAD_REQUIRED")
        if len(markets) > MAX_MARKETS:
            raise ValueError(f"ML_TRAINING_MAX_MARKETS_{MAX_MARKETS}")

        market_parts: list[dict[str, Any]] = []
        total_bar_count = 0
        accepted_markets = 0

        for market in markets:
            if not isinstance(market, dict):
                continue
            symbol = str(market.get("symbol") or "").strip().upper()
            if not symbol or not isinstance(market.get("bars"), list):
                continue

            normalized = normalize_market_bars(market["bars"])
            if len(normalized) < MIN_BARS:
                continue

            accepted_markets += 1
            total_bar_count += len(normalized)
            X_part, y_part, weights_part, sample_times, label_end_times = bars_to_training_arrays(
                normalized, strategy
            )
            if len(X_part) < 90:
                continue

            market_parts.append({
                "symbol": symbol,
                "X": X_part,
                "y": y_part,
                "weights": weights_part,
                "sample_times": sample_times,
                "label_end_times": label_end_times,
                "label_sensitivity": label_sensitivity_distribution(normalized),
            })

        if not market_parts:
            raise ValueError(f"ML_TRAINING_REQUIRES_{MIN_BARS}_BARS")

        timestamped = all(
            np.isfinite(part["sample_times"]).all()
            and np.isfinite(part["label_end_times"]).all()
            for part in market_parts
        )
        train_x_parts: list[np.ndarray] = []
        train_y_parts: list[np.ndarray] = []
        train_w_parts: list[np.ndarray] = []
        test_x_parts: list[np.ndarray] = []
        test_y_parts: list[np.ndarray] = []
        validation_markets: list[dict[str, Any]] = []
        split_timestamp: float | None = None

        if timestamped:
            all_times = np.concatenate([part["sample_times"] for part in market_parts])
            all_label_ends = np.concatenate([part["label_end_times"] for part in market_parts])
            market_slices: list[tuple[int, int]] = []
            offset = 0
            for part in market_parts:
                end = offset + len(part["X"])
                market_slices.append((offset, end))
                offset = end

            train_mask, test_mask, split_timestamp = global_temporal_split_masks(
                all_times,
                all_label_ends,
                group_slices=market_slices,
            )
            offset = 0
            for part in market_parts:
                count = len(part["X"])
                local_train = train_mask[offset:offset + count]
                local_test = test_mask[offset:offset + count]
                offset += count
                train_count = int(local_train.sum())
                test_count = int(local_test.sum())
                eligible = train_count >= 40 and test_count >= 20
                validation_markets.append({
                    "symbol": part["symbol"],
                    "accepted": eligible,
                    "samples": count,
                    "trainSamples": train_count,
                    "testSamples": test_count,
                    "trainClassDistribution": class_distribution(part["y"][local_train]),
                    "testClassDistribution": class_distribution(part["y"][local_test]),
                    "labelSensitivity": part["label_sensitivity"],
                    "splitTimestamp": split_timestamp,
                    "embargo": "label-end-before-global-cutoff",
                })
                if eligible:
                    train_x_parts.append(part["X"][local_train])
                    train_y_parts.append(part["y"][local_train])
                    train_w_parts.append(part["weights"][local_train])
                    test_x_parts.append(part["X"][local_test])
                    test_y_parts.append(part["y"][local_test])
            validation_type = "global-common-window-purged-holdout"
        else:
            # Providers without timestamps retain a per-market chronological split.
            for part in market_parts:
                train_end, test_start = temporal_split_bounds(len(part["X"]))
                X_train_part = part["X"][:train_end]
                X_test_part = part["X"][test_start:]
                y_train_part = part["y"][:train_end]
                y_test_part = part["y"][test_start:]
                w_train_part = part["weights"][:train_end]
                eligible = (
                    train_end >= 40
                    and len(X_test_part) >= 20
                    and len(set(int(v) for v in y_train_part)) >= 3
                )
                validation_markets.append({
                    "symbol": part["symbol"],
                    "accepted": eligible,
                    "samples": len(part["X"]),
                    "trainSamples": len(X_train_part),
                    "testSamples": len(X_test_part),
                    "trainClassDistribution": class_distribution(y_train_part),
                    "testClassDistribution": class_distribution(y_test_part),
                    "embargoBars": int(test_start - train_end),
                })
                if eligible:
                    train_x_parts.append(X_train_part)
                    train_y_parts.append(y_train_part)
                    train_w_parts.append(w_train_part)
                    test_x_parts.append(X_test_part)
                    test_y_parts.append(y_test_part)
            validation_type = "per-market-temporal-holdout-with-label-embargo"

        validated_markets = sum(1 for row in validation_markets if row.get("accepted"))
        required_markets = MIN_VALIDATION_MARKETS
        if validated_markets < required_markets:
            raise ValueError(
                "ML_TRAINING_MARKET_COVERAGE_INSUFFICIENT:"
                f"validated={validated_markets},required={required_markets},"
                f"received={len(market_parts)}"
            )
        if not train_x_parts or not test_x_parts:
            raise ValueError("ML_TRAINING_TEMPORAL_SPLIT_INSUFFICIENT")

        X_train = np.concatenate(train_x_parts, axis=0)
        y_train = np.concatenate(train_y_parts, axis=0)
        weights_train = np.concatenate(train_w_parts, axis=0)
        X_test = np.concatenate(test_x_parts, axis=0)
        y_test = np.concatenate(test_y_parts, axis=0)

        # Feedback may enter training only when its capture time precedes the
        # evaluation cutoff. Without candle timestamps, temporal order is unknown.
        train_label_distribution = class_distribution(y_train)
        test_label_distribution = class_distribution(y_test)
        validation_market_symbols = sorted(
            row["symbol"] for row in validation_markets if row.get("accepted")
        )
        market_coverage = {
            "inputMarkets": len(market_parts),
            "validatedMarkets": validated_markets,
            "requiredMarkets": required_markets,
            "symbols": validation_market_symbols,
        }

        with LOCK:
            feedback = [
                row for row in FEEDBACK_ROWS
                if timestamped
                and split_timestamp is not None
                and finite(row.get("marketAsOf"), math.inf) < split_timestamp
                and finite(row.get("settledAt"), math.inf) < split_timestamp
                and str(row.get("strategy")) == strategy
                and str(row.get("timeframe")) == timeframe.lower()
                and isinstance(row.get("features"), list)
            ][-MAX_FEEDBACK_ROWS:]
        if feedback:
            feedback_x = np.asarray([row["features"] for row in feedback], dtype=np.float32)
            feedback_y = np.asarray([int(row["label"]) for row in feedback], dtype=np.int64)
            feedback_w = np.asarray([
                1.5 if row.get("outcome") in {"WIN", "LOSS"} else 1.0
                for row in feedback
            ], dtype=np.float32)
            if feedback_x.ndim == 2 and feedback_x.shape[1] == len(FEATURE_NAMES):
                X_train = np.concatenate([X_train, feedback_x], axis=0)
                y_train = np.concatenate([y_train, feedback_y], axis=0)
                weights_train = np.concatenate([weights_train, feedback_w], axis=0)

        if len(X_train) < 70 or len(X_test) < 30:
            raise ValueError("ML_TRAINING_FEATURES_INSUFFICIENT")

        train_classes = sorted(set(int(v) for v in y_train))
        test_classes = sorted(set(int(v) for v in y_test))
        if len(train_classes) < 3:
            raise ValueError("ML_TRAINING_REQUIRES_BUY_SELL_HOLD_TRAIN_CLASSES")
        if len(test_classes) < 2:
            raise ValueError("ML_TRAINING_REQUIRES_DIRECTIONAL_TEST_CLASSES")

        scaler = StandardScaler()
        scaler.fit(X_train)
        X_train_scaled = scaler.transform(X_train).astype(np.float32)
        X_test_scaled = scaler.transform(X_test).astype(np.float32)

        rf = RandomForestClassifier(
            n_estimators=MAX_RF_TREES,
            max_depth=7,
            min_samples_leaf=4,
            random_state=42,
            class_weight="balanced_subsample",
            n_jobs=1,
        )
        rf.fit(X_train_scaled, y_train, sample_weight=weights_train)

        rf_pred = rf.predict(X_test_scaled)
        rf_metrics = {
            "accuracy": float(accuracy_score(y_test, rf_pred)),
            "balancedAccuracy": float(balanced_accuracy_score(y_test, rf_pred)),
            "macroF1": float(f1_score(y_test, rf_pred, average="macro", zero_division=0)),
        }

        torch_model, torch_metrics = train_torch(
            X_train, y_train, X_test, y_test, scaler, weights_train
        )

        ensemble_test_probabilities = ensemble_probabilities(rf, torch_model, X_test_scaled)
        ensemble_metrics = ensemble_class_metrics(y_test, ensemble_test_probabilities)

        quality_gate = (
            ensemble_metrics["balancedAccuracy"] >= 0.36
            and ensemble_metrics["macroF1"] >= 0.34
            and len(X_test) >= 30
        )
        if not quality_gate:
            raise ValueError(
                "ML_MODEL_QUALITY_GATE_FAILED:"
                f"balanced={ensemble_metrics['balancedAccuracy']:.3f},"
                f"f1={ensemble_metrics['macroF1']:.3f},"
                f"test={len(X_test)}"
            )

        candidate_score = (
            ensemble_metrics["balancedAccuracy"] * 0.60
            + ensemble_metrics["macroF1"] * 0.40
        )
        with LOCK:
            incumbent = MODELS.get(key)
            incumbent_compatible = bool(
                incumbent and incumbent.get("feature_version") == FEATURE_VERSION
            )
            incumbent_score = float(incumbent.get("selection_score", 0.0)) if incumbent_compatible else 0.0
        promote = not incumbent_compatible or candidate_score >= incumbent_score - 0.0025
        trained_at = time.time()
        model_record = {
            "rf": rf,
            "torch": torch_model,
            "scaler": scaler,
            "trained_at": trained_at,
            "strategy": strategy,
            "symbols": sorted(
                {row["symbol"] for row in validation_markets if row.get("accepted")}
            ),
            "timeframe": timeframe.lower(),
            "samples": int(len(X_train) + len(X_test)),
            "train_samples": int(len(X_train)),
            "test_samples": int(len(X_test)),
            "rf_accuracy": rf_metrics["accuracy"],
            "rf_balanced_accuracy": rf_metrics["balancedAccuracy"],
            "rf_macro_f1": rf_metrics["macroF1"],
            "torch_accuracy": torch_metrics["accuracy"],
            "torch_balanced_accuracy": torch_metrics["balancedAccuracy"],
            "torch_macro_f1": torch_metrics["macroF1"],
            "ensemble_accuracy": ensemble_metrics["accuracy"],
            "ensemble_balanced_accuracy": ensemble_metrics["balancedAccuracy"],
            "ensemble_macro_f1": ensemble_metrics["macroF1"],
            "quality_gate": quality_gate,
            "bar_count": total_bar_count,
            "feature_version": FEATURE_VERSION,
            "validation": {
                "type": validation_type,
                "trainFraction": 0.78,
                "embargoBars": FORWARD_HORIZON,
                "splitTimestamp": split_timestamp,
                "markets": validation_markets,
                "marketCoverage": market_coverage,
                "classDistribution": {
                    "train": train_label_distribution,
                    "test": test_label_distribution,
                },
            },
            "selection_score": candidate_score,
            "promotion": "CHAMPION" if promote else "CHALLENGER",
            "promoted_at": trained_at if promote else None,
            "feedbackVersion": FEEDBACK_VERSION,
            "feedbackRowsUsed": len(feedback),
            "regimeAware": True,
            "supportedRegimes": REGIME_ORDER,
        }
        if os.getenv("KINGBOT_ML_ARTIFACTS_URL", "").strip():
            try:
                artifact_bytes = serialize_model_record(model_record)
                save_model_artifact("champion" if promote else "challenger", key, artifact_bytes)
            except Exception as error:
                raise RuntimeError(f"ML_MODEL_PERSISTENCE_FAILED:{str(error)[:140]}") from error

        with LOCK:
            if promote:
                MODELS[key] = model_record
            else:
                CHALLENGERS[key] = model_record
            while len(MODELS) > MAX_MODELS:
                oldest = min(MODELS.items(), key=lambda item: item[1].get("trained_at", 0))[0]
                MODELS.pop(oldest, None)

        return {
            **model_status(key),
            "candidate": {
                "selectionScore": candidate_score,
                "promotion": "CHAMPION" if promote else "CHALLENGER",
                "incumbentSelectionScore": incumbent_score,
            },
            "dataset": {
                "marketsAccepted": accepted_markets,
                "marketCoverage": market_coverage,
                "marketValidation": validation_markets,
                "symbols": validation_market_symbols,
                "bars": total_bar_count,
                "trainSamples": int(len(X_train)),
                "testSamples": int(len(X_test)),
                "classesTrain": train_classes,
                "classesTest": test_classes,
                "classDistributionTrain": train_label_distribution,
                "classDistributionTest": test_label_distribution,
                "labelSensitivityByMarket": [
                    {"symbol": row["symbol"], "fallbacks": row["labelSensitivity"]}
                    for row in validation_markets if row.get("accepted")
                ],
                "forwardBars": FORWARD_HORIZON,
                "labelAtr": LABEL_ATR,
                "temporalAlignment": "GLOBAL_TIMESTAMPED" if timestamped else "PER_MARKET_FALLBACK",
                "splitTimestamp": split_timestamp,
            },
            "validation": {
                "type": validation_type,
                "rf": rf_metrics,
                "pytorch": torch_metrics,
                "ensemble": ensemble_metrics,
                "qualityGate": quality_gate,
            },
            "regimeAware": True,
            "supportedRegimes": REGIME_ORDER,
        }
    finally:
        with LOCK:
            TRAINING_KEYS.discard(key)
        TRAINING_SEMAPHORE.release()

def model_status(key: str) -> dict[str, Any]:
    item = MODELS.get(key)
    if not item:
        return {"ready": False, "status": "MODEL_NOT_READY", "key": key}
    return {
        "ready": True,
        "status": "TRAINED",
        "key": key,
        "strategy": item["strategy"],
        "symbols": item["symbols"],
        "timeframe": item["timeframe"],
        "trainedAt": item["trained_at"],
        "samples": item["samples"],
        "trainSamples": item.get("train_samples", 0),
        "testSamples": item.get("test_samples", 0),
        "barCount": item["bar_count"],
        "rfAccuracy": round(item["rf_accuracy"] * 100.0, 2),
        "rfBalancedAccuracy": round(item.get("rf_balanced_accuracy", 0.0) * 100.0, 2),
        "rfMacroF1": round(item.get("rf_macro_f1", 0.0) * 100.0, 2),
        "torchAccuracy": round(item["torch_accuracy"] * 100.0, 2),
        "torchBalancedAccuracy": round(item.get("torch_balanced_accuracy", 0.0) * 100.0, 2),
        "torchMacroF1": round(item.get("torch_macro_f1", 0.0) * 100.0, 2),
        "ensembleAccuracy": round(item.get("ensemble_accuracy", 0.0) * 100.0, 2),
        "ensembleBalancedAccuracy": round(item.get("ensemble_balanced_accuracy", 0.0) * 100.0, 2),
        "ensembleMacroF1": round(item.get("ensemble_macro_f1", 0.0) * 100.0, 2),
        "qualityGate": bool(item.get("quality_gate", False)),
        "validationType": item.get("validation", {}).get("type", "unknown"),
        "selectionScore": round(float(item.get("selection_score", 0.0)), 4),
        "promotion": item.get("promotion", "CHAMPION"),
        "feedbackVersion": item.get("feedbackVersion"),
        "feedbackRowsUsed": item.get("feedbackRowsUsed", 0),
        "featureVersion": item["feature_version"],
        "libraries": ["scikit-learn", "PyTorch"],
        "regimeAware": bool(item.get("regimeAware", False)),
        "supportedRegimes": item.get("supportedRegimes", REGIME_ORDER),
    }


def feedback_market_bars(market: dict[str, Any]) -> list[dict[str, float]]:
    """Require a fully timestamped OHLC history for a realized trade sample."""
    raw_bars = market.get("mlBars")
    if not isinstance(raw_bars, list):
        multi_timeframe = market.get("multiTimeframe")
        execution = multi_timeframe.get("execution") if isinstance(multi_timeframe, dict) else None
        raw_bars = execution.get("mlBars") if isinstance(execution, dict) else None
    if not isinstance(raw_bars, list):
        raise ValueError("ML_FEEDBACK_MARKET_BARS_REQUIRED")
    bars = normalize_market_bars(raw_bars)
    if len(bars) < 60:
        raise ValueError("ML_FEEDBACK_MARKET_HISTORY_INSUFFICIENT")
    if any("_timestamp" not in bar for bar in bars):
        raise ValueError("ML_FEEDBACK_MARKET_TIMESTAMPS_REQUIRED")
    return bars


def restore_feedback_records(items: Any) -> list[dict[str, Any]]:
    """Validate rows loaded from PostgreSQL before making them available to training."""
    if not isinstance(items, list):
        raise ValueError("ML_FEEDBACK_STORE_ITEMS_INVALID")
    restored: dict[str, dict[str, Any]] = {}
    valid_outcomes = {"WIN", "LOSS", "BREAKEVEN", "INVALIDATED"}
    for item in items:
        if not isinstance(item, dict):
            continue
        try:
            decision_id = str(uuid.UUID(str(item.get("decisionId") or ""))).lower()
            strategy = str(item.get("strategy") or "").strip().lower()
            symbol = str(item.get("symbol") or "").strip().upper()
            timeframe = str(item.get("timeframe") or "5m").strip().lower()
            direction = str(item.get("direction") or "").strip().upper()
            outcome = str(item.get("outcome") or "").strip().upper()
            label = int(item.get("label"))
            features = item.get("features")
            market_as_of = parse_bar_timestamp(item.get("marketAsOf"))
            settled_at = parse_bar_timestamp(item.get("settledAt"))
            received_at = parse_bar_timestamp(item.get("receivedAt")) or time.time()
            pnl = float(item.get("pnl"))
            r_multiple = float(item.get("rMultiple"))
            if strategy not in STRATEGY_FOCUS or not symbol or not timeframe:
                continue
            if direction not in {"BUY", "SELL"} or outcome not in valid_outcomes:
                continue
            expected_label = 0 if outcome == "BREAKEVEN" else (
                1 if ((direction == "BUY") == (outcome == "WIN")) else -1
            )
            if label != expected_label or not isinstance(features, list) or len(features) != len(FEATURE_NAMES):
                continue
            feature_values = [float(value) for value in features]
            if not all(math.isfinite(value) for value in feature_values):
                continue
            if market_as_of is None or settled_at is None or settled_at <= market_as_of:
                continue
            if not math.isfinite(pnl) or not math.isfinite(r_multiple):
                continue
            if ((outcome == "WIN" and pnl <= 0) or
                    (outcome in {"LOSS", "INVALIDATED"} and pnl >= 0) or
                    (outcome == "BREAKEVEN" and pnl != 0)):
                continue
            restored[decision_id] = {
                "decisionId": decision_id,
                "strategy": strategy,
                "symbol": symbol,
                "timeframe": timeframe,
                "direction": direction,
                "outcome": outcome,
                "label": label,
                "features": feature_values,
                "marketAsOf": market_as_of,
                "settledAt": settled_at,
                "pnl": pnl,
                "rMultiple": r_multiple,
                "receivedAt": received_at,
            }
        except (TypeError, ValueError, OverflowError):
            continue
    return sorted(restored.values(), key=lambda row: row["receivedAt"])


def current_market_features(market: dict[str, Any], strategy: str) -> np.ndarray:
    """Build live features with the exact same OHLC extractor used during training."""
    if not isinstance(market, dict):
        raise ValueError("ML_PREDICT_MARKET_DATA_INVALID")

    raw_bars = market.get("mlBars")
    if not isinstance(raw_bars, list):
        multi_timeframe = market.get("multiTimeframe")
        execution = multi_timeframe.get("execution") if isinstance(multi_timeframe, dict) else None
        raw_bars = execution.get("mlBars") if isinstance(execution, dict) else None

    if not isinstance(raw_bars, list):
        raise ValueError("ML_PREDICT_OHLC_FEATURES_REQUIRED")

    bars = normalize_market_bars(raw_bars)
    if len(bars) < 60:
        raise ValueError("ML_PREDICT_OHLC_HISTORY_INSUFFICIENT")

    features = extract_features_from_bars(bars, len(bars) - 1)
    if features is None:
        raise ValueError("ML_PREDICT_OHLC_FEATURES_UNAVAILABLE")

    values = apply_strategy_focus(features, strategy)
    array = np.asarray([values], dtype=np.float32)
    if array.shape != (1, len(FEATURE_NAMES)) or not np.isfinite(array).all():
        raise ValueError("ML_PREDICT_FEATURES_INVALID")
    return array

def record_feedback(
    strategy: str,
    symbol: str,
    timeframe: str,
    direction: str,
    outcome: str,
    market: dict[str, Any],
    pnl: float | None = None,
    r_multiple: float | None = None,
    decision_id: str | None = None,
    settled_at: Any = None,
) -> dict[str, Any]:
    normalized_direction = str(direction or "").strip().upper()
    normalized_outcome = str(outcome or "").strip().upper()
    if normalized_direction not in {"BUY", "SELL"}:
        raise ValueError("ML_FEEDBACK_DIRECTION_INVALID")
    if normalized_outcome not in {"WIN", "LOSS", "BREAKEVEN", "INVALIDATED"}:
        raise ValueError("ML_FEEDBACK_OUTCOME_INVALID")
    if not isinstance(market, dict):
        raise ValueError("ML_FEEDBACK_MARKET_REQUIRED")

    try:
        normalized_decision_id = str(uuid.UUID(str(decision_id or ""))).lower()
    except (TypeError, ValueError, AttributeError) as error:
        raise ValueError("ML_FEEDBACK_DECISION_ID_INVALID") from error

    normalized_bars = feedback_market_bars(market)
    market_as_of = float(normalized_bars[-1]["_timestamp"])
    settled_timestamp = parse_bar_timestamp(settled_at)
    if settled_timestamp is None:
        raise ValueError("ML_FEEDBACK_SETTLEMENT_TIMESTAMP_REQUIRED")
    if settled_timestamp <= market_as_of or settled_timestamp > time.time() + 60:
        raise ValueError("ML_FEEDBACK_TIMESTAMP_ORDER_INVALID")

    normalized_pnl = float(pnl) if pnl is not None else math.nan
    normalized_r_multiple = float(r_multiple) if r_multiple is not None else math.nan
    if not math.isfinite(normalized_pnl) or not math.isfinite(normalized_r_multiple):
        raise ValueError("ML_FEEDBACK_SETTLEMENT_METRICS_REQUIRED")
    if ((normalized_outcome == "WIN" and normalized_pnl <= 0) or
            (normalized_outcome in {"LOSS", "INVALIDATED"} and normalized_pnl >= 0) or
            (normalized_outcome == "BREAKEVEN" and normalized_pnl != 0)):
        raise ValueError("ML_FEEDBACK_OUTCOME_PNL_MISMATCH")

    features = current_market_features(market, strategy)[0].astype(float).tolist()
    label = 0 if normalized_outcome == "BREAKEVEN" else (
        1 if ((normalized_direction == "BUY") == (normalized_outcome == "WIN")) else -1
    )
    received_at = time.time()
    row = {
        "decisionId": normalized_decision_id,
        "strategy": strategy,
        "symbol": str(symbol or "").upper(),
        "timeframe": str(timeframe or "5m").lower(),
        "direction": normalized_direction,
        "outcome": normalized_outcome,
        "label": int(label),
        "features": features,
        "marketAsOf": market_as_of,
        "settledAt": settled_timestamp,
        "pnl": normalized_pnl,
        "rMultiple": normalized_r_multiple,
        "receivedAt": received_at,
    }
    persisted_payload = {
        **row,
        "settledAt": datetime.fromtimestamp(settled_timestamp, timezone.utc).isoformat(),
    }
    try:
        persistence_result = save_feedback_row(persisted_payload)
    except Exception as error:
        raise RuntimeError(f"ML_FEEDBACK_PERSISTENCE_FAILED:{str(error)[:140]}") from error

    with LOCK:
        if not any(existing.get("decisionId") == normalized_decision_id for existing in FEEDBACK_ROWS):
            FEEDBACK_ROWS.append(row)
        if len(FEEDBACK_ROWS) > MAX_FEEDBACK_ROWS:
            del FEEDBACK_ROWS[:len(FEEDBACK_ROWS) - MAX_FEEDBACK_ROWS]
        feedback_count = len(FEEDBACK_ROWS)

    duplicate = bool(persistence_result.get("duplicate", False))
    return {
        "ok": True,
        "status": "ML_FEEDBACK_ALREADY_RECORDED" if duplicate else "ML_FEEDBACK_RECORDED",
        "decisionId": normalized_decision_id,
        "strategy": strategy,
        "symbol": row["symbol"],
        "timeframe": row["timeframe"],
        "outcome": normalized_outcome,
        "label": label,
        "duplicate": duplicate,
        "feedbackRows": feedback_count,
        "retrainRecommended": feedback_count >= MIN_FEEDBACK_RETRAIN,
        "feedbackVersion": FEEDBACK_VERSION,
    }

def prediction_archive_metadata(item: dict[str, Any], market: dict[str, Any], timeframe: str) -> dict[str, Any]:
    """Return auditable prediction provenance; never infer a missing training cutoff."""
    raw_bars = market.get("mlBars")
    if not isinstance(raw_bars, list):
        multi_timeframe = market.get("multiTimeframe")
        execution = multi_timeframe.get("execution") if isinstance(multi_timeframe, dict) else None
        raw_bars = execution.get("mlBars") if isinstance(execution, dict) else None

    normalized_bars = normalize_market_bars(raw_bars) if isinstance(raw_bars, list) else []
    market_as_of = None
    market_entry_price = None
    market_atr_value = None
    if normalized_bars:
        if "_timestamp" in normalized_bars[-1]:
            market_as_of = float(normalized_bars[-1]["_timestamp"])
        try:
            candidate_price = float(normalized_bars[-1]["close"])
            candidate_atr = atr(normalized_bars, 14)
            if math.isfinite(candidate_price) and candidate_price > 0:
                market_entry_price = candidate_price
            if candidate_atr is not None and math.isfinite(float(candidate_atr)) and float(candidate_atr) > 0:
                market_atr_value = float(candidate_atr)
        except (KeyError, TypeError, ValueError, OverflowError):
            market_entry_price = None
            market_atr_value = None

    validation = item.get("validation") if isinstance(item.get("validation"), dict) else {}
    validation_type = str(validation.get("type") or "")
    raw_cutoff = validation.get("splitTimestamp")
    training_cutoff = None
    if validation_type == "global-common-window-purged-holdout":
        try:
            candidate = float(raw_cutoff)
            if math.isfinite(candidate):
                training_cutoff = candidate
        except (TypeError, ValueError, OverflowError):
            training_cutoff = None

    return {
        "validationType": validation_type or None,
        "trainingDataAvailableThroughAt": training_cutoff,
        "marketAsOfAt": market_as_of,
        "marketEntryPrice": market_entry_price,
        "marketAtr": market_atr_value,
        "timeframeSeconds": TIMEFRAME_SECONDS.get(str(timeframe or "").strip().lower()),
        "forwardHorizonBars": FORWARD_HORIZON,
        "labelMethod": "TRIPLE_BARRIER_FIRST_TOUCH_BAR_V1",
        "labelAtr": LABEL_ATR,
        "labelFallbackAtr": LABEL_FALLBACK_ATR,
    }


def predict_model(strategy: str, symbol: str, timeframe: str, market: dict[str, Any]) -> dict[str, Any]:
    key = f"{strategy}:{timeframe.lower()}"
    with LOCK:
        item = MODELS.get(key)
    if not item:
        return {"ok": True, "ready": False, "status": "MODEL_NOT_READY", "modelKey": key}

    price = finite(market.get("price") or market.get("close"))
    atr_value = finite(market.get("atr") or market.get("atr14"))
    if price <= 0 or atr_value <= 0:
        raise ValueError("ML_PREDICT_MARKET_DATA_INVALID")
    if not PREDICTION_SEMAPHORE.acquire(timeout=0.8):
        return {"ok": True, "ready": False, "status": "ML_PREDICTION_CAPACITY_BUSY", "modelKey": key}
    try:
        if not bool(item.get("quality_gate", False)):
            return {"ok": True, "ready": False, "status": "MODEL_QUALITY_GATE_BLOCKED", "modelKey": key}
        X = current_market_features(market, strategy)
        scaled = item["scaler"].transform(X).astype(np.float32)

        probs = ensemble_probabilities(item["rf"], item["torch"], scaled)[0]
        best_index = int(np.argmax(probs))
        direction = int(INDEX_TO_LABEL[best_index])
        confidence = float(probs[best_index])
        signed_score = float((probs[2] - probs[0]) * 100.0)

        if confidence < 0.55 or abs(signed_score) < 12.0:
            direction = 0

        regime = detect_market_regime(market, strategy)
        action, action_reason = decide_action(probs, regime, direction, confidence)
        action_is_trade = action in {"BUY", "SELL"}
        if not action_is_trade:
            direction = 0
        risk_mode = REGIME_RISK_MODE.get(regime, "neutral")

        focus = STRATEGY_FOCUS.get(strategy, set())
        focus_note = ",".join(sorted(focus))
        prediction_generated_at = time.time()
        archive_metadata = prediction_archive_metadata(item, market, timeframe)

        return {
            "ok": True,
            "ready": True,
            "status": "LIVE_ML_SIGNAL",
            "strategy": strategy,
            "symbol": symbol.upper(),
            "timeframe": timeframe.lower(),
            "direction": "BUY" if direction > 0 else "SELL" if direction < 0 else "HOLD",
            "confidence": round(confidence * 100.0, 2),
            "score": round(signed_score, 2),
            "regime": regime,
            "riskMode": risk_mode,
            "decision": action,
            "decisionReason": action_reason,
            "probabilities": {
                "sell": round(float(probs[0]) * 100.0, 2),
                "hold": round(float(probs[1]) * 100.0, 2),
                "buy": round(float(probs[2]) * 100.0, 2),
            },
            "models": {
                "scikitLearn": {
                    "accuracy": round(item["rf_accuracy"] * 100.0, 2),
                    "balancedAccuracy": round(item.get("rf_balanced_accuracy", 0.0) * 100.0, 2),
                    "macroF1": round(item.get("rf_macro_f1", 0.0) * 100.0, 2),
                    "weight": 0.55,
                },
                "pytorch": {
                    "accuracy": round(item["torch_accuracy"] * 100.0, 2),
                    "balancedAccuracy": round(item.get("torch_balanced_accuracy", 0.0) * 100.0, 2),
                    "macroF1": round(item.get("torch_macro_f1", 0.0) * 100.0, 2),
                    "weight": 0.45,
                },
            },
            "focusFeatures": focus_note,
            "focusScale": "1.00 focus / 0.25 non-focus",
            "modelKey": key,
            "featureVersion": item["feature_version"],
            "trainedAt": item["trained_at"],
            "generatedAt": prediction_generated_at,
            **archive_metadata,
            "regimeAware": True,
            "supportedRegimes": REGIME_ORDER,
        }
    finally:
        PREDICTION_SEMAPHORE.release()


class Handler(BaseHTTPRequestHandler):
    server_version = "KINGBOT-ML/1.0"

    def _json(self, status: int, body: dict[str, Any]) -> None:
        encoded = json.dumps(body, separators=(",", ":")).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(encoded)))
        self.end_headers()
        self.wfile.write(encoded)

    def _authorized(self) -> bool:
        if not SECRET:
            return False
        provided = self.headers.get("x-kingbot-ml-secret", "")
        return hmac.compare_digest(provided, SECRET)

    def _body(self) -> dict[str, Any] | None:
        try:
            length = int(self.headers.get("Content-Length", "0"))
        except ValueError:
            return None
        if length <= 0 or length > MAX_BODY_BYTES:
            return None
        raw = self.rfile.read(length)
        try:
            data = json.loads(raw.decode("utf-8"))
            return data if isinstance(data, dict) else None
        except (UnicodeDecodeError, json.JSONDecodeError):
            return None

    def do_GET(self) -> None:
        if self.path == "/health":
            self._json(200, {
                "ok": True,
                "service": "KINGBOT ML Signal Service",
                "stage": "AI_STRATEGIES",
                "purpose": "ML_SIGNAL_GENERATION",
                "libraries": ["scikit-learn", "PyTorch"],
                "modelsLoaded": len(MODELS),
                "configured": bool(SECRET),
                "ready": bool(SECRET) and MODEL_RESTORE_EVENT.is_set(),
                "persistenceConfigured": bool(os.getenv("KINGBOT_ML_ARTIFACTS_URL", "").strip()),
                "modelRestoreStatus": MODEL_RESTORE_STATUS,
                "persistedModelsLoaded": PERSISTED_MODELS_LOADED,
                "training": len(TRAINING_KEYS),
                "feedbackRows": len(FEEDBACK_ROWS),
                "persistedFeedbackRows": PERSISTED_FEEDBACK_LOADED,
                "feedbackRestoreStatus": FEEDBACK_RESTORE_STATUS,
                "feedbackPersistenceConfigured": bool(os.getenv("KINGBOT_ML_ARTIFACTS_URL", "").strip()),
                "feedbackVersion": FEEDBACK_VERSION,
                "championModels": len(MODELS),
                "challengerModels": len(CHALLENGERS),
                "maxModels": MAX_MODELS,
                "maxPredictions": MAX_PREDICTIONS,
                "maxConcurrentTraining": MAX_CONCURRENT_TRAINING,
                "rfTrees": MAX_RF_TREES,
                "torchEpochs": TORCH_EPOCHS,
                "torchThreads": TORCH_THREADS,
                "regimeAware": True,
                "supportedRegimes": REGIME_ORDER,
            })
            return
        if self.path == "/models":
            if not self._authorized():
                self._json(401, {"ok": False, "error": "ML_SERVICE_UNAUTHORIZED"})
                return
            with LOCK:
                statuses = []
                for key in MODELS:
                    item = model_status(key)
                    challenger = CHALLENGERS.get(key)
                    if challenger:
                        item["challenger"] = {
                            "trainedAt": challenger.get("trained_at"),
                            "selectionScore": round(float(challenger.get("selection_score", 0.0)), 4),
                            "balancedAccuracy": round(float(challenger.get("ensemble_balanced_accuracy", 0.0)) * 100.0, 2),
                            "macroF1": round(float(challenger.get("ensemble_macro_f1", 0.0)) * 100.0, 2),
                            "samples": challenger.get("samples", 0)
                        }
                    statuses.append(item)
            self._json(200, {"ok": True, "stage": "AI_STRATEGIES", "models": statuses, "challengers": len(CHALLENGERS)})
            return
        self._json(404, {"ok": False, "error": "NOT_FOUND"})

    def do_POST(self) -> None:
        if not self._authorized():
            self._json(401, {"ok": False, "error": "ML_SERVICE_UNAUTHORIZED"})
            return
        body = self._body()
        if body is None:
            self._json(400, {"ok": False, "error": "ML_PAYLOAD_INVALID"})
            return

        try:
            path = self.path.split("?", 1)[0]
            if path == "/train":
                strategy = str(body.get("botId") or "").strip().lower()
                timeframe = str(body.get("timeframe") or "5m").strip().lower()
                markets = body.get("markets")
                if not isinstance(markets, list):
                    symbol = str(body.get("symbol") or "").strip().upper()
                    bars = body.get("bars")
                    markets = [{"symbol": symbol, "bars": bars}] if symbol and isinstance(bars, list) else []
                if strategy not in STRATEGY_FOCUS:
                    self._json(400, {"ok": False, "error": "ML_STRATEGY_INVALID"})
                    return
                if not markets:
                    self._json(400, {"ok": False, "error": "ML_TRAIN_PAYLOAD_REQUIRED"})
                    return
                result = train_model(strategy, timeframe, markets)
                self._json(200, {"ok": True, "stage": "AI_STRATEGIES", **result})
                return

            if path == "/feedback":
                strategy = str(body.get("botId") or "").strip().lower()
                symbol = str(body.get("symbol") or "").strip().upper()
                timeframe = str(body.get("timeframe") or "5m").strip().lower()
                direction = str(body.get("direction") or "").strip().upper()
                outcome = str(body.get("outcome") or "").strip().upper()
                market = body.get("market")
                if strategy not in STRATEGY_FOCUS or not symbol or not isinstance(market, dict):
                    self._json(400, {"ok": False, "error": "ML_FEEDBACK_PAYLOAD_REQUIRED"})
                    return
                result = record_feedback(
                    strategy, symbol, timeframe, direction, outcome, market,
                    body.get("pnl"), body.get("rMultiple"),
                    body.get("decisionId"), body.get("settledAt")
                )
                self._json(200, {"stage": "AI_STRATEGIES", **result})
                return

            if path == "/predict":
                strategy = str(body.get("botId") or "").strip().lower()
                symbol = str(body.get("symbol") or "").strip().upper()
                timeframe = str(body.get("timeframe") or "5m").strip().lower()
                market = body.get("market")
                if strategy not in STRATEGY_FOCUS or not symbol or not isinstance(market, dict):
                    self._json(400, {"ok": False, "error": "ML_PREDICT_PAYLOAD_REQUIRED"})
                    return
                result = predict_model(strategy, symbol, timeframe, market)
                self._json(200, {"stage": "AI_STRATEGIES", **result})
                return

            self._json(404, {"ok": False, "error": "NOT_FOUND"})
        except RuntimeError as error:
            message = str(error)[:180]
            status = 503 if message.startswith(("ML_MODEL_PERSISTENCE_FAILED", "ML_FEEDBACK_PERSISTENCE_FAILED")) else 409
            self._json(status, {"ok": False, "error": message})
        except ValueError as error:
            self._json(422, {"ok": False, "error": str(error)[:180]})
        except Exception as error:
            self._json(500, {"ok": False, "error": "ML_INTERNAL_ERROR", "reason": str(error)[:180]})

    def log_message(self, format: str, *args: Any) -> None:
        print("[KINGBOT ML]", format % args)


def main() -> None:
    if os.getenv("KINGBOT_ML_ARTIFACTS_URL", "").strip():
        threading.Thread(
            target=restore_persisted_models,
            name="kingbot-ml-artifact-restore",
            daemon=True,
        ).start()
    server = ThreadingHTTPServer((HOST, PORT), Handler)
    server.daemon_threads = True
    server.allow_reuse_address = True
    print(f"KINGBOT ML signal service listening on {HOST}:{PORT}")
    server.serve_forever()


if __name__ == "__main__":
    main()
