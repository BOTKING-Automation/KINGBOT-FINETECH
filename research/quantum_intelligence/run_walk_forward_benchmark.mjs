#!/usr/bin/env node
import { runBenchmarkFile } from "./walk_forward_benchmark.mjs";

function parseArgs(args) {
  const result = { options: {} };
  const numericOptions = {
    "--min-train-events": "minTrainEvents",
    "--min-test-predictions": "minTestPredictions",
    "--min-baseline-events": "minBaselineEvents",
    "--test-window-days": "testWindowDays",
    "--step-days": "stepDays",
    "--embargo-minutes": "embargoMinutes"
  };

  for (let index = 0; index < args.length; index += 1) {
    const flag = args[index];
    const value = args[index + 1];
    if (!value || value.startsWith("--")) throw new Error("WALK_FORWARD_ARGUMENT_VALUE_REQUIRED_" + flag);
    if (flag === "--input") result.inputPath = value;
    else if (flag === "--output") result.outputPath = value;
    else if (numericOptions[flag]) {
      const number = Number(value);
      if (!Number.isFinite(number)) throw new Error("WALK_FORWARD_ARGUMENT_NOT_NUMERIC_" + flag);
      result.options[numericOptions[flag]] = number;
    } else {
      throw new Error("WALK_FORWARD_ARGUMENT_UNKNOWN_" + flag);
    }
    index += 1;
  }

  if (!result.inputPath || !result.outputPath) {
    throw new Error("Usage: node research/quantum_intelligence/run_walk_forward_benchmark.mjs --input predictions.json --output report.json");
  }
  return result;
}

try {
  const args = parseArgs(process.argv.slice(2));
  const report = await runBenchmarkFile(args);
  console.log(JSON.stringify({
    output: args.outputPath,
    mode: report.mode,
    decision: report.decision,
    eventCount: report.eventCount,
    predictionCount: report.predictionCount,
    scoredPredictionCount: report.scoredPredictionCount,
    foldCount: report.foldCount,
    modelGroups: report.modelGroups.length,
    canPromoteModel: report.canPromoteModel
  }, null, 2));
} catch (error) {
  console.error(error?.message || "WALK_FORWARD_BENCHMARK_FAILED");
  process.exitCode = 1;
}
