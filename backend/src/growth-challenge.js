/**
 * KINGBOT Growth Challenge tracker.
 *
 * This module records closed-trade R multiples and calculates equity.
 * It intentionally has NO broker/order-execution integration.
 */
const DEFAULTS = Object.freeze({
  startingCapital: 100,
  targetCapital: 10000,
  targetDays: 10,
  symbol: "XAUUSD",
  rewardRisk: 4,
  initialRiskPct: 12,
  planWinsPerDay: [1, 1, 1, 1, 2, 1, 1, 1, 1, 2],
});

const roundMoney = (value) => Math.round((Number(value) + Number.EPSILON) * 100) / 100;
const asNumber = (value, fallback = 0) => {
  const number = Number(value);
  return Number.isFinite(number) ? number : fallback;
};
const dateKey = (value) => String(value || "").slice(0, 10);

export function applyTradeResult(equityBefore, riskPct, realizedR) {
  const opening = roundMoney(equityBefore);
  const riskPercent = asNumber(riskPct);
  const rMultiple = asNumber(realizedR);
  const riskAmount = roundMoney(opening * riskPercent / 100);
  const pnlUsd = roundMoney(riskAmount * rMultiple);
  return {
    equityBefore: opening,
    riskAmount,
    pnlUsd,
    equityAfter: roundMoney(opening + pnlUsd),
  };
}

export function buildPlanDays({
  startingCapital = DEFAULTS.startingCapital,
  targetCapital = DEFAULTS.targetCapital,
  targetDays = DEFAULTS.targetDays,
  riskPct = DEFAULTS.initialRiskPct,
  rewardRisk = DEFAULTS.rewardRisk,
  startDate = new Date().toISOString().slice(0, 10),
} = {}) {
  const start = roundMoney(startingCapital);
  const target = asNumber(targetCapital, DEFAULTS.targetCapital);
  const days = Math.max(1, Math.min(60, Math.floor(asNumber(targetDays, 10))));
  const risk = asNumber(riskPct, DEFAULTS.initialRiskPct);
  const rr = asNumber(rewardRisk, DEFAULTS.rewardRisk);
  const winMultiplier = 1 + (risk / 100) * rr;
  const winsNeeded = Math.max(1, Math.ceil(Math.log(target / start) / Math.log(winMultiplier)));
  const base = new Date(`${dateKey(startDate)}T00:00:00.000Z`);
  const plan = [];
  let balance = start;
  let cumulativeWins = 0;

  for (let index = 0; index < days; index += 1) {
    const winsBefore = Math.floor(index * winsNeeded / days);
    const winsAfter = Math.floor((index + 1) * winsNeeded / days);
    const plannedWins = winsAfter - winsBefore;
    for (let win = 0; win < plannedWins; win += 1) {
      const result = applyTradeResult(balance, risk, rr);
      balance = result.equityAfter;
      cumulativeWins += 1;
    }
    const day = new Date(base.getTime() + index * 86400000);
    plan.push({
      day: index + 1,
      date: day.toISOString().slice(0, 10),
      plannedWins,
      cumulativeWins,
      targetBalance: roundMoney(balance),
    });
  }
  return plan;
}

