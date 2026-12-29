export function buildMlModelReadiness(expectedKeys = [], models = []) {
  const expected = [...new Set((expectedKeys || []).map(value => String(value || "").trim()).filter(Boolean))];
  const ready = new Map();
  for (const model of Array.isArray(models) ? models : []) {
    const key = String(model?.key || "").trim();
    if (key && model?.ready === true && model?.qualityGate === true) ready.set(key, model);
  }
  const readyKeys = expected.filter(key => ready.has(key));
  const missingKeys = expected.filter(key => !ready.has(key));
  return {
    ready: expected.length > 0 && missingKeys.length === 0,
    readyModels: readyKeys.length,
    targetModels: expected.length,
    missingModels: missingKeys,
    models: readyKeys.map(key => {
      const item = ready.get(key);
      return {
        key,
        trainedAt: item.trainedAt || null,
        samples: Number(item.samples || 0),
        testSamples: Number(item.testSamples || 0),
        balancedAccuracy: Number(item.ensembleBalancedAccuracy || 0),
        macroF1: Number(item.ensembleMacroF1 || 0),
        validationType: item.validationType || null,
        featureVersion: item.featureVersion || null
      };
    })
  };
}

export function summarizeMlTrainingCycle(status = {}) {
  const reports = Array.isArray(status.reports) ? status.reports : [];
  return {
    state: String(status.state || "NOT_STARTED"),
    configured: Boolean(status.configured),
    running: Boolean(status.running),
    trained: Number(status.trained || 0),
    targetModels: Number(status.targetModels || 0),
    botsReady: Number(status.botsReady || 0),
    trainingMode: status.trainingMode || null,
    historyLimit: Number(status.historyLimit || 0),
    startedAt: status.startedAt || null,
    completedAt: status.completedAt || null,
    nextRunAt: status.nextRunAt || null,
    durationMs: Number.isFinite(Number(status.durationMs)) ? Number(status.durationMs) : null,
    lastError: status.lastError || null,
    reports: reports.slice(0, 60).map(item => ({
      botId: item.botId || null,
      timeframe: item.timeframe || null,
      symbol: item.symbol || null,
      ok: Boolean(item.ok),
      error: item.error || null,
      markets: Array.isArray(item.markets)
        ? item.markets.map(market => ({ symbol: market.symbol, bars: Number(market.bars || 0) }))
        : undefined,
      model: item.model ? {
        key: item.model.key || item.model.modelKey || null,
        ready: Boolean(item.model.ready),
        selectionScore: Number(item.model.selectionScore || 0),
        balancedAccuracy: Number(item.model.validation?.ensembleBalancedAccuracy || item.model.ensembleBalancedAccuracy || 0),
        macroF1: Number(item.model.validation?.ensembleMacroF1 || item.model.ensembleMacroF1 || 0),
        testSamples: Number(item.model.dataset?.testSamples || item.model.testSamples || 0),
        error: item.model.error || null
      } : undefined
    }))
  };
}
