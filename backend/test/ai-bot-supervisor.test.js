import test from "node:test";
import assert from "node:assert/strict";
import { monitorBotDecision } from "../src/ai-bot-supervisor.js";

test("supervisor recognizes blockedReasons from the worker risk shape", async ()=>{
  const review=await monitorBotDecision({
    userId:"user-blocked",
    botId:"strategic",
    force:true,
    analysis:{score:82,signal:"LONG_CANDIDATE"},
    market:{trend:.8,momentum:.7,spread:.05,atr:1},
    risk:{allowed:false,blockedReasons:["DAILY_DRAWDOWN","MAX_POSITIONS"],reason:null}
  });
  assert.equal(review.status,"BLOCK_REVIEW");
  assert.ok(review.checks.includes("RISK_BLOCKS_PRESENT"));
});

test("supervisor fails closed when risk authorization is false without details", async ()=>{
  const review=await monitorBotDecision({
    userId:"user-no-risk-detail",
    botId:"strategic",
    force:true,
    analysis:{score:80,signal:"LONG_CANDIDATE"},
    risk:{allowed:false,reason:"KILL_SWITCH_ACTIVE"}
  });
  assert.equal(review.status,"BLOCK_REVIEW");
  assert.ok(review.checks.includes("RISK_BLOCKS_PRESENT"));
});

test("supervisor treats strong negative sell scores as strong and detects direction conflict", async ()=>{
  const review=await monitorBotDecision({
    userId:"user-conflict",
    botId:"flipper",
    force:true,
    analysis:{score:-82,signal:"SHORT_CANDIDATE",direction:"SELL"},
    market:{trend:.8,momentum:.7,spread:.05,atr:1},
    risk:{allowed:true,blocks:[]},
    tradePlan:{side:"SELL"}
  });
  assert.equal(review.status,"BLOCK_REVIEW");
  assert.ok(review.checks.includes("DETERMINISTIC_SCORE_STRONG"));
  assert.ok(review.checks.includes("PLAN_MARKET_DIRECTION_CONFLICT"));
});

test("supervisor reports caution for elevated spread and no-signal snapshots", async ()=>{
  const review=await monitorBotDecision({
    userId:"user-caution",
    botId:"breakout",
    force:true,
    analysis:{score:10,signal:"NO_SIGNAL"},
    market:{trend:0,momentum:0,spread:.3,atr:1},
    risk:{allowed:true,flags:["VOLATILITY_EXPANSION"]}
  });
  assert.equal(review.status,"CAUTION");
  assert.ok(review.checks.includes("SPREAD_ELEVATED"));
  assert.ok(review.checks.includes("NO_EXECUTABLE_SIGNAL"));
  assert.ok(review.checks.includes("RISK_FLAGS_PRESENT"));
});

test("supervisor TTL suppresses ordinary repeated reviews", async ()=>{
  const input={
    userId:"user-tll",
    botId:"smc-pro",
    analysis:{score:75,signal:"LONG_CANDIDATE"},
    market:{trend:.5,momentum:.4,spread:.05,atr:1},
    risk:{allowed:true}
  };
  assert.ok(await monitorBotDecision(input));
  assert.equal(await monitorBotDecision(input),null);
});
