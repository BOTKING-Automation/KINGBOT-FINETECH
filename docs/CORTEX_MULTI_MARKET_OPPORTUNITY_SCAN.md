# CORTEX multi-market opportunity ranking (analysis only)

## Scope
This feature adds a read-only cross-market opportunity scan on top of the existing CORTEX five-timeframe entry engine and specialist Strategy Council. It does not replace existing scanners, strategies, model benchmarks, risk controls, or broker execution code.

## Endpoint
`GET /api/ai/market-scanner/opportunities`

The endpoint requires an authenticated KINGBOT user session. If the auth dependency is not wired, it fails closed with `OPPORTUNITY_SCAN_AUTH_NOT_CONFIGURED`.

The current five-timeframe history and venue quote pipeline uses the existing Deriv public market feed. Charting.com MCP remains a separate private read-only research connection until its supported data interface and personal-use terms are verified for this connector.

Optional query parameters:
- `symbols`: comma-separated supported provider symbols, up to 12. Defaults to the existing scanner list: XAUUSD, EURUSD, GBPUSD, USDJPY, BTCUSD.
- Cross-symbol concurrency defaults to 2 and can be configured from 1 to 4 with `KINGBOT_OPPORTUNITY_SCAN_CONCURRENCY`.

The response includes:
- `rankedOpportunities`: only candidates with a complete fresh 1d/4h/1h/15m/5m stack, verified two-sided quote, every technical entry gate passed, structural stop and at least 1.8R, and an explicit matching Strategy Council approval.
- `watchlist`: WAIT, NO_TRADE, COUNCIL_REJECTED, or DATA_INSUFFICIENT markets with entry/SL/TP prices suppressed.
- `bestOpportunity`: first ranked item or null.
- `summary` and `rankingPolicy`.

## Ranking
The score is a deterministic ordering heuristic: 40% technical confluence, 25% reward/risk headroom, 20% spread efficiency, 15% venue quote freshness. It is not a probability, win rate, expected return, or model confidence. Ranking never changes the entry engine's technical levels or thresholds.

## Safety boundary
- `executionAuthority` is always `NONE`.
- No broker order endpoint is called.
- Missing/stale data, incomplete timeframe stack, failed council approval, bad price geometry, spread above 0.12 ATR, or reward/risk below 1.8 cannot enter the ranked list.
- The local LLM is not allowed to generate or override trade direction, levels, risk decisions, or execution authority. A future optional explanation layer may summarize this server-verified evidence only.
- Supported provider symbol mappings must be verified before adding indices or additional instruments.

## Validation
Run from `backend/`:
```powershell
npm test
```
The existing CORTEX MTF tests remain the acceptance suite for the entry engine. The new ranker tests cover council approval, stale/one-sided quotes, risk/reward thresholds, geometry, ranking stability, and analysis-only authority.

This is a research feature branch stacked on PR #53 (`feature/cortex-ultra-low-latency-scanner`). It must not merge before that dependency and all tests pass. Deploy and demo forward testing are separate gates.
