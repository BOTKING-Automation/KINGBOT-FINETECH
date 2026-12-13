# GIBSONFX Academy MT5 Sniper Feed

This is a **read-only** MetaTrader 5 Expert Advisor for the GibsonFX Academy XAUUSD signal desk.

## What it sends

- XAUUSD broker bid/ask, last price, quote timestamp and spread.
- Broker symbol metadata: point, digits, tick size, tick value, contract size and stop level.
- The latest 60 **closed** candles for M1, M5, M15, H1, H4 and D1.
- Terminal connection and candle-history readiness information.

It does **not** send the MT5 account login, balance, equity, margin, open positions, pending orders, deal history or passwords. It has no trading library, no `CTrade` object, no command poller and no order-placement/modification/closure functions.

## Backend API

The backend feature exposes:

- `POST /api/academy/mt5-feed/token` — authenticated one-time feed-token creation.
- `POST /api/academy/mt5-feed/ingest` — token-authenticated market-data ingestion.
- `GET /api/academy/mt5-feed/status` — authenticated latest-feed status and payload.
- `POST /api/academy/mt5-feed/revoke` — revoke the user's feed token.
- `GET /api/academy/mt5-feed/manifest` — protocol information.

Tokens are random 256-bit values, stored only as SHA-256 hashes, rotated when a new token is issued, and expire after 90 days. The ingest endpoint accepts only XAUUSD market payloads and reports `signalPublicationAllowed: false`; signal generation and publishing are separate work.

## Install

1. Deploy the backend feature containing `backend/src/academy-mt5-feed.js` and the server route registration.
2. Sign in to KINGBOT/GIBSONFX Academy and call `POST /api/academy/mt5-feed/token` with the authenticated session. Copy the returned token immediately; it is shown only once.
3. In MT5, open **Tools → Options → Expert Advisors** and allow WebRequest to the API origin, for example `https://kingbot-fintech-api-etfv.onrender.com`.
4. Copy `GIBSONFX_ACADEMY_SNIPER_FEED.mq5` into `MQL5/Experts/GibsonFX/`.
5. Open it in MetaEditor and compile. Attach it to any chart in the same MT5 terminal.
6. Set `FeedToken`. If the broker calls gold `XAUUSDm`, set `BrokerSymbolOverride` to that exact symbol. The default resolver supports XAUUSD suffixes; use the override for nonstandard names such as `GOLD`.
7. Check `GET /api/academy/mt5-feed/status` while authenticated. A terminal heartbeat alone is not a live quote: `feedHealth.quoteFresh` must also be true.

## Safety and data quality

- Uses HTTPS only.
- Uses a separate Academy market-data token; it does not create or change a broker connection.
- Candle request starts at shift 1, excluding the forming candle.
- Server validates OHLC consistency, strict candle-time ordering and timeframe availability.
- A quote older than five seconds is marked stale. During weekends and market closures, the terminal may remain connected while quote freshness is false.
- Feed ingestion does not issue or authorize a trade signal. The Academy engine must add and validate ICT/SMC/pattern/gamma confluence separately, then pass the 1:4 risk gate.

## Important

This source has not been compiled in MetaEditor in this environment or tested against a live MT5 terminal. Compile in MetaEditor, inspect the Experts/Journal logs, and verify received bid/ask and candle timestamps against the same broker chart before relying on it.
