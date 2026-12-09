# KINGBOT TECH PRO MASTER EA

This is the native MT5 execution terminal and local safety layer for the KINGBOT FINTECH backend. The backend supplies commands through the authenticated MT5 bridge. The EA validates every new entry locally, calculates lot size from broker equity and stop distance, attaches protective SL/TP, and executes through MT5 CTrade.

It is not an independently trained local AI model or a native MQL5 port of all five strategy services. Strategy/Council decisions remain upstream until separately integrated and validated. Unavailable decision fields remain WAIT/PENDING.

## Files

- KINGBOT_TECH_PRO_MASTER.mq5 — EA source.
- KINGBOT_TECH_PRO_MASTER_DASHBOARD.mqh — premium left-side dashboard.

Copy both files into MQL5/Experts/KINGBOT/ with the include file beside the MQ5.

## Default configuration

- Remote trading OFF.
- Live execution OFF.
- Dashboard PAUSED on startup.
- Priority watchlist: XAUUSD, XAGUSD, EURUSD, GBPUSD, BTCUSD.
- Risk per trade: 12.5% of current broker equity (requested Gold Journey profile). Inputs reject a risk setting above 12.5%.
- Minimum gross reward-to-risk: 1:4.
- Maximum market-order deviation: 25 points by default (adjust to broker execution conditions).
- RestrictToGold defaults false; set it true to enforce XAU/GOLD symbols only.
- Maximum account positions: 1.
- Daily equity drawdown lock: 12.5%.
- Peak equity drawdown lock: 25%.
- New entries require a fresh two-sided quote, acceptable spread, valid SL/TP geometry, minimum R:R, correct risk sizing, valid terminal/account permissions and free position capacity.
- Lot size uses OrderCalcProfit and broker volume specifications; remote lot volume is ignored. Lot size is rounded down to the broker volume step.
- Stop/target modification cannot remove protection or loosen the existing stop.

12.5% risk per trade is aggressive and can cause rapid equity drawdown. Keep this profile on DEMO while validating it. I am not a financial advisor.

## Installation

1. Install MetaTrader 5 and log into the exact DEMO broker account.
2. In MT5 select File → Open Data Folder.
3. Open MQL5/Experts/ and create a folder named KINGBOT.
4. Copy KINGBOT_TECH_PRO_MASTER.mq5 and KINGBOT_TECH_PRO_MASTER_DASHBOARD.mqh into that same folder.
5. Press F4 to open MetaEditor.
6. Open MQL5/Experts/KINGBOT/KINGBOT_TECH_PRO_MASTER.mq5.
7. Press F7 to compile. Fix any compile errors before attachment. MetaEditor generates the EX5 locally; no EX5 is committed here.

## Allow backend WebRequest

1. In MT5 select Tools → Options → Expert Advisors.
2. Enable Allow WebRequest for listed URL.
3. Add exactly https://kingbot-fintech-api-etfv.onrender.com
4. Save.

## Create bridge token

1. Sign into KINGBOT FINTECH.
2. Open Broker Connect and choose KINGBOT MT5 BRIDGE.
3. Select DEMO and generate the private token. The backend authenticated endpoint is POST /api/mt5/bridge/token.
4. Copy the token into the EA BridgeToken input.
5. The bridge binds to the MT5 login and server. They must match the connected terminal.
6. Do not publish the token. Revoke it from the bridge screen when the connection is no longer needed.

## First connection

1. Attach the EA to an XAUUSD DEMO chart (or the broker's gold symbol suffix).
2. Keep AllowRemoteTrading=false and AllowLiveExecution=false.
3. Verify the dashboard account values, broker connection and quote age.
4. Check MT5 Experts and Journal tabs for token, WebRequest, account mapping and stale quote errors.
5. Compare account balance, equity, open positions and symbol settings with the terminal itself.

## Controlled DEMO execution

1. Ensure KINGBOT and MT5 both show the same DEMO login/server.
2. Set AllowRemoteTrading=true. Leave AllowLiveExecution=false.
3. Confirm 12.5% risk, 1:4 minimum R:R, max 1 account position, 12.5% daily drawdown and 25% peak drawdown limits. Lower risk is appropriate for early tests.
4. Keep the dashboard PAUSED while checking feed, broker mapping and backend strategy/council outputs.
5. Press RESUME ENGINE only after those checks pass.
6. A new order must arrive with a valid SL and TP, correct side/price geometry, a fresh quote and acceptable spread. The EA calculates lot volume locally. If the broker minimum lot would breach the risk budget, the order is rejected.
7. Confirm the order appears in the actual MT5 Trade tab and reconcile ticket, volume, SL, TP and fill price with KINGBOT. A server acknowledgement by itself is not proof of a broker position.
8. Run pause, stale quote, spread, invalid-stop, invalid-target, max-position and drawdown rejection tests.
9. Collect at least 30 completed DEMO trades and reconcile the full broker history before rollout decisions.

## Pause, stop and disconnect

- PAUSE ENGINE blocks new OPEN_POSITION commands. It does not close an open trade.
- Existing positions retain their broker-side SL/TP. Use MT5 or an authorized risk-management process to manage/close them.
- Use KINGBOT's broker disconnect/revoke action to disconnect; then remove the EA from the chart.
- Keep broker-side protective stops on every position.

## LIVE remains locked

AllowLiveExecution defaults to false. Do not enable it just because the input exists. Require source review, MetaEditor compile, all fail-closed tests, broker-matched cost-aware backtesting, at least 30 reconciled DEMO trades and explicit owner approval. Ensure the backend live-authorization gate is still active and the broker account is genuinely REAL.

## Integration boundaries

- This EA acts on commands from the authenticated MT5 bridge; it does not itself create an LLM signal.
- The backend strategy engines and Council remain services, not native MQL5 modules. Complete signed/verified decision adapters and model-status plumbing remain separate work.
- Local Qwen/Ollama inference is not directly wired in this EA. The dashboard labels it NOT DIRECTLY CONNECTED.
- The repository source has not been compiled in MetaEditor in this task. It is a controlled DEMO execution foundation, not proof of profitability.
