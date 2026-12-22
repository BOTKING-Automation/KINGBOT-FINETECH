# KINGBOT TECH PRO — Master EA dashboard specification

## Design direction

A compact, premium MT5 control terminal anchored to the left side of the chart. The visual system uses graphite-black panels, champagne-gold identity accents, electric-cyan system telemetry, and restrained green/amber/red state colors. The panel is information-dense but separated into readable cards.

## Panel sections

1. **Brand / mode** — KINGBOT TECH PRO identity, account mode, and a permanently visible LIVE LOCKED indicator in the initial build.
2. **Account overview** — broker-reported balance, equity, free margin, and floating P/L. Values must come from the connected MT5 terminal, not placeholders or simulated positions.
3. **Priority market** — current symbol, market regime, spread, and quote age. XAUUSD is the default priority, but the data source must provide the actual broker symbol (including suffixes).
4. **CORTEX multi-timeframe** — 4H regime/bias, 15M setup, 5M execution trigger, and final signal side. Only closed-candle states are eligible for a confirmed setup.
5. **Strategy Council** — independent specialist/council result and local LLM connection status. The LLM is an evidence/explanation layer and cannot override technical levels, the Council, risk, or broker authorization.
6. **Risk Governor** — configured risk per trade, planned reward-to-risk, daily drawdown, and open-position count.
7. **Safety and data gates** — data readiness, fresh quote, Council approval, risk approval, valid SL/TP geometry, and broker connection. Any failed required gate must block the execution path.
8. **Operator control** — pause/resume control. LIVE LOCKED is informational in this first module; it is not a live-trading switch.

## Module added

The file mt5/KINGBOT_TECH_PRO_MASTER_DASHBOARD.mqh implements the display module and its data contract (KB_DashboardData). It contains no CTrade calls, no OrderSend, and no broker order functions.

### Integration contract

In the future Master EA:

- Include the dashboard module.
- Call KB_DashboardInit(14,22) from OnInit.
- Populate KB_DashboardData only from verified MT5 account, symbol, strategy, Council, quote, and risk-gate state.
- Call KB_DashboardRefresh(data) from a bounded timer/update loop.
- Forward chart events to KB_DashboardOnChartEvent(...).
- Make the EA execution coordinator check KB_DashboardIsPaused() before evaluating any new entry.
- Call KB_DashboardDeinit() from OnDeinit.

Do not map an unconnected subsystem to a green status. Empty or unavailable upstream values must remain visibly waiting/blocked.

## Current integration boundary

The public repository currently contains mt5/KINGBOT_MT5_BRIDGE.mq5, a backend-connected MT5 bridge. The dashboard module is not yet integrated into a unified native Master EA. The five backend strategy implementations are not automatically native MQL5 strategy modules; each requires a deliberate adapter or a verified native port before it can participate in MT5 execution.

## Required verification before use

- Compile the module and integrating EA in MetaEditor.
- Test panel scaling and object rendering at common MT5 chart sizes and DPI settings.
- Verify account values against the terminal's Trade and Account History tabs.
- Exercise pause/resume and confirm the execution coordinator respects the paused state.
- Validate broker symbol aliases, quote-age calculation, closed-candle timeframe status, and Council/risk gates.
- Keep demo mode as the default. Do not enable LIVE until independent cost-aware tests, broker reconciliation, demo forward validation, and explicit operator approval are complete.

This module is a reusable dashboard component, not a completed or validated trading EA.
