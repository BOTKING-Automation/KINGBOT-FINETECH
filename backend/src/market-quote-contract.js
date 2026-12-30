const finite = value => {
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
};

function sourceTimestampMs(tick = {}) {
  const epoch = finite(tick.epoch);
  if (epoch !== null && epoch > 0) return epoch * 1000;
  const numeric = finite(tick.timestamp);
  if (numeric !== null && numeric > 0) return numeric > 1e12 ? numeric : numeric * 1000;
  for (const value of [tick.sourceTimestamp, tick.time, tick.datetime]) {
    if (!value) continue;
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
}

export function normalizeMarketReferenceTick(tick = {}, { symbol = "", maxAgeMs = 5000, now = Date.now() } = {}) {
  const price = finite(tick.price ?? tick.quote);
  if (!(price > 0)) return { ok: false, error: "MARKET_TICK_PRICE_INVALID" };

  const timestamp = sourceTimestampMs(tick);
  if (!Number.isFinite(timestamp) || timestamp <= 0) return { ok: false, error: "MARKET_TICK_SOURCE_TIMESTAMP_MISSING" };
  if (timestamp > now + 5000) return { ok: false, error: "MARKET_TICK_SOURCE_TIMESTAMP_IN_FUTURE" };

  const ageMs = Math.max(0, now - timestamp);
  const allowedAge = Math.max(250, Math.min(10000, Number(maxAgeMs) || 5000));
  if (ageMs > allowedAge) return { ok: false, error: "MARKET_TICK_STALE", ageMs };

  const receivedAt = finite(tick.receivedAt) || now;
  const bid = finite(tick.bid);
  const ask = finite(tick.ask);
  const provider = String(tick.provider || (String(tick.source || "").toLowerCase().includes("twelve") ? "twelve-data" : "deriv"));
  const source = String(tick.source || (provider === "twelve-data" ? "Twelve Data WebSocket" : "Deriv public WebSocket"));
  const normalizedSymbol = String(symbol || tick.symbol || "").trim().toUpperCase();
  if (!normalizedSymbol) return { ok: false, error: "MARKET_TICK_SYMBOL_MISSING" };

  return {
    ok: true,
    quote: {
      symbol: normalizedSymbol,
      brokerSymbol: tick.brokerSymbol || tick.symbol || normalizedSymbol,
      price,
      bid,
      ask,
      spread: bid !== null && ask !== null ? ask - bid : null,
      time: new Date(timestamp).toISOString(),
      sourceTimestamp: new Date(timestamp).toISOString(),
      ageMs,
      transportAgeMs: Math.max(0, now - receivedAt),
      receivedAt: new Date(receivedAt).toISOString(),
      serverReceivedAt: new Date(now).toISOString(),
      source,
      provider,
      quoteRole: "MARKET_REFERENCE",
      quoteMode: "LIVE_WEBSOCKET",
      verified: true,
      executionAuthorized: false,
      executionAuthority: "NONE"
    }
  };
}
