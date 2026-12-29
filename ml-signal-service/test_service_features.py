import math
import time
import unittest
import uuid
from unittest.mock import patch

import numpy as np
import torch
from torch import nn

import service


def make_bars(count=180):
    bars = []
    previous = 2000.0
    for index in range(count):
        close = previous + 0.12 + math.sin(index / 6.0) * 0.18
        open_price = previous
        bars.append({
            "open": open_price,
            "high": max(open_price, close) + 0.25,
            "low": min(open_price, close) - 0.25,
            "close": close,
            "volume": 100.0,
        })
        previous = close
    bars[-1]["volume"] = 200.0
    return bars


class DummyRandomForest:
    classes_ = np.asarray([-1, 0, 1])

    def predict_proba(self, features):
        return np.tile(np.asarray([[0.20, 0.30, 0.50]], dtype=np.float32), (len(features), 1))


class UniformTorchModel(nn.Module):
    def forward(self, features):
        return torch.zeros((features.shape[0], 3), dtype=torch.float32)


class EngineFeatureParityTests(unittest.TestCase):
    def test_feature_schema_has_identical_training_and_inference_width(self):
        bars = make_bars()
        training = service.extract_features_from_bars(bars, len(bars) - 1)
        live = service.current_market_features({
            "symbol": "XAUUSD",
            "mlBars": bars,
            "price": bars[-1]["close"],
            "atr": 0.5,
            "trend": 0.7,
            "momentum": 0.5,
        }, "strategic")[0]
        self.assertIsNotNone(training)
        self.assertEqual(len(training), len(service.FEATURE_NAMES))
        self.assertEqual(live.shape[0], len(service.FEATURE_NAMES))
        np.testing.assert_allclose(
            live,
            service.apply_strategy_focus(training, "strategic"),
            atol=1e-7,
            rtol=1e-7,
        )

    def test_strategy_feature_mask_survives_standard_scaler(self):
        raw = np.linspace(-1.0, 1.0, len(service.FEATURE_NAMES)).tolist()
        strategies = ("strategic", "flipper", "breakout", "smc-pro", "ladder-flip")
        for strategy in strategies:
            focused = service.apply_strategy_focus(raw, strategy)
            selected = service.STRATEGY_FOCUS[strategy]
            self.assertEqual(len(focused), len(service.FEATURE_NAMES))
            for name, value in zip(service.FEATURE_NAMES, focused):
                if name in selected:
                    self.assertEqual(value, raw[service.FEATURE_NAMES.index(name)])
                else:
                    self.assertEqual(value, 0.0)

            # Constant-zero columns remain zero after StandardScaler; this proves
            # the feature mask cannot be undone by per-column scale normalization.
            scaler = service.StandardScaler().fit(np.asarray([focused, focused], dtype=np.float32))
            transformed = scaler.transform(np.asarray([focused], dtype=np.float32))[0]
            for name, value in zip(service.FEATURE_NAMES, transformed):
                if name not in selected:
                    self.assertEqual(float(value), 0.0)

    def test_strategy_focus_is_required_for_model_features(self):
        with self.assertRaisesRegex(ValueError, "ML_STRATEGY_FOCUS_NOT_CONFIGURED"):
            service.apply_strategy_focus([0.0] * len(service.FEATURE_NAMES), "unknown")

    def test_strategy_feature_width_is_validated(self):
        with self.assertRaisesRegex(ValueError, "ML_FEATURE_WIDTH_MISMATCH"):
            service.apply_strategy_focus([0.0], "strategic")

    def test_spread_is_not_a_live_only_model_feature(self):
        market = {
            "mlBars": make_bars(),
            "price": 100.0, "atr": 1.0, "emaFast": 101.0, "emaSlow": 99.0,
            "rsi": 56, "adx": 24, "trend": 0.5, "momentum": 0.4,
            "volatility": 0.4, "structure": "bullish",
            "spread": 0.5, "spreadAtr": 0.5, "velocityAtr": 0.4,
            "volume": 0.6,
        }
        row = service.current_market_features(market, "flipper")[0]
        self.assertEqual(float(row[service.FEATURE_NAMES.index("spread_atr")]), 0.0)

    def test_live_velocity_is_identical_to_the_training_ohlc_extractor(self):
        bars = make_bars()
        market = {
            "mlBars": bars,
            # These scanner summaries must not override or alter OHLC-derived features.
            "velocityAtr": -1.7,
            "velocityPoints": 800.0,
            "trend": -0.9,
            "momentum": -0.8,
        }
        row = service.current_market_features(market, "flipper")[0]
        training = service.extract_features_from_bars(bars, len(bars) - 1)
        expected = service.apply_strategy_focus(training, "flipper")
        np.testing.assert_allclose(row, expected, atol=1e-7, rtol=1e-7)

    def test_nested_execution_bars_support_persisted_trade_feedback(self):
        bars = make_bars()
        market = {"multiTimeframe": {"execution": {"mlBars": bars}}}
        top_level = service.current_market_features({"mlBars": bars}, "smc-pro")
        nested = service.current_market_features(market, "smc-pro")
        np.testing.assert_allclose(top_level, nested, atol=1e-7, rtol=1e-7)

    def test_normalize_market_bars_sorts_descending_timestamped_history(self):
        bars = make_bars(80)
        for index, bar in enumerate(bars):
            bar["time"] = 1_767_225_600 + index * 60
        normalized = service.normalize_market_bars(list(reversed(bars)))
        self.assertEqual(len(normalized), 80)
        self.assertAlmostEqual(normalized[0]["close"], bars[0]["close"])
        self.assertAlmostEqual(normalized[-1]["close"], bars[-1]["close"])

    def test_normalize_market_bars_deduplicates_timestamp_using_last_source_row(self):
        bars = make_bars(70)
        for index, bar in enumerate(bars):
            bar["timestamp"] = 1_700_000_000 + index * 60
        duplicate = dict(bars[35])
        duplicate["close"] += 0.25
        duplicate["high"] = max(duplicate["high"], duplicate["close"])
        bars.insert(36, duplicate)
        normalized = service.normalize_market_bars(bars)
        self.assertEqual(len(normalized), 70)
        self.assertAlmostEqual(normalized[35]["close"], duplicate["close"])

    def test_normalize_market_bars_accepts_epoch_milliseconds(self):
        bars = make_bars(60)
        for index, bar in enumerate(bars):
            bar["time"] = (1_700_000_000 + index * 60) * 1000
        normalized = service.normalize_market_bars(list(reversed(bars)))
        self.assertAlmostEqual(normalized[0]["close"], bars[0]["close"])
        self.assertAlmostEqual(normalized[-1]["close"], bars[-1]["close"])

    def test_normalize_market_bars_fails_closed_on_partial_timestamps(self):
        bars = make_bars(60)
        bars[0]["time"] = "2026-01-01T00:00:00Z"
        with self.assertRaisesRegex(ValueError, "ML_MARKET_BAR_TIMESTAMPS_INCONSISTENT"):
            service.normalize_market_bars(bars)

    def test_normalize_market_bars_fails_closed_on_invalid_timestamp(self):
        bars = make_bars(60)
        for bar in bars:
            bar["time"] = "not-a-timestamp"
        with self.assertRaisesRegex(ValueError, "ML_MARKET_BAR_TIMESTAMP_INVALID"):
            service.normalize_market_bars(bars)

    def test_normalize_market_bars_preserves_order_when_provider_has_no_timestamps(self):
        bars = make_bars(60)
        normalized = service.normalize_market_bars(bars)
        self.assertAlmostEqual(normalized[0]["close"], bars[0]["close"])
        self.assertAlmostEqual(normalized[-1]["close"], bars[-1]["close"])

    def test_prediction_fails_closed_without_raw_ohlc_history(self):
        with self.assertRaisesRegex(ValueError, "ML_PREDICT_OHLC_FEATURES_REQUIRED"):
            service.current_market_features({
                "price": 100.0,
                "atr": 1.0,
                "emaFast": 101.0,
                "emaSlow": 99.0,
                "rsi": 56,
                "adx": 24,
                "trend": 0.5,
                "momentum": 0.4,
            }, "strategic")

    def test_feature_extractor_is_causal_at_requested_bar(self):
        bars = make_bars(180)
        index = 120
        baseline = service.extract_features_from_bars(bars, index)
        changed_future = [dict(row) for row in bars]
        for future_index in range(index + 1, len(changed_future)):
            changed_future[future_index]["open"] *= 1.8
            changed_future[future_index]["high"] *= 1.8
            changed_future[future_index]["low"] *= 1.8
            changed_future[future_index]["close"] *= 1.8
            changed_future[future_index]["volume"] *= 10.0
        after_future_change = service.extract_features_from_bars(changed_future, index)
        np.testing.assert_allclose(baseline, after_future_change, atol=1e-7, rtol=1e-7)

    def test_training_extracts_relative_volume_and_order_block_features(self):
        bars = make_bars()
        features = service.extract_features_from_bars(bars, len(bars) - 1)
        self.assertAlmostEqual(
            float(features[service.FEATURE_NAMES.index("relative_volume")]),
            1.0,
            places=6,
        )
        order_block_bars = [
            {"open": 101.0, "high": 102.0, "low": 100.0, "close": 101.0, "volume": 100.0},
            {"open": 100.0, "high": 101.0, "low": 98.5, "close": 99.0, "volume": 100.0},
            {"open": 99.0, "high": 104.0, "low": 98.8, "close": 103.5, "volume": 120.0},
        ]
        self.assertEqual(service.detect_order_block_feature(order_block_bars, 2.0), 1.0)

    def test_walk_forward_split_has_forward_label_embargo(self):
        train_end, test_start = service.temporal_split_bounds(200)
        self.assertEqual(test_start - train_end, service.FORWARD_HORIZON)
        self.assertLess(train_end, test_start)
        self.assertGreaterEqual(train_end, 40)

    def test_triple_barrier_uses_first_intrabar_touch(self):
        bars = make_bars(80)
        entry_index = 60
        entry = bars[entry_index]["close"]
        bars[entry_index + 1].update({"high": entry + 0.8, "low": entry - 0.1, "close": entry + 0.2})
        self.assertEqual(service.triple_barrier_label(bars, entry_index, 1.0, horizon=6, barrier_atr=0.6), 1)

        bars = make_bars(80)
        entry = bars[entry_index]["close"]
        bars[entry_index + 1].update({"high": entry + 0.1, "low": entry - 0.8, "close": entry - 0.2})
        self.assertEqual(service.triple_barrier_label(bars, entry_index, 1.0, horizon=6, barrier_atr=0.6), -1)

    def test_triple_barrier_abstains_when_both_barriers_hit_same_candle(self):
        bars = make_bars(80)
        entry_index = 60
        entry = bars[entry_index]["close"]
        bars[entry_index + 1].update({"high": entry + 0.8, "low": entry - 0.8, "close": entry})
        self.assertEqual(service.triple_barrier_label(bars, entry_index, 1.0, horizon=6, barrier_atr=0.6), 0)

    def test_triple_barrier_fallback_sensitivity_controls_neutral_labels(self):
        bars = [
            {"open": 100.0, "high": 100.2, "low": 99.8, "close": 100.0, "volume": 100.0}
            for _ in range(80)
        ]
        entry_index = 60
        bars[entry_index]["close"] = 100.0
        for offset in range(1, 7):
            bars[entry_index + offset] = {
                "open": 100.0,
                "high": 100.55,
                "low": 99.80,
                "close": 100.0 + (0.45 if offset == 6 else 0.15 * offset / 6),
                "volume": 100.0,
            }

        self.assertEqual(
            service.triple_barrier_label(
                bars, entry_index, 1.0, horizon=6, barrier_atr=0.6, fallback_atr=0.35
            ),
            1,
        )
        self.assertEqual(
            service.triple_barrier_label(
                bars, entry_index, 1.0, horizon=6, barrier_atr=0.6, fallback_atr=0.6
            ),
            0,
        )

    def test_label_sensitivity_distribution_is_diagnostic_and_non_empty(self):
        bars = make_bars(180)
        result = service.label_sensitivity_distribution(bars)
        self.assertEqual(set(result), {"0.35", "0.45", "0.55", "0.60"})
        for distribution in result.values():
            self.assertGreater(distribution["samples"], 0)
            self.assertEqual(
                set(distribution["counts"]),
                {"SELL", "HOLD", "BUY"},
            )
            self.assertAlmostEqual(
                sum(distribution["ratios"].values()),
                1.0,
                places=3,
            )

    def test_triple_barrier_ignores_moves_after_horizon(self):
        bars = make_bars(80)
        entry_index = 60
        entry = bars[entry_index]["close"]
        for index in range(entry_index + 1, entry_index + 7):
            bars[index].update({"high": entry + 0.1, "low": entry - 0.1, "close": entry})
        bars[entry_index + 7].update({"high": entry + 1.0, "low": entry, "close": entry + 0.8})
        self.assertEqual(service.triple_barrier_label(bars, entry_index, 1.0, horizon=6, barrier_atr=0.6), 0)

    def test_price_action_feature_values_are_finite_and_bounded(self):
        bars = make_bars()
        features = service.extract_features_from_bars(bars, len(bars) - 1)
        self.assertEqual(len(features), len(service.FEATURE_NAMES))
        self.assertTrue(np.isfinite(np.asarray(features)).all())
        for name in ("return_1_atr", "return_3_atr", "return_10_atr", "candle_body_atr", "candle_close_location", "range_position_20", "ema20_slope_atr", "efficiency_10"):
            value = float(features[service.FEATURE_NAMES.index(name)])
            self.assertGreaterEqual(value, -1.0)
            self.assertLessEqual(value, 1.0)

    def test_global_temporal_split_is_shared_and_purges_crossing_labels(self):
        times = np.arange(1, 101, dtype=np.float64)
        label_ends = times + 1.0
        train_mask, test_mask, cutoff = service.global_temporal_split_masks(times, label_ends, 0.6)
        self.assertEqual(cutoff, 61.0)
        self.assertTrue(np.all(times[train_mask] < cutoff))
        self.assertTrue(np.all(label_ends[train_mask] < cutoff))
        self.assertTrue(np.all(times[test_mask] >= cutoff))
        self.assertFalse(np.any(train_mask & test_mask))
        self.assertEqual(int(train_mask.sum()), 59)
        self.assertEqual(int(test_mask.sum()), 40)

    def test_global_temporal_split_uses_one_cutoff_inside_common_market_window(self):
        first = np.arange(1, 101, dtype=np.float64)
        second = np.arange(11, 111, dtype=np.float64)
        third = np.arange(21, 121, dtype=np.float64)
        times = np.concatenate([first, second, third])
        ends = times + 1.0
        slices = [(0, 100), (100, 200), (200, 300)]
        train_mask, test_mask, cutoff = service.global_temporal_split_masks(
            times, ends, 0.78, group_slices=slices
        )
        self.assertGreaterEqual(cutoff, 1.0)
        self.assertLessEqual(cutoff, 81.0)
        for start, end in slices:
            self.assertGreaterEqual(int(train_mask[start:end].sum()), 40)
            self.assertGreaterEqual(int(test_mask[start:end].sum()), 20)
            self.assertTrue(np.all(times[start:end][test_mask[start:end]] <= 100.0))
        self.assertTrue(np.all(ends[train_mask] < cutoff))
        self.assertFalse(np.any(train_mask & test_mask))

    def test_global_temporal_split_rejects_non_overlapping_market_histories(self):
        first = np.arange(1, 101, dtype=np.float64)
        second = np.arange(201, 301, dtype=np.float64)
        times = np.concatenate([first, second])
        ends = times + 1.0
        with self.assertRaisesRegex(ValueError, "ML_GLOBAL_TEMPORAL_SPLIT_NO_COMMON_MARKET_WINDOW"):
            service.global_temporal_split_masks(
                times, ends, group_slices=[(0, 100), (100, 200)]
            )

    def test_training_rejects_candidates_without_minimum_market_coverage(self):
        self.assertEqual(service.MIN_VALIDATION_MARKETS, 3)
        with self.assertRaisesRegex(
            ValueError,
            "ML_TRAINING_MARKET_COVERAGE_INSUFFICIENT",
        ):
            service.train_model(
                "strategic",
                "5m",
                [{"symbol": "XAUUSD", "bars": make_bars(240)}],
            )

    def test_class_distribution_reports_buy_sell_hold_counts(self):
        distribution = service.class_distribution(
            np.asarray([-1, -1, 0, 1, 1, 1], dtype=np.int64)
        )
        self.assertEqual(distribution["samples"], 6)
        self.assertEqual(distribution["counts"], {"SELL": 2, "HOLD": 1, "BUY": 3})
        self.assertEqual(distribution["ratios"], {"SELL": 0.3333, "HOLD": 0.1667, "BUY": 0.5})

    def test_model_version_identifies_the_target_label_configuration(self):
        self.assertEqual(service.FORWARD_HORIZON, 6)
        self.assertAlmostEqual(service.LABEL_ATR, 0.6)
        self.assertAlmostEqual(service.LABEL_FALLBACK_ATR, 0.35)
        self.assertIn(
            "v10-common-window-market-coverage-real-strategy-mask-barrier6-atr0.60-fallback0.35",
            service.FEATURE_VERSION,
        )

    def test_validation_measures_the_live_probability_blend(self):
        features = np.zeros((2, len(service.FEATURE_NAMES)), dtype=np.float32)
        probabilities = service.ensemble_probabilities(
            DummyRandomForest(),
            UniformTorchModel(),
            features,
        )
        self.assertEqual(probabilities.shape, (2, 3))
        self.assertTrue(np.allclose(probabilities.sum(axis=1), 1.0))
        expected = np.asarray([
            0.20 * service.RF_ENSEMBLE_WEIGHT + (1.0 / 3.0) * service.TORCH_ENSEMBLE_WEIGHT,
            0.30 * service.RF_ENSEMBLE_WEIGHT + (1.0 / 3.0) * service.TORCH_ENSEMBLE_WEIGHT,
            0.50 * service.RF_ENSEMBLE_WEIGHT + (1.0 / 3.0) * service.TORCH_ENSEMBLE_WEIGHT,
        ])
        self.assertTrue(np.allclose(probabilities[0], expected, atol=1e-6))


