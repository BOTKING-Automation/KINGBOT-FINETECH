# KINGBOT MT5 EA Bridge

Native MetaTrader 5 execution bridge for KINGBOT FINTECH.

The EA runs inside the user's MT5 terminal. KINGBOT sends controlled commands to the EA and receives broker-native account and position telemetry. No MT5 master password is collected by the website.

## Install

1. Start the KINGBOT local Docker stack and confirm the API responds at `http://127.0.0.1:10000/api/health`.
2. Log into the exact Deriv MT5 **DEMO** account on the same Windows PC as the KINGBOT local API.
3. In MT5 open **Tools -> Options -> Expert Advisors** and enable **Allow WebRequest for listed URL**.
4. Add this exact allowed WebRequest URL for local testing: `http://127.0.0.1:10000`.
5. Copy `mt5/KINGBOT_MT5_BRIDGE.mq5` into `MQL5/Experts/KINGBOT/`, open it in MetaEditor and compile it.
6. Open KINGBOT at `http://localhost:10000/broker-connect.html` and choose **DERIV MT5 BRIDGE**.
7. Generate a DEMO bridge token and paste it into the EA's `BridgeToken` input. Keep the default local `BridgeURL` and `AckURL`.
8. Attach the EA to an MT5 chart. For the first connection test, keep `AllowRemoteTrading=false` and `AllowLiveExecution=false`; this permits telemetry/candles but rejects remote trade commands.
9. Confirm the MT5 bridge status changes to **ONLINE** in KINGBOT. Keep MT5 and the local API running while the bridge is required.

For a remote MT5 terminal or hosted API, use HTTPS endpoints instead of loopback HTTP and add only the corresponding HTTPS API origin to MT5's WebRequest allowlist. Local loopback HTTP is accepted by the EA only for `127.0.0.1:10000` or `localhost:10000`.

## Native data

The EA reports:
- balance, equity, margin, free margin and leverage
- MT5 position tickets and pending order tickets
- BUY/SELL direction
- native lot volume
- entry and current price
- S/L and T/P
- swap and floating profit
- broker-native quotes
- volume limits, steps, tick size/value and stop levels
- recent deals and order history
- MT5 candle data requested by KINGBOT

## Execution safety defaults

The EA defaults to `AllowRemoteTrading=false` and `AllowLiveExecution=false`. This is intentional: the first installation is a telemetry and candle-sync test, not permission to trade. Trade-open, modify and close commands are all rejected while remote trading is disabled. Even if remote trading is enabled for a DEMO test, REAL-account trade commands remain blocked until `AllowLiveExecution` is explicitly enabled. Keep live execution disabled during commissioning.

To test a DEMO order later, first verify the terminal's account type is DEMO, use a DEMO bridge token, and only then change `AllowRemoteTrading=true` in the EA inputs. Do not enable live execution during this test.

## Commands

The backend can request:
- OPEN_POSITION
- MODIFY_POSITION
- CLOSE_POSITION
- GET_CANDLES

Market orders are executed locally by MQL5 CTrade.

## Security

The website creates a per-user bridge token and stores only its SHA-256 hash. The raw token is shown to the user so it can be entered into the EA. Tokens expire and can be revoked.

The user's MT5 broker login/password stays inside MT5.

## Runtime requirement

The browser is not the broker terminal. The user's MT5 terminal must remain logged in and connected for the bridge to remain online.

The repository contains source code only; compile the MQ5 file in MetaEditor to create the EX5 binary.
