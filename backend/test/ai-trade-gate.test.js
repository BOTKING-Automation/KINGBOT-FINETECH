import test from "node:test";
import assert from "node:assert/strict";
import { combineDirectionalScores, routeAiSignalToEngine } from "../src/ai-trade-gate.js";

test("directional score combination treats strong BUY and SELL evidence symmetrically",()=>{
  const buy=combineDirectionalScores({
    nativeScore:80,
    mlScore:90,
    direction:"BUY"
  });
  const sell=combineDirectionalScores({
    nativeScore:80,
    mlScore:-90,
    direction:"SELL"
  });

  assert.equal(buy,87);
  assert.equal(sell,-87);
  assert.ok(Math.abs(buy)>=65);
  assert.ok(Math.abs(sell)>=65);
});

test("directional score remains signed for reporting and rejects unknown direction",()=>{
  assert.equal(combineDirectionalScores({
    nativeScore:70,
    mlScore:-60,
    direction:"SELL"
  }),-63);
  assert.equal(combineDirectionalScores({
    nativeScore:90,
    mlScore:90,
    direction:"HOLD"
  }),0);
});

test("engine routing still rejects a model direction that opposes the candidate",()=>{
  const routed=routeAiSignalToEngine({
    botId:"strategic",
    candidateSignal:"LONG_CANDIDATE",
    signal:{
      engine:"strategic",
      engineAccepted:true,
      strategyMatch:true,
      direction:"SELL"
    }
  });
  assert.equal(routed.confirm,false);
  assert.equal(routed.status,"CORTEX_DIRECTION_MISMATCH");
});