class PredictionArchiveProvenanceTests(unittest.TestCase):
    def test_prediction_provenance_requires_timestamped_market_and_global_purged_split(self):
        bars = make_bars(90)
        start = 1_700_000_000
        for index, bar in enumerate(bars):
            bar["time"] = start + index * 300
        split_timestamp = float(start + 60 * 300)
        item = {
            "validation": {
                "type": "global-common-window-purged-holdout",
                "splitTimestamp": split_timestamp,
            }
        }

        metadata = service.prediction_archive_metadata(
            item,
            {"mlBars": bars},
            "5m",
        )

        self.assertEqual(metadata["validationType"], "global-common-window-purged-holdout")
        self.assertEqual(metadata["trainingDataAvailableThroughAt"], split_timestamp)
        self.assertEqual(metadata["marketAsOfAt"], float(bars[-1]["time"]))
        self.assertGreater(metadata["marketEntryPrice"], 0)
        self.assertGreater(metadata["marketAtr"], 0)
        self.assertEqual(metadata["timeframeSeconds"], 300)
        self.assertEqual(metadata["forwardHorizonBars"], service.FORWARD_HORIZON)
        self.assertEqual(metadata["labelMethod"], "TRIPLE_BARRIER_FIRST_TOUCH_BAR_V1")
        self.assertAlmostEqual(metadata["labelAtr"], service.LABEL_ATR)

    def test_prediction_provenance_with_per_market_fallback_has_no_training_cutoff(self):
        bars = make_bars(90)
        start = 1_700_000_000
        for index, bar in enumerate(bars):
            bar["time"] = start + index * 300
        item = {
            "validation": {
                "type": "per-market-temporal-holdout-with-label-embargo",
                "splitTimestamp": start + 60 * 300,
            }
        }

        metadata = service.prediction_archive_metadata(item, {"mlBars": bars}, "5m")

        self.assertIsNone(metadata["trainingDataAvailableThroughAt"])
        self.assertIsNotNone(metadata["marketAsOfAt"])

    def test_prediction_provenance_without_market_timestamps_is_not_archiveable(self):
        metadata = service.prediction_archive_metadata(
            {"validation": {"type": "global-common-window-purged-holdout", "splitTimestamp": 1_700_000_000}},
            {"mlBars": make_bars(90)},
            "5m",
        )
        self.assertIsNone(metadata["marketAsOfAt"])
        self.assertIsNotNone(metadata["trainingDataAvailableThroughAt"])


