import test from "node:test";
import assert from "node:assert/strict";
import { applyTradeResult, buildPlanDays } from "./growth-challenge.js";

test("one full 4R win at 12% grows $100 to $148", () => {
  assert.deepEqual(applyTradeResult(100, 12, 4), {
    equityBefore: 100,
    riskAmount: 12,
    pnlUsd: 48,
    equityAfter: 148,
  });
});

test("one full -1R loss at 12% reduces $100 to $88", () => {
  assert.deepEqual(applyTradeResult(100, 12, -1), {
    equityBefore: 100,
    riskAmount: 12,
    pnlUsd: -12,
    equityAfter: 88,
  });
});

test("ten-day target schedule distributes 12 planned wins and clears $10,000", () => {
  const days = buildPlanDays({
    startingCapital: 100,
    targetCapital: 10000,
    targetDays: 10,
    riskPct: 12,
    rewardRisk: 4,
    startDate: "2026-12-05",
  });
  assert.equal(days.length, 10);
  assert.equal(days.reduce((sum, day) => sum + day.plannedWins, 0), 12);
  assert.deepEqual(days.map(day => day.plannedWins), [1,1,1,1,2,1,1,1,1,2]);
  assert.equal(days.at(-1).targetBalance, 11044.36);
});
