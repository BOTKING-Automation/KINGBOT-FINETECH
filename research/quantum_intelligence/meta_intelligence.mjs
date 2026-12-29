/**
 * KINGBOT Quantum Intelligence research foundation.
 *
 * This is a classical, deterministic research aggregator. It is NOT a quantum
 * algorithm, a calibrated probability model, a live signal service, or an
 * execution component. It must remain isolated until separately reviewed.
 */

const DEFAULT_CONFIG = Object.freeze({
  minValidationSamples: 50,
  maxCalibrationError: 0.10,
  validationHalfLifeDays: 45,
  maxValidationAgeDays: 90,
  minIndependentGroups: 2,
  buyThreshold: 0.60,
  sellThreshold: 0.40,
  minDirectionalAgreement: 0.66,
  maxGroupDispersion: 0.18,
  maxSpreadToAtr: 0.25,
  minBrierSkillScore: 0.01,
});

const clamp = (value, low, high) => Math.min(high, Math.max(low, value));
const finiteNumber = value => typeof value === "number" && Number.isFinite(value);
const normalized = value => String(value ?? "").trim().toUpperCase();

function parseExplicitTimestamp(value) {
  if (typeof value !== "string" || !/(?:Z|[+-]\d{2}:?\d{2})$/i.test(value.trim())) return null;
  const milliseconds = Date.parse(value);
  return Number.isFinite(milliseconds) ? milliseconds : null;
}

function marketReadinessReasons(market, config) {
  const reasons = [];
  if (market?.dataFresh !== true) reasons.push("MARKET_DATA_NOT_CONFIRMED_FRESH");
  if (market?.timestampsAligned !== true) reasons.push("MARKET_TIMESTAMPS_NOT_ALIGNED");
  if (!normalized(market?.regime)) reasons.push("MARKET_REGIME_MISSING");
  if (!finiteNumber(market?.spreadToAtr) || market.spreadToAtr < 0) {
    reasons.push("SPREAD_TO_ATR_INVALID");
  } else if (market.spreadToAtr > config.maxSpreadToAtr) {
    reasons.push("SPREAD_TO_ATR_ABOVE_LIMIT");
  }
  return reasons;
}

function forecastRejection(forecast, { asOfMs, marketRegime, config, duplicateIds }) {
  const modelId = String(forecast?.modelId ?? "").trim();
  if (!modelId) return "MODEL_ID_MISSING";
  if (duplicateIds.has(modelId)) return "DUPLICATE_MODEL_ID";
  if (!finiteNumber(forecast?.probabilityUp) || forecast.probabilityUp < 0 || forecast.probabilityUp > 1) {
    return "PROBABILITY_UP_INVALID";
  }

  const correlationGroup = String(forecast?.correlationGroup ?? "").trim();
  if (!correlationGroup) return "CORRELATION_GROUP_MISSING";

  const validation = forecast?.validation;
  if (!validation || validation.outOfSample !== true || validation.independentHoldout !== true) {
    return "INDEPENDENT_OUT_OF_SAMPLE_VALIDATION_REQUIRED";
  }
  if (!Number.isInteger(validation.sampleCount) || validation.sampleCount < config.minValidationSamples) {
    return "VALIDATION_SAMPLE_COUNT_INSUFFICIENT";
  }
  if (!finiteNumber(validation.brierSkillScore) || validation.brierSkillScore < config.minBrierSkillScore || validation.brierSkillScore > 1) {
    return "NO_POSITIVE_BRIER_SKILL";
  }
  if (!finiteNumber(validation.calibrationError) || validation.calibrationError < 0 || validation.calibrationError > config.maxCalibrationError) {
    return "CALIBRATION_ERROR_ABOVE_LIMIT_OR_INVALID";
  }
  if (normalized(validation.regime) !== marketRegime) return "VALIDATION_REGIME_MISMATCH";

  const windowEndMs = parseExplicitTimestamp(validation.windowEnd);
  if (windowEndMs === null) return "VALIDATION_WINDOW_END_MUST_INCLUDE_TIMEZONE";
  const ageDays = (asOfMs - windowEndMs) / 86_400_000;
  if (ageDays < 0) return "VALIDATION_WINDOW_END_IN_FUTURE";
  if (ageDays > config.maxValidationAgeDays) return "VALIDATION_EVIDENCE_STALE";
  return null;
}