class PersistentFeedbackTests(unittest.TestCase):
    def setUp(self):
        self.original_feedback = list(service.FEEDBACK_ROWS)
        service.FEEDBACK_ROWS.clear()
        self.addCleanup(self._restore_feedback)

    def _restore_feedback(self):
        service.FEEDBACK_ROWS[:] = self.original_feedback

    def timestamped_market(self, count=80):
        now = time.time()
        bars = make_bars(count)
        start = int(now) - count * 60
        for index, bar in enumerate(bars):
            bar["time"] = start + index * 60
        return {"mlBars": bars}, now

    def valid_feedback_args(self):
        market, now = self.timestamped_market()
        return {
            "strategy": "strategic",
            "symbol": "XAUUSD",
            "timeframe": "5m",
            "direction": "BUY",
            "outcome": "WIN",
            "market": market,
            "pnl": 12.5,
            "r_multiple": 1.25,
            "decision_id": str(uuid.uuid4()),
            "settled_at": now - 1,
        }

    def test_feedback_requires_timestamped_market_history(self):
        args = self.valid_feedback_args()
        args["market"] = {"mlBars": make_bars(80)}
        with patch("service.save_feedback_row") as persist:
            with self.assertRaisesRegex(ValueError, "ML_FEEDBACK_MARKET_TIMESTAMPS_REQUIRED"):
                service.record_feedback(**args)
        persist.assert_not_called()
        self.assertEqual(service.FEEDBACK_ROWS, [])

    def test_feedback_rejects_settlement_before_last_market_bar(self):
        args = self.valid_feedback_args()
        args["settled_at"] = args["market"]["mlBars"][-1]["time"] - 10
        with patch("service.save_feedback_row") as persist:
            with self.assertRaisesRegex(ValueError, "ML_FEEDBACK_TIMESTAMP_ORDER_INVALID"):
                service.record_feedback(**args)
        persist.assert_not_called()

    def test_feedback_persists_before_becoming_training_memory(self):
        args = self.valid_feedback_args()
        with patch("service.save_feedback_row", return_value={"ok": True, "duplicate": False}) as persist:
            result = service.record_feedback(**args)

        persist.assert_called_once()
        self.assertEqual(persist.call_args.args[0]["decisionId"], args["decision_id"])
        self.assertEqual(result["status"], "ML_FEEDBACK_RECORDED")
        self.assertEqual(result["feedbackRows"], 1)
        self.assertEqual(service.FEEDBACK_ROWS[0]["label"], 1)

    def test_duplicate_feedback_does_not_duplicate_in_memory_rows(self):
        args = self.valid_feedback_args()
        with patch("service.save_feedback_row", side_effect=[
            {"ok": True, "duplicate": False},
            {"ok": True, "duplicate": True},
        ]):
            first = service.record_feedback(**args)
            second = service.record_feedback(**args)

        self.assertFalse(first["duplicate"])
        self.assertTrue(second["duplicate"])
        self.assertEqual(first["decisionId"], second["decisionId"])
        self.assertEqual(len(service.FEEDBACK_ROWS), 1)

    def test_feedback_restore_rejects_duplicate_and_malformed_rows(self):
        now = time.time()
        decision_id = str(uuid.uuid4())
        valid = {
            "decisionId": decision_id,
            "strategy": "strategic",
            "symbol": "XAUUSD",
            "timeframe": "5m",
            "direction": "BUY",
            "outcome": "WIN",
            "label": 1,
            "features": [0.0] * len(service.FEATURE_NAMES),
            "marketAsOf": now - 120,
            "settledAt": now - 60,
            "pnl": 2.0,
            "rMultiple": 1.0,
            "receivedAt": now,
        }
        invalid = {**valid, "decisionId": "not-a-uuid"}
        restored = service.restore_feedback_records([valid, valid, invalid])

        self.assertEqual(len(restored), 1)
        self.assertEqual(restored[0]["decisionId"], decision_id)
        self.assertEqual(len(restored[0]["features"]), len(service.FEATURE_NAMES))

    def test_feedback_restore_rejects_unsettled_market_timestamps(self):
        now = time.time()
        row = {
            "decisionId": str(uuid.uuid4()),
            "strategy": "strategic",
            "symbol": "XAUUSD",
            "timeframe": "5m",
            "direction": "BUY",
            "outcome": "WIN",
            "label": 1,
            "features": [0.0] * len(service.FEATURE_NAMES),
            "marketAsOf": now,
            "settledAt": now - 1,
            "pnl": 2.0,
            "rMultiple": 1.0,
            "receivedAt": now,
        }
        self.assertEqual(service.restore_feedback_records([row]), [])


if __name__ == "__main__":
    unittest.main()
