const DEFAULT_WINDOW_MS = 60_000;
const DEFAULT_MAX_SAMPLES = 2_000;

function percentile(values, quantile) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(quantile * sorted.length) - 1));
  return Math.round(sorted[index] * 100) / 100;
}

export function createMarketFeedTelemetry({ windowMs = DEFAULT_WINDOW_MS, maxSamples = DEFAULT_MAX_SAMPLES } = {}) {
  const samples = [];
  let totalTicks = 0;
  let rejectedSamples = 0;

  function record(quote = {}, now = Date.now()) {
    const hasAge = quote.ageMs !== null && quote.ageMs !== undefined && quote.ageMs !== "";
    const hasTransportAge = quote.transportAgeMs !== null && quote.transportAgeMs !== undefined && quote.transportAgeMs !== "";
    const ageMs = hasAge ? Number(quote.ageMs) : NaN;
    const transportAgeMs = hasTransportAge ? Number(quote.transportAgeMs) : NaN;
    const provider = String(quote.provider || "unknown").toLowerCase();
    if (!Number.isFinite(ageMs) || ageMs < 0 || !Number.isFinite(transportAgeMs) || transportAgeMs < 0) {
      rejectedSamples += 1;
      return false;
    }
    samples.push({
      at: now,
      ageMs,
      transportAgeMs,
      provider,
      symbol: String(quote.symbol || "").toUpperCase()
    });
    totalTicks += 1;
    prune(now);
    return true;
  }

  function prune(now) {
    const cutoff = now - windowMs;
    while (samples.length && (samples[0].at < cutoff || samples.length > maxSamples)) samples.shift();
  }

  function snapshot(now = Date.now()) {
    prune(now);
    const ages = samples.map(item => item.ageMs);
    const transports = samples.map(item => item.transportAgeMs);
    const providers = {};
    for (const item of samples) providers[item.provider] = (providers[item.provider] || 0) + 1;
    const latest = samples[samples.length - 1] || null;
    return {
      state: latest ? "RECEIVING_TICKS" : "NO_RECENT_TICKS",
      windowMs,
      sampleCount: samples.length,
      totalTicks,
      rejectedSamples,
      lastTickAt: latest ? new Date(latest.at).toISOString() : null,
      lastSymbol: latest?.symbol || null,
      lastProvider: latest?.provider || null,
      providerSamples: providers,
      providerAgeMs: {
        p50: percentile(ages, 0.50),
        p95: percentile(ages, 0.95),
        p99: percentile(ages, 0.99),
        max: ages.length ? Math.round(Math.max(...ages) * 100) / 100 : null
      },
      transportAgeMs: {
        p50: percentile(transports, 0.50),
        p95: percentile(transports, 0.95),
        p99: percentile(transports, 0.99),
        max: transports.length ? Math.round(Math.max(...transports) * 100) / 100 : null
      }
    };
  }

  return { record, snapshot };
}

const defaultTelemetry = createMarketFeedTelemetry();

export function recordMarketFeedTick(quote, now = Date.now()) {
  return defaultTelemetry.record(quote, now);
}

export function getMarketFeedTelemetry(now = Date.now()) {
  return defaultTelemetry.snapshot(now);
}
