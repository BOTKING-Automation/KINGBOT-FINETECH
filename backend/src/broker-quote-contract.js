function finite(value) {
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

export function sourceQuoteTimestampMs(value) {
  const numeric = finite(value);
  if (numeric !== null && numeric > 0) return numeric < 1e12 ? numeric * 1000 : numeric;
  const parsed = Date.parse(String(value || ""));
  return Number.isFinite(parsed) ? parsed : null;
}

export function validateBrokerExecutionQuote(quote = {}, { now = Date.now(), maxAgeMs = 5000 } = {}) {
  const bid = finite(quote.bid);
  const ask = finite(quote.ask);
  if (!(bid > 0) || !(ask > 0) || ask < bid) {
    return { ok: false, reason: "INVALID_BROKER_QUOTE" };
  }

  const timestamp = sourceQuoteTimestampMs(quote.sourceTimestamp ?? quote.time ?? quote.timestamp);
  if (!Number.isFinite(timestamp)) return { ok: false, reason: "BROKER_QUOTE_TIMESTAMP_MISSING" };
  if (timestamp > now + 1000) return { ok: false, reason: "FUTURE_DATED_BROKER_QUOTE" };

  const ageMs = now - timestamp;
  const allowedAge = Math.max(250, Math.min(30000, Number(maxAgeMs) || 5000));
  if (ageMs < 0 || ageMs > allowedAge) return { ok: false, reason: "STALE_BROKER_QUOTE", ageMs };

  return {
    ok: true,
    quote: {
      ...quote,
      bid,
      ask,
      spread: ask - bid,
      sourceTimestamp: new Date(timestamp).toISOString(),
      ageMs,
      quoteMode: quote.quoteMode || "BROKER_EXECUTION_QUOTE",
      quoteRole: "BROKER_EXECUTION",
      executionAuthorized: false,
      executionAuthority: "PRICE_VALIDATION_ONLY"
    }
  };
}
