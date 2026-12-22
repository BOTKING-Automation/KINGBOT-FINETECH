# KINGBOT TECH PRO MASTER EA acceptance gates

1. Compile in MetaEditor with zero errors and record the terminal build number and source commit.
2. Connect DEMO only. Verify bridge token, account login, server and heartbeat.
3. Verify broker quotes are fresh and account telemetry matches MT5.
4. Verify lot sizing with broker contract size, tick value, tick size, account currency and stop distance.
5. Verify volume rounding down and rejection when minimum volume exceeds risk budget.
6. Verify BUY and SELL SL/TP order geometry, at least 1:4 R:R, spread cap and broker stop levels.
7. Verify max one account position and both daily and peak drawdown locks.
8. Verify no new order when paused, remote execution disabled, stale feed, risk gate failure, invalid stop/target, account mismatch or trading permission disabled.
9. Confirm actual broker positions and deals; do not treat API acknowledgement as proof of a fill.
10. Collect at least 30 completed DEMO trades with spread, commission, swap, slippage and fill reconciliation.
11. Keep LIVE disabled until independent review and explicit approval.

Immediate pause conditions: account mismatch, repeated bridge timeouts, stale feed, incorrect volume, absent protective stop/target, unexpected position, unexplained broker retcode, risk-state failure or strategy/Council disagreement.

The Master EA is a broker-connected MT5 endpoint and local risk validator. Strategy/Council/model inference remain upstream; local Qwen/Ollama is not activated by this package. Language-model output must never bypass deterministic risk, account or broker constraints.
