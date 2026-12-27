/*
 * KINGBOT CORTEX BOT SUPERVISOR
 * Deterministic supervisory review; no external model dependency.
 */
const lastReview=new Map();
const REVIEW_TTL_MS=60000;

const n=v=>Number.isFinite(Number(v))?Number(v):0;
const cleanLabels=(values)=>{
  if(!Array.isArray(values))return [];
  return [...new Set(values.map(value=>String(value||"").trim()).filter(Boolean))];
};

export async function monitorBotDecision({userId,botId,analysis,market,risk,tradePlan,force=false}={}){
  if(!userId||!botId||!analysis)return null;
  const key=String(userId)+":"+String(botId);
  const now=Date.now();
  for(const [reviewKey,reviewedAt] of lastReview){
    if(now-reviewedAt>=REVIEW_TTL_MS)lastReview.delete(reviewKey);
  }
  if(!force&&now-(lastReview.get(key)||0)<REVIEW_TTL_MS)return null;
  lastReview.set(key,now);

  const checks=[];
  const blocks=cleanLabels([
    ...(Array.isArray(risk?.blocks)?risk.blocks:[]),
    ...(Array.isArray(risk?.blockedReasons)?risk.blockedReasons:[]),
    ...(Array.isArray(risk?.reasons)?risk.reasons:[]),
  ]);
  if(risk?.allowed===false){
    const reason=String(risk?.reason||"").trim();
    if(reason)blocks.push(reason);
  }
  if(risk?.allowed===false&&!blocks.length)blocks.push("RISK_AUTHORIZATION_BLOCKED");
  const flags=cleanLabels([
    ...(Array.isArray(risk?.flags)?risk.flags:[]),
    ...(Array.isArray(risk?.warnings)?risk.warnings:[]),
  ]);
  const score=n(analysis?.score);
  const signal=String(analysis?.signal||"NO_SIGNAL").toUpperCase();
  const planSide=String(tradePlan?.side||tradePlan?.direction||analysis?.direction||"").toUpperCase();
  const marketDirection=n(market?.trend)+n(market?.momentum);

  if(Math.abs(score)>=70)checks.push("DETERMINISTIC_SCORE_STRONG"); else checks.push("DETERMINISTIC_SCORE_BELOW_STRONG_THRESHOLD");
  if(blocks.length)checks.push("RISK_BLOCKS_PRESENT");
  else checks.push("NO_RISK_BLOCKS");
  if(flags.length)checks.push("RISK_FLAGS_PRESENT");
  if(planSide&&((planSide==="BUY"&&marketDirection<-.12)||(planSide==="SELL"&&marketDirection>.12)))checks.push("PLAN_MARKET_DIRECTION_CONFLICT");
  const spread=n(market?.spread);
  const atr=n(market?.atr);
  if(spread>0&&atr>0&&spread/atr>.25)checks.push("SPREAD_ELEVATED");
  if(/NO_SIGNAL|WAIT/.test(signal))checks.push("NO_EXECUTABLE_SIGNAL");

  const hardBlock=blocks.length>0||checks.includes("PLAN_MARKET_DIRECTION_CONFLICT");
  return {
    status:hardBlock?"BLOCK_REVIEW":checks.length>2||flags.length?"CAUTION":"CLEAR",
    note:hardBlock
      ?"KINGBOT Cortex detected a deterministic risk or direction conflict; execution remains blocked by the authoritative controls."
      :"KINGBOT Cortex completed a deterministic supervisory review of strategy, market and risk evidence.",
    checks:checks.slice(0,8),
    blocks:blocks.slice(0,8),
    flags:flags.slice(0,8),
    at:new Date().toISOString(),
    provider:"KINGBOT_CORTEX",
    model:"KINGBOT-CORTEX-1"
  };
}
