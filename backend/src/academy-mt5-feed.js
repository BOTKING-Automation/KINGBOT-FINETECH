import crypto from "node:crypto";
import { Router } from "express";
import { requireUser } from "./subscriptions.js";

const TOKEN_TTL_DAYS = 90;
const TIMEFRAMES = ["M1", "M5", "M15", "H1", "H4", "D1"];
const MAX_CANDLES_PER_TIMEFRAME = 100;
const MAX_QUOTE_AGE_MS = 5000;
const TERMINAL_ONLINE_WINDOW_MS = 10000;

function hashToken(token) {
  return crypto.createHash("sha256").update(String(token || ""), "utf8").digest("hex");
}

function clean(value, max = 120) {
  return String(value ?? "").trim().slice(0, max);
}

function finitePositive(value) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0;
}

function finiteNonNegative(value) {
  const n = Number(value);
  return Number.isFinite(n) && n >= 0;
}

function validateCandle(candle, previousTime) {
  if (!candle || typeof candle !== "object" || candle.closed !== true) return { ok: false, error: "CANDLE_NOT_CLOSED" };
  const time = Number(candle.time);
  const open = Number(candle.open);
  const high = Number(candle.high);
  const low = Number(candle.low);
  const close = Number(candle.close);
  const tickVolume = Number(candle.tickVolume ?? 0);
  if (!Number.isInteger(time) || time <= previousTime) return { ok: false, error: "CANDLE_TIME_INVALID" };
  if (![open, high, low, close].every(finitePositive)) return { ok: false, error: "CANDLE_PRICE_INVALID" };
  if (high < Math.max(open, close) || low > Math.min(open, close) || high < low) return { ok: false, error: "CANDLE_OHLC_INVALID" };
  if (!finiteNonNegative(tickVolume)) return { ok: false, error: "CANDLE_VOLUME_INVALID" };
  return { ok: true };
}

export function validateAcademyMarketPayload(payload) {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return { ok: false, error: "PAYLOAD_INVALID" };
  if (String(payload.market || "").toUpperCase() !== "XAUUSD") return { ok: false, error: "MARKET_NOT_ALLOWED" };
  const brokerSymbol = clean(payload.brokerSymbol, 40);
  if (!/^(XAUUSD|GOLD)[A-Z0-9._-]*$/i.test(brokerSymbol)) return { ok: false, error: "BROKER_SYMBOL_INVALID" };

  const quote = payload.quote;
  if (!quote || !finitePositive(quote.bid) || !finitePositive(quote.ask) || Number(quote.ask) < Number(quote.bid)) {
    return { ok: false, error: "QUOTE_INVALID" };
  }
  const quoteTimeMsc = Number(quote.timeMsc);
  if (!Number.isFinite(quoteTimeMsc) || quoteTimeMsc <= 0) return { ok: false, error: "QUOTE_TIMESTAMP_INVALID" };

  const specs = payload.specs;
  if (!specs || !finitePositive(specs.point) || !finitePositive(specs.tickSize) || !finitePositive(specs.contractSize)) {
    return { ok: false, error: "SYMBOL_SPECS_INVALID" };
  }

  const candles = payload.candles;
  if (!candles || typeof candles !== "object" || Array.isArray(candles)) return { ok: false, error: "CANDLES_MISSING" };
  const timeframeCounts = {};
  for (const timeframe of TIMEFRAMES) {
    const rows = candles[timeframe];
    if (!Array.isArray(rows) || rows.length < 2 || rows.length > MAX_CANDLES_PER_TIMEFRAME) {
      return { ok: false, error: `CANDLES_INVALID_${timeframe}` };
    }
    let previousTime = 0;
    for (const candle of rows) {
      const result = validateCandle(candle, previousTime);
      if (!result.ok) return { ok: false, error: `${result.error}_${timeframe}` };
      previousTime = Number(candle.time);
    }
    timeframeCounts[timeframe] = rows.length;
  }

  const health = payload.health;
  if (!health || typeof health !== "object" || health.terminalConnected !== true) return { ok: false, error: "TERMINAL_NOT_CONNECTED" };
  return { ok: true, brokerSymbol, quoteTimeMsc, timeframeCounts };
}

export async function ensureAcademyMt5FeedSchema(pool) {
  if (!pool) return;
  await pool.query(`CREATE TABLE IF NOT EXISTS kingbot_academy_mt5_feed_tokens (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES kingbot_users(id) ON DELETE CASCADE,
    token_hash TEXT NOT NULL UNIQUE,
    label TEXT NOT NULL DEFAULT 'GIBSONFX Academy MT5 Feed',
    expires_at TIMESTAMPTZ NOT NULL,
    revoked BOOLEAN NOT NULL DEFAULT FALSE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    last_seen_at TIMESTAMPTZ,
    broker_symbol TEXT,
    broker_server TEXT,
    last_payload JSONB,
    last_payload_at TIMESTAMPTZ,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  )`);
  await pool.query("CREATE INDEX IF NOT EXISTS kingbot_academy_mt5_feed_user_idx ON kingbot_academy_mt5_feed_tokens(user_id,revoked,expires_at)");
  await pool.query("CREATE INDEX IF NOT EXISTS kingbot_academy_mt5_feed_seen_idx ON kingbot_academy_mt5_feed_tokens(last_seen_at)");
}