export async function ensureGrowthChallengeSchema(pool) {
  if (!pool) return;
  await pool.query(`CREATE TABLE IF NOT EXISTS kingbot_growth_challenges (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES kingbot_users(id) ON DELETE CASCADE,
    name TEXT NOT NULL DEFAULT 'KINGBOT 10-DAY GROWTH CHALLENGE',
    starting_capital NUMERIC(14,2) NOT NULL CHECK (starting_capital > 0),
    target_capital NUMERIC(14,2) NOT NULL CHECK (target_capital > starting_capital),
    target_days INTEGER NOT NULL DEFAULT 10 CHECK (target_days BETWEEN 1 AND 60),
    symbol TEXT NOT NULL DEFAULT 'XAUUSD',
    reward_risk NUMERIC(8,4) NOT NULL DEFAULT 4 CHECK (reward_risk > 0),
    initial_risk_pct NUMERIC(8,4) NOT NULL DEFAULT 12 CHECK (initial_risk_pct > 0 AND initial_risk_pct <= 12),
    start_date DATE NOT NULL DEFAULT CURRENT_DATE,
    status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','COMPLETED','CANCELLED')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  )`);
  await pool.query(`CREATE UNIQUE INDEX IF NOT EXISTS idx_kingbot_growth_active_user
    ON kingbot_growth_challenges(user_id) WHERE status='ACTIVE'`);
  await pool.query(`CREATE TABLE IF NOT EXISTS kingbot_growth_trades (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    challenge_id UUID NOT NULL REFERENCES kingbot_growth_challenges(id) ON DELETE CASCADE,
    user_id UUID NOT NULL REFERENCES kingbot_users(id) ON DELETE CASCADE,
    trade_no INTEGER NOT NULL,
    trade_date DATE NOT NULL DEFAULT CURRENT_DATE,
    symbol TEXT NOT NULL,
    realized_r NUMERIC(10,4) NOT NULL,
    risk_pct NUMERIC(8,4) NOT NULL,
    risk_amount NUMERIC(16,2) NOT NULL,
    equity_before NUMERIC(16,2) NOT NULL,
    pnl_usd NUMERIC(16,2) NOT NULL,
    equity_after NUMERIC(16,2) NOT NULL,
    notes TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE(challenge_id, trade_no)
  )`);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_kingbot_growth_trades_user_date
    ON kingbot_growth_trades(user_id, trade_date, trade_no)`);
}

async function loadChallengeSnapshot(pool, userId, challenge) {
  const query = await pool.query(
    `SELECT id, trade_no, trade_date, symbol, realized_r, risk_pct, risk_amount,
            equity_before, pnl_usd, equity_after, notes, created_at
       FROM kingbot_growth_trades
      WHERE user_id=$1 AND challenge_id=$2
      ORDER BY trade_no ASC`,
    [userId, challenge.id]
  );
  const rows = query.rows || [];
  const startingCapital = asNumber(challenge.starting_capital);
  let peak = startingCapital;
  let maxDrawdownPct = 0;
  let netR = 0;
  let wins = 0;
  let losses = 0;
  let breakeven = 0;
  let grossProfit = 0;
  let grossLoss = 0;
  const dailyMap = new Map();
  const equityCurve = [{ trade: 0, label: "Start", balance: startingCapital }];

  const trades = rows.map((row) => {
    const realizedR = asNumber(row.realized_r);
    const pnlUsd = asNumber(row.pnl_usd);
    const equityAfter = asNumber(row.equity_after);
    const tradeDate = dateKey(row.trade_date);
    netR += realizedR;
    if (realizedR > 0) { wins += 1; grossProfit += pnlUsd; }
    else if (realizedR < 0) { losses += 1; grossLoss += Math.abs(pnlUsd); }
    else breakeven += 1;
    peak = Math.max(peak, equityAfter);
    if (peak > 0) maxDrawdownPct = Math.max(maxDrawdownPct, ((peak - equityAfter) / peak) * 100);

    const daily = dailyMap.get(tradeDate) || {
      date: tradeDate, trades: 0, wins: 0, losses: 0, breakeven: 0,
      netR: 0, pnlUsd: 0, closingBalance: null,
    };
    daily.trades += 1;
    daily.netR += realizedR;
    daily.pnlUsd += pnlUsd;
    daily.closingBalance = equityAfter;
    if (realizedR > 0) daily.wins += 1;
    else if (realizedR < 0) daily.losses += 1;
    else daily.breakeven += 1;
    dailyMap.set(tradeDate, daily);

    equityCurve.push({
      trade: asNumber(row.trade_no),
      label: `T${row.trade_no}`,
      balance: equityAfter,
    });
    return {
      id: row.id,
      tradeNo: asNumber(row.trade_no),
      tradeDate,
      symbol: row.symbol,
      realizedR,
      riskPct: asNumber(row.risk_pct),
      riskAmount: asNumber(row.risk_amount),
      equityBefore: asNumber(row.equity_before),
      pnlUsd,
      equityAfter,
      notes: row.notes || "",
      createdAt: row.created_at,
    };
  });

  const currentBalance = trades.length ? trades[trades.length - 1].equityAfter : startingCapital;
  const decidedTrades = wins + losses;
  const startDate = dateKey(challenge.start_date);
  const planDays = buildPlanDays({
    startingCapital,
    targetCapital: asNumber(challenge.target_capital),
    targetDays: asNumber(challenge.target_days, 10),
    riskPct: asNumber(challenge.initial_risk_pct),
    rewardRisk: asNumber(challenge.reward_risk),
    startDate,
  });
  const daily = planDays.map((planDay) => {
    const actual = dailyMap.get(planDay.date);
    return {
      ...planDay,
      actualTrades: actual?.trades || 0,
      actualWins: actual?.wins || 0,
      actualLosses: actual?.losses || 0,
      actualNetR: roundMoney(actual?.netR || 0),
      actualPnlUsd: roundMoney(actual?.pnlUsd || 0),
      actualClosingBalance: actual?.closingBalance ?? null,
    };
  });

  return {
    challenge: {
      id: challenge.id,
      name: challenge.name,
      startingCapital,
      targetCapital: asNumber(challenge.target_capital),
      targetDays: asNumber(challenge.target_days),
      symbol: challenge.symbol,
      rewardRisk: asNumber(challenge.reward_risk),
      initialRiskPct: asNumber(challenge.initial_risk_pct),
      startDate,
      status: challenge.status,
      createdAt: challenge.created_at,
    },
    trades,
    daily,
    equityCurve,
    metrics: {
      totalTrades: trades.length,
      wins,
      losses,
      breakeven,
      winRate: decidedTrades ? (wins / decidedTrades) * 100 : 0,
      netR: roundMoney(netR),
      grossProfit: roundMoney(grossProfit),
      grossLoss: roundMoney(grossLoss),
      profitFactor: grossLoss > 0 ? grossProfit / grossLoss : null,
      startingCapital,
      currentBalance,
      pnlUsd: roundMoney(currentBalance - startingCapital),
      returnPct: startingCapital > 0 ? ((currentBalance - startingCapital) / startingCapital) * 100 : 0,
      targetProgressPct: Math.max(0, Math.min(100, ((currentBalance - startingCapital) / (asNumber(challenge.target_capital) - startingCapital)) * 100)),
      maxDrawdownPct: roundMoney(maxDrawdownPct),
      targetReached: currentBalance >= asNumber(challenge.target_capital),
    },
  };
}

function validDate(value) {
  const text = String(value || "");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return false;
  const date = new Date(`${text}T00:00:00.000Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === text;
}

