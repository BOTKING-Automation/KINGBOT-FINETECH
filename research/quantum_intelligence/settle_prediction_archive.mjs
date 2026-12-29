#!/usr/bin/env node
import "dotenv/config";
import path from "node:path";
import { pathToFileURL } from "node:url";
import pg from "pg";
import { databaseSslOptions } from "../../backend/src/database-ssl.js";
import { settlePendingMlPredictionArchive } from "./archive_outcome_settlement.mjs";

function parseArgs(argv) {
  const result = { limit: 100, graceMs: 5_000, adapterPath: null };
  for (let index = 0; index < argv.length; index += 1) {
    const flag = argv[index];
    const value = argv[index + 1];
    if (!value || value.startsWith("--")) throw new Error("OUTCOME_SETTLEMENT_ARGUMENT_VALUE_REQUIRED_" + flag);
    if (flag === "--adapter") result.adapterPath = value;
    else if (flag === "--limit") result.limit = Number(value);
    else if (flag === "--grace-ms") result.graceMs = Number(value);
    else throw new Error("OUTCOME_SETTLEMENT_ARGUMENT_UNKNOWN_" + flag);
    index += 1;
  }
  if (!result.adapterPath || !Number.isInteger(result.limit) || !Number.isFinite(result.graceMs)) {
    throw new Error("Usage: node research/quantum_intelligence/settle_prediction_archive.mjs --adapter /path/to/adapter.mjs [--limit 100] [--grace-ms 5000]");
  }
  return result;
}

const args = parseArgs(process.argv.slice(2));
if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL_REQUIRED");
const adapter = await import(pathToFileURL(path.resolve(args.adapterPath)).href);
if (typeof adapter.fetchCandles !== "function") throw new Error("OUTCOME_ADAPTER_MUST_EXPORT_FETCH_CANDLES");

const { Pool } = pg;
const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: databaseSslOptions(process.env.DATABASE_URL)
});
try {
  const result = await settlePendingMlPredictionArchive(pool, {
    fetchCandles: adapter.fetchCandles, limit: args.limit, settlementGraceMs: args.graceMs
  });
  console.log(JSON.stringify(result, null, 2));
} finally {
  await pool.end();
}