export function createAcademyMt5FeedRouter({ pool } = {}) {
  const router = Router();

  router.post("/token", async (req, res) => {
    const user = await requireUser(pool, req, res);
    if (!user) return;
    try {
      await pool.query(
        "UPDATE kingbot_academy_mt5_feed_tokens SET revoked=TRUE,updated_at=NOW() WHERE user_id=$1 AND revoked=FALSE",
        [user.id]
      );
      const token = crypto.randomBytes(32).toString("base64url");
      const inserted = await pool.query(
        "INSERT INTO kingbot_academy_mt5_feed_tokens(user_id,token_hash,label,expires_at) VALUES($1,$2,$3,NOW()+INTERVAL '" + TOKEN_TTL_DAYS + " days') RETURNING id,expires_at",
        [user.id, hashToken(token), clean(req.body?.label || "GIBSONFX Academy XAUUSD Feed", 100)]
      );
      return res.status(201).json({
        ok: true,
        token,
        tokenId: inserted.rows[0].id,
        expiresAt: inserted.rows[0].expires_at,
        market: "XAUUSD",
        ingestPath: "/api/academy/mt5-feed/ingest",
        statusPath: "/api/academy/mt5-feed/status",
        permissions: ["MARKET_DATA_INGEST_ONLY"]
      });
    } catch (error) {
      console.error("[GIBSONFX ACADEMY MT5 FEED] token issue failed:", error?.message || error);
      return res.status(503).json({ ok: false, error: "ACADEMY_FEED_TOKEN_CREATE_FAILED" });
    }
  });

  router.post("/revoke", async (req, res) => {
    const user = await requireUser(pool, req, res);
    if (!user) return;
    try {
      const result = await pool.query(
        "UPDATE kingbot_academy_mt5_feed_tokens SET revoked=TRUE,updated_at=NOW() WHERE user_id=$1 AND revoked=FALSE RETURNING id",
        [user.id]
      );
      return res.json({ ok: true, revoked: result.rowCount > 0 });
    } catch (error) {
      console.error("[GIBSONFX ACADEMY MT5 FEED] revoke failed:", error?.message || error);
      return res.status(503).json({ ok: false, error: "ACADEMY_FEED_TOKEN_REVOKE_FAILED" });
    }
  });

  router.post("/ingest", async (req, res) => {
    try {
      const authorization = String(req.get("authorization") || "");
      const match = authorization.match(/^Bearer\s+(.+)$/i);
      const token = match ? match[1].trim() : "";
      if (token.length < 32) return res.status(401).json({ ok: false, error: "ACADEMY_FEED_TOKEN_REQUIRED" });
      const auth = await pool.query(
        "SELECT id,user_id FROM kingbot_academy_mt5_feed_tokens WHERE token_hash=$1 AND revoked=FALSE AND expires_at>NOW() LIMIT 1",
        [hashToken(token)]
      );
      if (!auth.rowCount) return res.status(401).json({ ok: false, error: "ACADEMY_FEED_TOKEN_INVALID_OR_EXPIRED" });

      const checked = validateAcademyMarketPayload(req.body);
      if (!checked.ok) return res.status(400).json({ ok: false, error: checked.error });

      const payload = req.body;
      const quoteAgeMs = Date.now() - checked.quoteTimeMsc;
      const quoteFresh = quoteAgeMs >= -3000 && quoteAgeMs <= MAX_QUOTE_AGE_MS;
      const terminalConnected = payload.health.terminalConnected === true;
      const feedHealth = {
        terminalOnline: terminalConnected,
        quoteFresh,
        quoteAgeMs: Number.isFinite(quoteAgeMs) ? Math.max(0, quoteAgeMs) : null,
        candleTimeframesReady: checked.timeframeCounts,
        dataComplete: TIMEFRAMES.every((tf) => checked.timeframeCounts[tf] >= 2),
        signalPublicationAllowed: false
      };
      const safePayload = {
        market: "XAUUSD",
        brokerSymbol: checked.brokerSymbol,
        brokerServer: clean(payload.brokerServer, 100),
        terminalTime: Number(payload.terminalTime) || null,
        receivedAt: new Date().toISOString(),
        quote: {
          bid: Number(payload.quote.bid),
          ask: Number(payload.quote.ask),
          last: finitePositive(payload.quote.last) ? Number(payload.quote.last) : null,
          timeMsc: checked.quoteTimeMsc,
          spreadPoints: Number(payload.quote.spreadPoints),
          point: Number(payload.quote.point),
          digits: Number(payload.quote.digits)
        },
        specs: {
          point: Number(payload.specs.point),
          tickSize: Number(payload.specs.tickSize),
          tickValue: finiteNonNegative(payload.specs.tickValue) ? Number(payload.specs.tickValue) : null,
          contractSize: Number(payload.specs.contractSize),
          digits: Number(payload.specs.digits),
          stopsLevel: Number(payload.specs.stopsLevel)
        },
        candles: payload.candles,
        health: feedHealth
      };

      await pool.query(
        `UPDATE kingbot_academy_mt5_feed_tokens
         SET last_seen_at=NOW(),broker_symbol=$2,broker_server=$3,
             last_payload=CASE WHEN last_payload_at IS NULL OR last_payload_at<NOW()-INTERVAL '2 seconds' THEN $4::jsonb ELSE last_payload END,
             last_payload_at=CASE WHEN last_payload_at IS NULL OR last_payload_at<NOW()-INTERVAL '2 seconds' THEN NOW() ELSE last_payload_at END,
             updated_at=NOW()
         WHERE id=$1`,
        [auth.rows[0].id, checked.brokerSymbol, safePayload.brokerServer, JSON.stringify(safePayload)]
      );
      return res.json({ ok: true, receivedAt: safePayload.receivedAt, feedHealth });
    } catch (error) {
      console.error("[GIBSONFX ACADEMY MT5 FEED] ingest failed:", error?.message || error);
      return res.status(503).json({ ok: false, error: "ACADEMY_FEED_INGEST_FAILED" });
    }
  });

  router.get("/status", async (req, res) => {
    const user = await requireUser(pool, req, res);
    if (!user) return;
    try {
      const result = await pool.query(
        `SELECT id,expires_at,revoked,last_seen_at,broker_symbol,broker_server,last_payload,last_payload_at
         FROM kingbot_academy_mt5_feed_tokens WHERE user_id=$1 ORDER BY created_at DESC LIMIT 1`,
        [user.id]
      );
      if (!result.rowCount) return res.json({ ok: true, configured: false, connected: false, reason: "ACADEMY_FEED_NOT_CONFIGURED" });
      const row = result.rows[0];
      const payload = row.last_payload || null;
      const lastSeenMs = row.last_seen_at ? new Date(row.last_seen_at).getTime() : 0;
      const online = !row.revoked && new Date(row.expires_at).getTime() > Date.now() && Date.now() - lastSeenMs <= TERMINAL_ONLINE_WINDOW_MS;
      const health = payload?.health || {};
      const quoteTimeMsc = Number(payload?.quote?.timeMsc);
      const quoteAgeMs = Number.isFinite(quoteTimeMsc) ? Date.now() - quoteTimeMsc : null;
      const quoteFresh = online && Number.isFinite(quoteAgeMs) && quoteAgeMs >= -3000 && quoteAgeMs <= MAX_QUOTE_AGE_MS;
      return res.json({
        ok: true,
        configured: !row.revoked && new Date(row.expires_at).getTime() > Date.now(),
        connected: online,
        brokerSymbol: row.broker_symbol || null,
        brokerServer: row.broker_server || null,
        lastSeenAt: row.last_seen_at || null,
        lastPayloadAt: row.last_payload_at || null,
        quote: payload?.quote || null,
        specs: payload?.specs || null,
        candles: payload?.candles || {},
        feedHealth: {
          ...health,
          terminalOnline: online && health.terminalOnline === true,
          quoteFresh,
          quoteAgeMs: Number.isFinite(quoteAgeMs) ? Math.max(0, quoteAgeMs) : null,
          signalPublicationAllowed: false
        },
        reason: online ? (!quoteFresh ? "MT5_QUOTE_STALE_OR_MARKET_CLOSED" : "FEED_ONLINE") : "MT5_FEED_OFFLINE"
      });
    } catch (error) {
      console.error("[GIBSONFX ACADEMY MT5 FEED] status failed:", error?.message || error);
      return res.status(503).json({ ok: false, error: "ACADEMY_FEED_STATUS_UNAVAILABLE" });
    }
  });

  router.get("/manifest", (_req, res) => res.json({
    ok: true,
    name: "GIBSONFX Academy XAUUSD Market Feed",
    protocol: "HTTPS/JSON",
    market: "XAUUSD",
    timeframes: TIMEFRAMES,
    candlesPerTimeframe: MAX_CANDLES_PER_TIMEFRAME,
    permissions: ["MARKET_DATA_INGEST_ONLY"],
    execution: false,
    endpoint: "/api/academy/mt5-feed/ingest"
  }));

  return router;
}