function reliabilityWeight(forecast, asOfMs, config) {
  const validation = forecast.validation;
  const ageDays = (asOfMs - parseExplicitTimestamp(validation.windowEnd)) / 86_400_000;
  const sampleFactor = Math.sqrt(Math.min(1, validation.sampleCount / (config.minValidationSamples * 4)));
  const calibrationFactor = clamp(1 - (validation.calibrationError / config.maxCalibrationError), 0, 1);
  const recencyFactor = Math.pow(0.5, ageDays / config.validationHalfLifeDays);
  return validation.brierSkillScore * sampleFactor * calibrationFactor * recencyFactor;
}

function summarizeGroup(groupId, rows) {
  const totalWeight = rows.reduce((sum, row) => sum + row.weight, 0);
  const probabilityUp = rows.reduce((sum, row) => sum + row.forecast.probabilityUp * row.weight, 0) / totalWeight;
  return {
    groupId,
    probabilityUp,
    specialistCount: rows.length,
    contributingModels: rows.map(row => row.forecast.modelId),
  };
}

/**
 * Evaluate forecasts using equal weight across independent correlation groups.
 * Models in the same correlation group are first combined within that group so
 * duplicated/closely related specialists cannot manufacture independent votes.
 */
export function evaluateMetaIntelligence({ forecasts, market, asOf, config: overrides = {} } = {}) {
  const config = { ...DEFAULT_CONFIG, ...overrides };
  const asOfMs = parseExplicitTimestamp(asOf);
  const marketRegime = normalized(market?.regime);
  const excluded = [];
  const reasons = [];

  if (asOfMs === null) reasons.push("AS_OF_MUST_INCLUDE_TIMEZONE");
  if (!Array.isArray(forecasts)) reasons.push("FORECASTS_MUST_BE_AN_ARRAY");
  else if (forecasts.length === 0) reasons.push("FORECASTS_EMPTY");
  const marketReasons = marketReadinessReasons(market, config);
  reasons.push(...marketReasons);

  if (reasons.length > 0) {
    return researchOnlyResult({
      decision: "WAIT",
      probabilityUp: null,
      agreement: 0,
      dispersion: null,
      independentGroupCount: 0,
      specialistCount: 0,
      excluded: Array.isArray(forecasts) ? forecasts.map(item => ({ modelId: String(item?.modelId ?? ""), reason: "MARKET_OR_REQUEST_NOT_READY" })) : [],
      reasons,
    });
  }

  const modelIdCounts = new Map();
  for (const forecast of forecasts) {
    const modelId = String(forecast?.modelId ?? "").trim();
    if (modelId) modelIdCounts.set(modelId, (modelIdCounts.get(modelId) || 0) + 1);
  }
  const duplicateIds = new Set([...modelIdCounts].filter(([, count]) => count > 1).map(([id]) => id));
  const groups = new Map();

  for (const forecast of forecasts) {
    const modelId = String(forecast?.modelId ?? "").trim();
    const rejection = forecastRejection(forecast, { asOfMs, marketRegime, config, duplicateIds });
    if (rejection) {
      excluded.push({ modelId, reason: rejection });
      continue;
    }
    const groupId = String(forecast?.correlationGroup ?? "").trim();
    if (!groupId) {
      excluded.push({ modelId, reason: "CORRELATION_GROUP_MISSING" });
      continue;
    }
    const weight = reliabilityWeight(forecast, asOfMs, config);
    if (!(weight > 0) || !Number.isFinite(weight)) {
      excluded.push({ modelId, reason: "RELIABILITY_WEIGHT_ZERO" });
      continue;
    }
    if (!groups.has(groupId)) groups.set(groupId, []);
    groups.get(groupId).push({ forecast, weight });
  }

  const groupSummaries = [...groups.entries()].map(([groupId, rows]) => summarizeGroup(groupId, rows));
  const independentGroupCount = groupSummaries.length;
  const specialistCount = groupSummaries.reduce((sum, group) => sum + group.specialistCount, 0);

  if (independentGroupCount < config.minIndependentGroups) {
    reasons.push("INDEPENDENT_MODEL_GROUPS_INSUFFICIENT");
    return researchOnlyResult({
      decision: "WAIT", probabilityUp: null, agreement: 0, dispersion: null,
      independentGroupCount, specialistCount, excluded, groupSummaries, reasons,
    });
  }

  // Equal weighting across independent groups avoids letting one model family dominate.
  const probabilityUp = groupSummaries.reduce((sum, group) => sum + group.probabilityUp, 0) / independentGroupCount;
  const variance = groupSummaries.reduce((sum, group) => sum + Math.pow(group.probabilityUp - probabilityUp, 2), 0) / independentGroupCount;
  const dispersion = Math.sqrt(variance);

  let candidate = "WAIT";
  if (probabilityUp >= config.buyThreshold) candidate = "BUY_CANDIDATE";
  else if (probabilityUp <= config.sellThreshold) candidate = "SELL_CANDIDATE";

  let agreement = 0;
  if (candidate === "BUY_CANDIDATE") {
    agreement = groupSummaries.filter(group => group.probabilityUp >= 0.55).length / independentGroupCount;
  } else if (candidate === "SELL_CANDIDATE") {
    agreement = groupSummaries.filter(group => group.probabilityUp <= 0.45).length / independentGroupCount;
  }

  let decision = candidate;
  if (candidate === "WAIT") reasons.push("ENSEMBLE_EDGE_BELOW_DECISION_THRESHOLD");
  if (candidate !== "WAIT" && agreement < config.minDirectionalAgreement) {
    decision = "WAIT";
    reasons.push("INDEPENDENT_GROUP_AGREEMENT_INSUFFICIENT");
  }
  if (dispersion > config.maxGroupDispersion) {
    decision = "WAIT";
    reasons.push("INDEPENDENT_GROUP_DISPERSION_TOO_HIGH");
  }

  return researchOnlyResult({
    decision,
    candidate,
    probabilityUp,
    agreement,
    dispersion,
    independentGroupCount,
    specialistCount,
    excluded,
    groupSummaries,
    reasons,
  });
}

function researchOnlyResult({
  decision, candidate = "WAIT", probabilityUp, agreement, dispersion,
  independentGroupCount, specialistCount, excluded = [], groupSummaries = [], reasons = [],
}) {
  return {
    schemaVersion: "kingbot-meta-intelligence-research-v1",
    mode: "RESEARCH_ONLY",
    decision,
    candidate,
    ensembleProbabilityUp: probabilityUp === null ? null : Number(probabilityUp.toFixed(6)),
    independentGroupAgreement: Number(agreement.toFixed(4)),
    independentGroupDispersion: dispersion === null ? null : Number(dispersion.toFixed(6)),
    independentGroupCount,
    specialistCount,
    groups: groupSummaries.map(group => ({
      groupId: group.groupId,
      probabilityUp: Number(group.probabilityUp.toFixed(6)),
      specialistCount: group.specialistCount,
      contributingModels: group.contributingModels,
    })),
    excluded,
    reasons,
    canGenerateTradeSignal: false,
    canPlaceOrder: false,
    executionAuthority: "NONE",
    approvalStatus: "NOT_A_PRODUCTION_OR_EXECUTION_CANDIDATE",
  };
}

export { DEFAULT_CONFIG as META_INTELLIGENCE_DEFAULT_CONFIG };