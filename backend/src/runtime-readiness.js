const upper=value=>String(value||"").trim().toUpperCase();

export function buildBotReadiness({
  bot,
  runtime,
  entitled,
  settings,
  brokerStatus,
  liveAuthorization,
  globalRisk,
  workerHealth,
  mlService,
  models=[],
  aiRequired=true,
  liveAuthorizationRequired=true,
  now=Date.now()
}={}){
  const botId=String(bot?.id||"");
  const timeframe=String(runtime?.timeframe||bot?.timeframeProfile?.execution||"5m").toLowerCase();
  const requiredProfile={
    regime:String(bot?.timeframeProfile?.regime||timeframe).toLowerCase(),
    setup:String(bot?.timeframeProfile?.setup||timeframe).toLowerCase(),
    execution:timeframe
  };
  const modelFor=targetTimeframe=>models.find(model=>
    String(model?.strategy||"").toLowerCase()===botId.toLowerCase()&&
    String(model?.timeframe||"").toLowerCase()===targetTimeframe
  );
  const modelStatus=Object.fromEntries(Object.entries(requiredProfile).map(([role,targetTimeframe])=>{
    const model=modelFor(targetTimeframe);
    return [role,{
      timeframe:targetTimeframe,
      ready:Boolean(model?.ready&&model?.qualityGate),
      status:!model?"MODEL_NOT_TRAINED":model.qualityGate?"READY":"QUALITY_GATE_NOT_PASSED",
      trainedAt:model?.trainedAt||null
    }];
  }));
  const executionWorkerHealthy=Boolean(workerHealth?.workers?.some(worker=>
    String(worker?.role||"").toLowerCase()==="execution"&&worker?.healthy
  ));
  const blockers=[];
  if(!entitled)blockers.push("BOT_NOT_ENTITLED");
  if(upper(runtime?.state||"STOPPED")!=="RUNNING")blockers.push("BOT_NOT_RUNNING");
  if(!executionWorkerHealthy)blockers.push("EXECUTION_WORKER_UNHEALTHY");
  if(!brokerStatus?.configured)blockers.push("BROKER_NOT_CONFIGURED");
  else if(!brokerStatus?.workerVerified)blockers.push("WORKER_BROKER_STATUS_NOT_FRESH");
  if(settings?.killSwitch)blockers.push("BOT_KILL_SWITCH_ACTIVE");
  if(globalRisk?.globalKillSwitch)blockers.push("GLOBAL_KILL_SWITCH_ACTIVE");
  if(globalRisk?.tradingPaused)blockers.push("GLOBAL_TRADING_PAUSED");

  const executionMode=upper(settings?.executionMode||"DEMO");
  if(brokerStatus?.executionMode&&upper(brokerStatus.executionMode)!==executionMode){
    blockers.push("BROKER_EXECUTION_MODE_MISMATCH");
  }
  const reconciliationStatus=upper(brokerStatus?.reconciliationStatus||"UNKNOWN");
  if(reconciliationStatus!=="MATCHED"){
    blockers.push(reconciliationStatus==="MISMATCH"?"BROKER_RECONCILIATION_MISMATCH":"BROKER_RECONCILIATION_NOT_CONFIRMED");
  }
  if(executionMode==="LIVE"){
    if(liveAuthorizationRequired&&!liveAuthorization?.authorized)blockers.push("LIVE_EXECUTION_NOT_AUTHORIZED");
    if(brokerStatus?.accountSnapshot&&upper(brokerStatus.accountSnapshot.accountType)!=="REAL"){
      blockers.push("LIVE_REQUIRES_REAL_ACCOUNT");
    }else if(!brokerStatus?.accountSnapshot){
      blockers.push("LIVE_ACCOUNT_STATUS_NOT_VERIFIED");
    }
    if(brokerStatus?.accountSnapshot?.tradingEnabled===false)blockers.push("BROKER_TRADING_DISABLED");
  }else if(!["DEMO","LIVE"].includes(executionMode)){
    blockers.push("EXECUTION_MODE_NOT_AUTHORIZED");
  }

  if(aiRequired){
    if(!mlService?.configured)blockers.push("ML_SERVICE_NOT_CONFIGURED");
    else if(!mlService?.ready)blockers.push("ML_SERVICE_NOT_READY");
    if(!modelStatus.execution.ready)blockers.push("EXECUTION_TIMEFRAME_MODEL_NOT_READY");
  }

  const lastRunAt=runtime?.last_run_at||null;
  const lastRunMs=lastRunAt?new Date(lastRunAt).getTime():NaN;
  const lastRunAgeMs=Number.isFinite(lastRunMs)?Math.max(0,now-lastRunMs):null;
  const runtimeStaleMs=Math.max(15_000,Number(process.env.KINGBOT_BOT_RUN_STALE_MS)||60_000);
  if(upper(runtime?.state||"STOPPED")==="RUNNING"&&
    (lastRunAgeMs===null||lastRunAgeMs>runtimeStaleMs)){
    blockers.push("BOT_RUNTIME_STALE");
  }
  const lastSignal=runtime?.last_signal&&typeof runtime.last_signal==="object"?runtime.last_signal:{};
  return {
    botId,
    state:upper(runtime?.state||"STOPPED"),
    executionMode,
    symbol:runtime?.symbol||null,
    timeframe,
    ready:blockers.length===0,
    blockers,
    checks:{
      entitled:Boolean(entitled),
      workerHealthy:executionWorkerHealthy,
      brokerConfigured:Boolean(brokerStatus?.configured),
      workerBrokerVerified:Boolean(brokerStatus?.workerVerified),
      brokerReconciliationStatus:brokerStatus?.reconciliationStatus||"UNKNOWN",
      brokerReconciliationAgeMs:brokerStatus?.reconciliationAgeMs??null,
      aiRequired:Boolean(aiRequired),
      mlServiceReady:Boolean(mlService?.ready),
      models:modelStatus,
      botKillSwitch:Boolean(settings?.killSwitch),
      globalTradingPaused:Boolean(globalRisk?.tradingPaused),
      globalKillSwitch:Boolean(globalRisk?.globalKillSwitch)
    },
    lastRunAt,
    lastRunAgeMs,
    runtimeStaleMs,
    lastError:runtime?.last_error||null,
    brokerLastCheckedAt:brokerStatus?.reconciliationCheckedAt||null,
    liveAccountStatusVerified:Boolean(brokerStatus?.accountSnapshot),
    lastDecision:{
      signal:lastSignal.signal||null,
      action:lastSignal.action||null,
      aiStatus:lastSignal.aiTradeGate?.status||lastSignal.aiMonitor?.status||null,
      mlStatus:lastSignal.aiSignal?.mlStatus||lastSignal.aiTradeGate?.mlStatus||null,
      updatedAt:lastSignal.updatedAt||null
    },
    scope:"Operational readiness only; current quote, market-specific risk, and order authorization are checked again by the execution worker."
  };
}