export function registerGrowthChallengeRoutes(app, { requireUser, pool }) {
  app.get("/api/growth-challenge", async (req, res) => {
    const user = await requireUser(pool, req, res);
    if (!user) return;
    if (!pool) return res.status(503).json({ ok: false, error: "DATABASE_UNAVAILABLE" });
    try {
      const result = await pool.query(
        "SELECT * FROM kingbot_growth_challenges WHERE user_id=$1 ORDER BY CASE WHEN status='ACTIVE' THEN 0 ELSE 1 END, created_at DESC LIMIT 1",
        [user.id]
      );
      const challenge = result.rows[0];
      if (!challenge) {
        return res.json({
          ok: true,
          challenge: null,
          metrics: null,
          trades: [],
          daily: buildPlanDays(),
          equityCurve: [{ trade: 0, label: "Start", balance: DEFAULTS.startingCapital }],
          defaults: DEFAULTS,
          executionAuthority: "NONE",
        });
      }
      const snapshot = await loadChallengeSnapshot(pool, user.id, challenge);
      return res.json({ ok: true, ...snapshot, executionAuthority: "NONE" });
    } catch (error) {
      console.error("[KINGBOT GROWTH] load failed:", error?.message || error);
      return res.status(503).json({ ok: false, error: "GROWTH_CHALLENGE_LOAD_FAILED" });
    }
  });

  app.post("/api/growth-challenge/start", async (req, res) => {
    const user = await requireUser(pool, req, res);
    if (!user) return;
    if (!pool) return res.status(503).json({ ok: false, error: "DATABASE_UNAVAILABLE" });
    const body = req.body || {};
    const startingCapital = asNumber(body.startingCapital, DEFAULTS.startingCapital);
    const targetCapital = asNumber(body.targetCapital, DEFAULTS.targetCapital);
    const targetDays = asNumber(body.targetDays, DEFAULTS.targetDays);
    const rewardRisk = asNumber(body.rewardRisk, DEFAULTS.rewardRisk);
    const initialRiskPct = asNumber(body.initialRiskPct, DEFAULTS.initialRiskPct);
    const symbol = String(body.symbol || DEFAULTS.symbol).trim().toUpperCase();
    const startDate = body.startDate ? String(body.startDate) : new Date().toISOString().slice(0, 10);

    if (!(startingCapital > 0 && startingCapital <= 10000000)) {
      return res.status(400).json({ ok: false, error: "INVALID_STARTING_CAPITAL" });
    }
    if (!(targetCapital > startingCapital && targetCapital <= 1000000000)) {
      return res.status(400).json({ ok: false, error: "INVALID_TARGET_CAPITAL" });
    }
    if (!Number.isInteger(targetDays) || targetDays < 1 || targetDays > 60) {
      return res.status(400).json({ ok: false, error: "INVALID_TARGET_DAYS" });
    }
    if (!(rewardRisk > 0 && rewardRisk <= 4)) {
      return res.status(400).json({ ok: false, error: "REWARD_RISK_MUST_BE_BETWEEN_0_AND_4" });
    }
    if (!(initialRiskPct > 0 && initialRiskPct <= 12)) {
      return res.status(400).json({ ok: false, error: "INITIAL_RISK_MUST_BE_BETWEEN_0_AND_12_PERCENT" });
    }
    if (!/^[A-Z0-9._-]{3,20}$/.test(symbol)) {
      return res.status(400).json({ ok: false, error: "INVALID_SYMBOL" });
    }
    if (!validDate(startDate)) {
      return res.status(400).json({ ok: false, error: "INVALID_START_DATE" });
    }

    try {
      const saved = await pool.query(
        `INSERT INTO kingbot_growth_challenges
          (user_id,name,starting_capital,target_capital,target_days,symbol,reward_risk,initial_risk_pct,start_date)
         VALUES($1,'KINGBOT 10-DAY GROWTH CHALLENGE',$2,$3,$4,$5,$6,$7,$8)
         RETURNING *`,
        [user.id, startingCapital, targetCapital, targetDays, symbol, rewardRisk, initialRiskPct, startDate]
      );
      const snapshot = await loadChallengeSnapshot(pool, user.id, saved.rows[0]);
      return res.status(201).json({ ok: true, ...snapshot, executionAuthority: "NONE" });
    } catch (error) {
      if (error?.code === "23505") {
        return res.status(409).json({ ok: false, error: "ACTIVE_GROWTH_CHALLENGE_EXISTS" });
      }
      console.error("[KINGBOT GROWTH] start failed:", error?.message || error);
      return res.status(503).json({ ok: false, error: "GROWTH_CHALLENGE_START_FAILED" });
    }
  });

  app.post("/api/growth-challenge/trades", async (req, res) => {
    const user = await requireUser(pool, req, res);
    if (!user) return;
    if (!pool) return res.status(503).json({ ok: false, error: "DATABASE_UNAVAILABLE" });
    const body = req.body || {};
    const realizedR = Number(body.realizedR);
    const riskPctInput = body.riskPct === undefined || body.riskPct === null || body.riskPct === ""
      ? null : Number(body.riskPct);
    const tradeDate = body.tradeDate ? String(body.tradeDate) : new Date().toISOString().slice(0, 10);
    const notes = String(body.notes || "").trim().slice(0, 500);

    if (!Number.isFinite(realizedR) || realizedR < -1 || realizedR > 4) {
      return res.status(400).json({ ok: false, error: "REALIZED_R_MUST_BE_BETWEEN_MINUS_1_AND_4" });
    }
    if (riskPctInput !== null && (!Number.isFinite(riskPctInput) || riskPctInput <= 0 || riskPctInput > 12)) {
      return res.status(400).json({ ok: false, error: "RISK_PERCENT_MUST_BE_BETWEEN_0_AND_12" });
    }
    if (!validDate(tradeDate)) {
      return res.status(400).json({ ok: false, error: "INVALID_TRADE_DATE" });
    }

    const client = await pool.connect();
    let challenge;
    try {
      await client.query("BEGIN");
      const found = await client.query(
        "SELECT * FROM kingbot_growth_challenges WHERE user_id=$1 AND status='ACTIVE' ORDER BY created_at DESC LIMIT 1 FOR UPDATE",
        [user.id]
      );
      challenge = found.rows[0];
      if (!challenge) {
        await client.query("ROLLBACK");
        return res.status(409).json({ ok: false, error: "NO_ACTIVE_GROWTH_CHALLENGE" });
      }
      const riskPct = riskPctInput === null ? asNumber(challenge.initial_risk_pct) : riskPctInput;
      if (riskPct > asNumber(challenge.initial_risk_pct)) {
        await client.query("ROLLBACK");
        return res.status(400).json({ ok: false, error: "RISK_CANNOT_EXCEED_CHALLENGE_INITIAL_RISK" });
      }
      const latest = await client.query(
        "SELECT trade_no,equity_after FROM kingbot_growth_trades WHERE challenge_id=$1 AND user_id=$2 ORDER BY trade_no DESC LIMIT 1",
        [challenge.id, user.id]
      );
      const tradeNo = latest.rowCount ? asNumber(latest.rows[0].trade_no) + 1 : 1;
      const equityBefore = latest.rowCount ? asNumber(latest.rows[0].equity_after) : asNumber(challenge.starting_capital);
      const calculation = applyTradeResult(equityBefore, riskPct, realizedR);
      if (calculation.equityAfter <= 0) {
        await client.query("ROLLBACK");
        return res.status(400).json({ ok: false, error: "TRADE_WOULD_EXHAUST_ACCOUNT" });
      }
      const inserted = await client.query(
        `INSERT INTO kingbot_growth_trades
          (challenge_id,user_id,trade_no,trade_date,symbol,realized_r,risk_pct,risk_amount,equity_before,pnl_usd,equity_after,notes)
         VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
         RETURNING id,trade_no,trade_date,realized_r,risk_pct,pnl_usd,equity_after`,
        [challenge.id, user.id, tradeNo, tradeDate, challenge.symbol, realizedR, riskPct,
          calculation.riskAmount, calculation.equityBefore, calculation.pnlUsd, calculation.equityAfter, notes || null]
      );
      await client.query("COMMIT");
      const snapshot = await loadChallengeSnapshot(pool, user.id, challenge);
      return res.status(201).json({ ok: true, trade: inserted.rows[0], ...snapshot, executionAuthority: "NONE" });
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      console.error("[KINGBOT GROWTH] trade record failed:", error?.message || error);
      return res.status(503).json({ ok: false, error: "GROWTH_TRADE_RECORD_FAILED" });
    } finally {
      client.release();
    }
  });

  app.delete("/api/growth-challenge/trades/:tradeId", async (req, res) => {
    const user = await requireUser(pool, req, res);
    if (!user) return;
    if (!pool) return res.status(503).json({ ok: false, error: "DATABASE_UNAVAILABLE" });
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const found = await client.query(
        "SELECT * FROM kingbot_growth_challenges WHERE user_id=$1 AND status='ACTIVE' ORDER BY created_at DESC LIMIT 1 FOR UPDATE",
        [user.id]
      );
      const challenge = found.rows[0];
      if (!challenge) {
        await client.query("ROLLBACK");
        return res.status(409).json({ ok: false, error: "NO_ACTIVE_GROWTH_CHALLENGE" });
      }
      const latest = await client.query(
        "SELECT id FROM kingbot_growth_trades WHERE challenge_id=$1 AND user_id=$2 ORDER BY trade_no DESC LIMIT 1",
        [challenge.id, user.id]
      );
      if (!latest.rowCount || latest.rows[0].id !== req.params.tradeId) {
        await client.query("ROLLBACK");
        return res.status(409).json({ ok: false, error: "ONLY_LATEST_TRADE_CAN_BE_UNDONE" });
      }
      await client.query(
        "DELETE FROM kingbot_growth_trades WHERE id=$1 AND challenge_id=$2 AND user_id=$3",
        [req.params.tradeId, challenge.id, user.id]
      );
      await client.query("COMMIT");
      const snapshot = await loadChallengeSnapshot(pool, user.id, challenge);
      return res.json({ ok: true, ...snapshot, executionAuthority: "NONE" });
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      console.error("[KINGBOT GROWTH] trade undo failed:", error?.message || error);
      return res.status(503).json({ ok: false, error: "GROWTH_TRADE_UNDO_FAILED" });
    } finally {
      client.release();
    }
  });

  app.post("/api/growth-challenge/close", async (req, res) => {
    const user = await requireUser(pool, req, res);
    if (!user) return;
    if (!pool) return res.status(503).json({ ok: false, error: "DATABASE_UNAVAILABLE" });
    try {
      const result = await pool.query(
        "UPDATE kingbot_growth_challenges SET status='COMPLETED',updated_at=NOW() WHERE user_id=$1 AND status='ACTIVE' RETURNING *",
        [user.id]
      );
      if (!result.rowCount) return res.status(409).json({ ok: false, error: "NO_ACTIVE_GROWTH_CHALLENGE" });
      return res.json({ ok: true, closed: true });
    } catch (error) {
      console.error("[KINGBOT GROWTH] close failed:", error?.message || error);
      return res.status(503).json({ ok: false, error: "GROWTH_CHALLENGE_CLOSE_FAILED" });
    }
  });
}
