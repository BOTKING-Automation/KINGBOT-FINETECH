import unittest

import numpy as np

from research.cost_aware_backtest import simulate_cost_aware_predictions


def inputs(probabilities, **overrides):
    values = {
        "probabilities": np.asarray(probabilities, dtype=np.float64),
        "symbols": np.asarray(["XAUUSD"] * len(probabilities)),
        "decision_times": np.asarray([100.0 + index * 300 for index in range(len(probabilities))]),
        "exit_times": np.asarray([700.0 + index * 300 for index in range(len(probabilities))]),
        "entry_prices": np.asarray([100.0] * len(probabilities)),
        "exit_prices": np.asarray([101.0] * len(probabilities)),
        "atr_values": np.asarray([1.0] * len(probabilities)),
        "round_trip_cost_atr": 0.1,
        "probability_threshold": 0.6,
    }
    values.update(overrides)
    return values


class CostAwareBacktestTests(unittest.TestCase):
    def test_costs_are_deducted_and_only_final_trade_returns_are_reported(self):
        report = simulate_cost_aware_predictions(
            **inputs([[0.1, 0.1, 0.8], [0.1, 0.1, 0.8]])
        )
        self.assertEqual(report["metrics"]["trades"], 1)
        self.assertEqual(report["metrics"]["overlapSkipped"], 1)
        self.assertAlmostEqual(report["metrics"]["grossExpectancyR"], 1.0)
        self.assertAlmostEqual(report["metrics"]["netExpectancyR"], 0.9)
        self.assertAlmostEqual(report["metrics"]["costsPaidR"], 0.1)
        self.assertTrue(report["returnsArePerTradeRNotPortfolioReturns"])

    def test_short_predictions_use_short_direction_and_costs_can_remove_edge(self):
        report = simulate_cost_aware_predictions(
            **inputs(
                [[0.8, 0.1, 0.1]],
                exit_prices=np.asarray([99.95]),
                round_trip_cost_atr=0.1,
            )
        )
        self.assertAlmostEqual(report["metrics"]["grossExpectancyR"], 0.05)
        self.assertAlmostEqual(report["metrics"]["netExpectancyR"], -0.05)
        self.assertEqual(report["metrics"]["winRateAfterCosts"], 0.0)

    def test_hold_and_below_threshold_predictions_do_not_trade(self):
        report = simulate_cost_aware_predictions(
            **inputs([[0.2, 0.6, 0.2], [0.55, 0.2, 0.25]])
        )
        self.assertEqual(report["status"], "NO_QUALIFYING_TRADES")
        self.assertEqual(report["metrics"]["trades"], 0)

    def test_cost_and_threshold_are_required_to_be_meaningful(self):
        with self.assertRaisesRegex(ValueError, "QUANT_BACKTEST_COST_INVALID"):
            simulate_cost_aware_predictions(
                **inputs([[0.1, 0.1, 0.8]], round_trip_cost_atr=-0.1)
            )
        with self.assertRaisesRegex(ValueError, "QUANT_BACKTEST_THRESHOLD_INVALID"):
            simulate_cost_aware_predictions(
                **inputs([[0.1, 0.1, 0.8]], probability_threshold=0.5)
            )

    def test_malformed_probability_and_market_vectors_fail_closed(self):
        with self.assertRaisesRegex(ValueError, "QUANT_BACKTEST_PROBABILITY_SHAPE_INVALID"):
            simulate_cost_aware_predictions(**inputs([[0.2, 0.8]]))
        with self.assertRaisesRegex(ValueError, "QUANT_BACKTEST_SYMBOLS_SHAPE_INVALID"):
            simulate_cost_aware_predictions(
                **inputs([[0.1, 0.1, 0.8]], symbols=np.asarray([]))
            )


if __name__ == "__main__":
    unittest.main()
