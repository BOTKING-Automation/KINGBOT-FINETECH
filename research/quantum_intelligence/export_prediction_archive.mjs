#!/usr/bin/env node
import "dotenv/config";
import path from "node:path";
import pg from "pg";
import { databaseSslOptions } from "../../backend/src/database-ssl.js";
import { exportVerifiedMlPredictionArchive } from "./archive_outcome_settlement.mjs";

function parseArgs(argv) {
  const result = { outputPath: null };
  for (let index = 0; index < argv.length; index += 1) {
    const flag = argv[index];
    const value = argv[index + 1];
    if (!value || value.startsWith("--")) throw new Error("OUTCOME_EXPORT_ARGUMENT_VALUE_REQUIRED_" + flag);
    if (flag === "--output") result.outputPath = value;
    else throw new Error("OUTCOME_EXPORT_ARGUMENT_UNKNOWN_" + flag);
    index += 1;
  }
  if (!result.outputPath) {
    throw new Error("Usage: node research/quantum_intelligence/export_prediction_archive.mjs --output /secure/path/verified-predictions.json");
  }
  return result;
}

const args = parseArgs(process.argv.slice(2));
if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL_REQUIRED");
const { Pool } = pg;
const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: databaseSslOptions(process.env.DATABASE_URL)
});
try {
  const result = await exportVerifiedMlPredictionArchive(pool, path.resolve(args.outputPath));
  console.log(JSON.stringify(result, null, 2));
} finally {
  await pool.end();
}
