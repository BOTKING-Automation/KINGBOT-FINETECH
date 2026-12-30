import test from "node:test";
import assert from "node:assert/strict";
import { buildBotReadiness } from "../src/runtime-readiness.js";

const bot={id:"strategic",timeframeProfile:{regime:"4h",setup:"1h",execution:"15m"}};

function readyInput(overrides={}){
  return {
    bot,
    runtime:{state:"RUNNING",symbol:"XAUUSD",timeframe:"15m",last_run_at:new Date(1000).toISOString()},
    entitled:true,
    settings:{executionMode:"DEMO",killSwitch:false},
    brokerStatus:{configured:true,workerVerified:true,reconciliationStatus:"MATCHED",executionMode:"DEMO"},
    globalRisk:{tradingPaused:false,globalKillSwitch:false},
    workerHealth:{healthy:true,workers:[{role:"execution",healthy:true}]},
    mlService:{configured:true,ready:true},
    models:[
      {strategy:"strategic",timeframe:"4h",ready:true,qualityGate:true},
      {strategy:"strategic",timeframe:"1h",ready:true,qualityGate:true},
      {strategy:"strategic",timeframe:"15m",ready:true,qualityGate:true}
    ],
    aiRequired:true,
    now:2000,
    ...overrides
  };
}

test("readiness requires the active worker, running bot, broker and execution model",()=>{
  const readiness=buildBotReadiness(readyInput());
  assert.equal(readiness.ready,true);
  assert.deepEqual(readiness.blockers,[]);
  assert.equal(readiness.lastRunAgeMs,1000);
});

test("readiness explains missing model and worker instead of reporting ready",()=>{
  const readiness=buildBotReadiness(readyInput({
    workerHealth:{healthy:false,workers:[]},
    models:[]
  }));
  assert.equal(readiness.ready,false);
  assert.ok(readiness.blockers.includes("EXECUTION_WORKER_UNHEALTHY"));
  assert.ok(readiness.blockers.includes("EXECUTION_TIMEFRAME_MODEL_NOT_READY"));
});

test("readiness blocks a running bot whose last execution tick is stale",()=>{
  const readiness=buildBotReadiness(readyInput({
    now:120_000
  }));
  assert.ok(readiness.blockers.includes("BOT_RUNTIME_STALE"));
});

test("context timeframe models are reported but do not hard-block execution readiness",()=>{
  const readiness=buildBotReadiness(readyInput({
    models:[{strategy:"strategic",timeframe:"15m",ready:true,qualityGate:true}]
  }));
  assert.equal(readiness.ready,true);
  assert.equal(readiness.checks.models.regime.ready,false);
  assert.equal(readiness.checks.models.setup.ready,false);
  assert.equal(readiness.checks.models.execution.ready,true);
});

test("live readiness requires authorization and a real tradable account",()=>{
  const readiness=buildBotReadiness(readyInput({
    settings:{executionMode:"LIVE",killSwitch:false},
    brokerStatus:{configured:true,workerVerified:true,executionMode:"LIVE",accountSnapshot:{accountType:"DEMO",tradingEnabled:true}},
    liveAuthorization:{authorized:false}
  }));
  assert.ok(readiness.blockers.includes("LIVE_EXECUTION_NOT_AUTHORIZED"));
  assert.ok(readiness.blockers.includes("LIVE_REQUIRES_REAL_ACCOUNT"));
});

test("readiness does not claim live-account eligibility when API cannot verify the account type",()=>{
  const readiness=buildBotReadiness(readyInput({
    settings:{executionMode:"LIVE",killSwitch:false},
    brokerStatus:{configured:true,workerVerified:true,executionMode:"LIVE"},
    liveAuthorization:{authorized:true}
  }));
  assert.ok(readiness.blockers.includes("LIVE_ACCOUNT_STATUS_NOT_VERIFIED"));
});

test("disabled AI requirement does not falsely require the model service",()=>{
  const readiness=buildBotReadiness(readyInput({
    aiRequired:false,
    mlService:{configured:false,ready:false},
    models:[]
  }));
  assert.equal(readiness.ready,true);
  assert.equal(readiness.checks.aiRequired,false);
});

test("readiness blocks new execution when broker reconciliation is unknown",()=>{
  const readiness=buildBotReadiness(readyInput({
    brokerStatus:{configured:true,workerVerified:true,reconciliationStatus:"UNKNOWN",executionMode:"DEMO"}
  }));
  assert.equal(readiness.ready,false);
  assert.ok(readiness.blockers.includes("BROKER_RECONCILIATION_NOT_CONFIRMED"));
});
