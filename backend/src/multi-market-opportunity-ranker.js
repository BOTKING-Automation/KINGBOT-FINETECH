const finite = value => {
  if (value === null || value === undefined || value === "") return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
};
const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
const round = value => Number(value.toFixed(2));

function classifyRow(row = {}) {
  const decision = row.entryDecision || {};
  const quote = row.quote || {};
  const frameRows = Object.values(row.frames || {});
  const timeframeVerified = row.multiTimeframeVerified === true ||
    (frameRows.length === 5 && frameRows.every(frame => frame?.ok === true && frame?.fresh === true));
  const quoteAgeMs = finite(quote.venueAgeMs ?? quote.ageMs ?? quote.quoteAgeMs);
  const quotePrice = finite(quote.price);
  const quoteVerified = quote.available === true &&
    quote.timestampVerified === true &&
    quotePrice !== null && quotePrice > 0 &&
    quoteAgeMs !== null && quoteAgeMs >= 0 && quoteAgeMs <= 2500 &&
    finite(quote.bid) !== null && finite(quote.ask) !== null &&
    finite(quote.bid) > 0 && finite(quote.ask) >= finite(quote.bid);
  const gates = decision.gates && typeof decision.gates === "object" ? Object.values(decision.gates) : [];
  const allTechnicalGatesPassed = gates.length > 0 && gates.every(value => value === true);
  const councilApproved = decision.councilApproval?.approved === true;
  const side = String(decision.side || "").toUpperCase();
  const entry = finite(decision.entry);
  const stop = finite(decision.sl);
  const targetOne = finite(decision.tp1);
  const target = finite(decision.tp2);
  const rr = finite(decision.riskReward);
  const spreadAtrRatio = finite(decision.spreadAtrRatio);
  const confluence = finite(decision.confluenceScore);
  const correctPriceGeometry = entry !== null && stop !== null && targetOne !== null && target !== null &&
    (side === "BUY"
      ? stop < entry && targetOne > entry && target > targetOne
      : side === "SELL"
        ? stop > entry && targetOne < entry && target < targetOne
        : false);
  const qualified = decision.entryEligible === true &&
    decision.signal === "ENTRY_CONFIRMING" &&
    (side === "BUY" || side === "SELL") &&
    timeframeVerified && quoteVerified && allTechnicalGatesPassed &&
    councilApproved && correctPriceGeometry &&
    rr !== null && rr >= 1.8 &&
    spreadAtrRatio !== null && spreadAtrRatio > 0 && spreadAtrRatio <= 0.12 &&
    confluence !== null;

  let status = "WAIT";
  if (qualified) status = "READY";
  else if (row.scanError || !timeframeVerified || !quoteVerified) status = "DATA_INSUFFICIENT";
  else if (decision.councilApproval?.approved === false) status = "COUNCIL_REJECTED";
  else if (decision.signal === "NO_TRADE") status = "NO_TRADE";

  const rrScore = rr === null ? 0 : clamp((rr - 1.8) / 0.7 * 100, 0, 100);
  const spreadScore = spreadAtrRatio === null ? 0 : clamp((1 - spreadAtrRatio / 0.12) * 100, 0, 100);
  const freshnessScore = quoteAgeMs === null ? 0 : clamp((1 - quoteAgeMs / 2500) * 100, 0, 100);
  const rankingScore = qualified
    ? round(confluence * 0.40 + rrScore * 0.25 + spreadScore * 0.20 + freshnessScore * 0.15)
    : null;

  const reasons = [
    ...(Array.isArray(decision.blockedReasons) ? decision.blockedReasons : []),
    ...(Array.isArray(row.scanWarnings) ? row.scanWarnings : [])
  ];
  if (!timeframeVerified && !reasons.length) reasons.push("Complete fresh 1d/4h/1h/15m/5m data is required.");
  if (!quoteVerified) reasons.push("A verified, fresh two-sided quote is required.");
  if (decision.entryEligible === true && !councilApproved) reasons.push("Independent Strategy Council approval is required.");
  if (!qualified && !reasons.length) reasons.push(decision.waitFor || decision.reason || "Wait for all entry gates to align.");

  return {
    symbol: String(row.symbol || "").toUpperCase(),
    status,
    side: qualified ? side : null,
    signal: qualified ? "ENTRY_CONFIRMING" : (decision.signal || "WAIT"),
    price: finite(quote.price ?? row.price),
    entry: qualified ? entry : null,
    sl: qualified ? stop : null,
    tp1: qualified ? finite(decision.tp1) : null,
    tp2: qualified ? target : null,
    riskReward: qualified ? rr : null,
    bias: decision.bias || "NEUTRAL",
    confluenceScore: confluence,
    gates: decision.gates || {},
    frameSummary: decision.frameSummary || [],
    dataStatus: row.multiTimeframeAnalysis?.entryDecision?.dataStatus || (timeframeVerified ? "VERIFIED" : "INCOMPLETE"),
    targetBasis: decision.targetBasis || null,
    invalidation: decision.invalidation || null,
    rankingScore,
    rankingScoreMeaning: qualified
      ? "Deterministic opportunity-ranking heuristic; not a probability, win rate, or expected return."
      : null,
    spreadAtrRatio: qualified ? spreadAtrRatio : null,
    quoteAgeMs,
    quoteSource: quote.source || null,
    councilApproval: {
      approved: councilApproved,
      state: decision.councilApproval?.state || "UNAVAILABLE",
      selectedEngine: decision.councilApproval?.selectedEngine || null
    },
    reason: qualified
      ? decision.reason || "Verified multi-timeframe entry passed the independent council."
      : decision.reason || reasons[0] || "No qualified setup.",
    waitFor: qualified ? null : decision.waitFor || "Wait for missing market evidence and entry confirmation.",
    blockedReasons: [...new Set(reasons)].slice(0, 20),
    timeframeStack: Array.isArray(decision.timeframeStack) ? decision.timeframeStack : ["1d", "4h", "1h", "15m", "5m"],
    executionAuthority: "NONE"
  };
}

/**
 * Rank independently verified multi-market CORTEX outcomes.
 * Only fully-qualified, council-approved candidates enter rankedOpportunities.
 * The score is a sortable heuristic and is never a probability or permission to trade.
 */
export function rankMarketOpportunities(rows = []) {
  const normalized = (Array.isArray(rows) ? rows : []).map(classifyRow);
  const rankedOpportunities = normalized
    .filter(row => row.status === "READY")
    .sort((a, b) => (b.rankingScore - a.rankingScore) || a.symbol.localeCompare(b.symbol));
  const watchlist = normalized
    .filter(row => row.status !== "READY")
    .sort((a, b) => a.symbol.localeCompare(b.symbol));

  return {
    rankedOpportunities,
    bestOpportunity: rankedOpportunities[0] || null,
    watchlist,
    summary: {
      scanned: normalized.length,
      qualified: rankedOpportunities.length,
      waitingOrRejected: watchlist.length,
      dataInsufficient: watchlist.filter(row => row.status === "DATA_INSUFFICIENT").length,
      councilRejected: watchlist.filter(row => row.status === "COUNCIL_REJECTED").length
    },
    rankingPolicy: {
      method: "40% confluence + 25% reward/risk headroom + 20% spread efficiency + 15% venue freshness",
      minimumRewardToRisk: 1.8,
      maximumSpreadAtrRatio: 0.12,
      maximumQuoteAgeMs: 2500,
      scoreIsProbability: false,
      unqualifiedRowsAreNeverRankedAsEntries: true
    },
    executionAuthority: "NONE",
    brokerRequired: false
  };
}
