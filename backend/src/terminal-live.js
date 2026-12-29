/**
 * Terminal live SSE stream — REAL newlines required for EventSource parsing.
 * Deriv prices are forwarded directly from the shared native WebSocket tick feed.
 */
import { getDerivMarketFeed } from "./deriv-market-feed.js";

export function registerTerminalLive(app, { requireUser, pool, broker, firstFinite }) {
  app.get("/api/terminal/live", async (req, res) => {
    const user = await requireUser(pool, req, res);
    if (!user) return;

    res.setHeader("Content-Type", "text/event-stream");
    res.setHeader("Cache-Control", "no-cache, no-transform");
    res.setHeader("Connection", "keep-alive");
    res.setHeader("X-Accel-Buffering", "no");
    if (typeof res.flushHeaders === "function") res.flushHeaders();

    let closed = false;
    const close = () => { closed = true; };
    req.on("close", close);
    req.on("aborted", close);

    const writeSse = (event, payload) => {
      if (closed) return;
      try {
        res.write("event: " + event + "\n");
        res.write("data: " + JSON.stringify(payload) + "\n\n");
      } catch {}
    };

    const writeHeartbeat = () => {
      if (closed) return;
      try { res.write(": kingbot-live\n\n"); } catch {}
    };

    const symbol = String(req.query?.symbol || "").trim();
    const streamStartedAt = Date.now();
    let sending = false;
    let directQuoteActive = false;
    let quoteSubscriptionAttempted = false;
    let unsubscribeQuote = null;

    const writeQuote = tick => {
      if (closed) return;
      const price = Number(tick?.price);
      if (!Number.isFinite(price) || price <= 0) return;
      const receivedAt = Number(tick?.receivedAt) || Date.now();
      const epoch = Number(tick?.epoch);
      writeSse("quote", {
        quote: {
          symbol: symbol || tick?.symbol || null,
          brokerSymbol: tick?.brokerSymbol || tick?.symbol || null,
          bid: firstFinite(tick?.bid, price),
          ask: firstFinite(tick?.ask, price),
          price,
          time: tick?.time || (Number.isFinite(epoch) && epoch > 0 ? new Date(epoch * 1000).toISOString() : new Date(receivedAt).toISOString()),
          epoch: Number.isFinite(epoch) ? epoch : null,
          ageMs: Math.max(0, Date.now() - receivedAt),
          source: "DERIV NATIVE WEBSOCKET",
          provider: "deriv",
          serverReceivedAt: new Date().toISOString()
        }
      });
    };

    const send = async () => {
      if (closed || sending) return;
      sending = true;
      try {
        const mapping = await broker.getMapping(user.id);
        if (!mapping) {
          writeSse("error", { ok: false, error: "BROKER_NOT_CONNECTED" });
          return;
        }
        const isDeriv = String(mapping.provider || "").toLowerCase() === "deriv";
        if (isDeriv && symbol && !quoteSubscriptionAttempted) {
          quoteSubscriptionAttempted = true;
          try {
            const feed = getDerivMarketFeed();
            unsubscribeQuote = await feed.onTick(symbol, writeQuote);
            directQuoteActive = true;
            writeSse("status", {
              state: "CONNECTED",
              provider: "deriv-native-websocket",
              symbol,
              generatedAt: new Date().toISOString()
            });
            try {
              const initialQuote = await feed.getQuote(symbol, { maxAgeMs: 5000, timeoutMs: 5000 });
              if (initialQuote) writeQuote(initialQuote);
            } catch (quoteError) {
              writeSse("status", {
                state: "CONNECTED",
                provider: "deriv-native-websocket",
                symbol,
                reason: "WAITING_FOR_NEXT_TICK",
                detail: String(quoteError?.message || "INITIAL_TICK_NOT_YET_AVAILABLE").slice(0, 140)
              });
            }
          } catch (feedError) {
            quoteSubscriptionAttempted = false;
            directQuoteActive = false;
            writeSse("status", {
              state: "DEGRADED",
              provider: "deriv-native-websocket",
              symbol,
              reason: String(feedError?.message || "DERIV_TICK_STREAM_UNAVAILABLE").slice(0, 180)
            });
          }
        }

        let entry;
        try {
          entry = await broker.connectionFor(user.id);
        } catch (e) {
          writeSse("error", {
            ok: false,
            error: "BROKER_CONNECTION_UNAVAILABLE",
            reason: String(e?.message || ""),
          });
          return;
        }

        const [accountResult, positionsResult, ordersResult, quoteResult] = await Promise.allSettled([
          entry?.api?.getAccount ? entry.api.getAccount() : Promise.resolve({ data: entry?.accountInfo || {} }),
          entry?.api?.getPositions ? entry.api.getPositions() : Promise.resolve({ data: [] }),
          entry?.api?.getOrders ? entry.api.getOrders() : Promise.resolve({ data: [] }),
          symbol && entry?.api?.getQuote && !directQuoteActive ? entry.api.getQuote(symbol) : Promise.resolve(null),
        ]);

        if (accountResult.status !== "fulfilled") {
          writeSse("error", { ok:false, error:"BROKER_ACCOUNT_DATA_UNAVAILABLE", reason:String(accountResult.reason?.message||"ACCOUNT_DATA_UNAVAILABLE").slice(0,200) });
          return;
        }
        if (positionsResult.status !== "fulfilled") {
          writeSse("error", { ok:false, error:"BROKER_POSITIONS_UNAVAILABLE", reason:String(positionsResult.reason?.message||"POSITIONS_UNAVAILABLE").slice(0,200) });
          return;
        }
        if (ordersResult.status !== "fulfilled") {
          writeSse("error", { ok:false, error:"BROKER_ORDERS_UNAVAILABLE", reason:String(ordersResult.reason?.message||"ORDERS_UNAVAILABLE").slice(0,200) });
          return;
        }

        const raw = accountResult.value?.data || accountResult.value || {};


        const positionSource =
          positionsResult.status === "fulfilled"
            ? Array.isArray(positionsResult.value?.data)
              ? positionsResult.value.data
              : Array.isArray(positionsResult.value)
                ? positionsResult.value
                : []
            : [];

        const positions = positionSource.map((p) => ({
          id: p?.id || p?.positionId || p?.ticket || null,
          ticket: p?.ticket || p?.id || p?.positionId || null,
          symbol: p?.symbol || "—",
          side: p?.side || p?.type ? String(p?.side || p?.type).toUpperCase() : null,
          volume: firstFinite(p?.volume, p?.lots, p?.quantity),
          entry: firstFinite(p?.openPrice, p?.entryPrice, p?.entry),
          current: firstFinite(p?.currentPrice, p?.current, p?.marketPrice),
          pnl: firstFinite(p?.profit, p?.pnl, p?.unrealizedProfit),
          status: p?.state || p?.status ? String(p?.state || p?.status).toUpperCase() : null,
        }));

        const orderSource =
          ordersResult.status === "fulfilled"
            ? Array.isArray(ordersResult.value?.data)
              ? ordersResult.value.data
              : Array.isArray(ordersResult.value)
                ? ordersResult.value
                : []
            : [];
        const orders = orderSource.slice(0,100).map((o) => ({
          id:o?.id || o?.orderId || o?.ticket || null,
          time:o?.time || o?.createdAt || o?.created_at || o?.timestamp || null,
          symbol:o?.symbol || o?.instrument || "—",
          side:String(o?.side || o?.type || o?.order_type || "—").toUpperCase(),
          volume:firstFinite(o?.volume,o?.lots,o?.quantity,o?.stake,o?.units),
          price:firstFinite(o?.price,o?.openPrice,o?.entryPrice,o?.currentPrice),
          status:o?.status || o?.state ? String(o?.status || o?.state).toUpperCase() : null,
        }));

        const balance = firstFinite(raw.balance);
        const equity = firstFinite(raw.equity);

        let quote = null;
        if (quoteResult.status === "fulfilled" && quoteResult.value) {
          const q = quoteResult.value?.data || quoteResult.value;
          if (q) {
            quote = {
              symbol: q.symbol || symbol || null,
              bid: q.bid ?? q.buy ?? null,
              ask: q.ask ?? q.sell ?? null,
              price: q.price ?? null,
              time: q.time || q.timestamp || null,
            };
          }
        }

        writeSse("snapshot", {
          ok: true,
          account: {
            accountId: mapping.account_id || raw.accountId || raw.login || null,
            balance,
            equity,
            margin: firstFinite(raw.margin),
            freeMargin: firstFinite(raw.freeMargin),
            currency: raw.currency || null,
            broker: mapping.provider || null,
            executionMode: entry.executionMode || mapping.execution_mode || "DEMO",
            accountType: String(raw.accountType || raw.account_type || (entry.executionMode === "LIVE" ? "REAL" : "DEMO")).toUpperCase(),
            tradingEnabled: typeof raw.tradeAllowed === "boolean" ? raw.tradeAllowed : (typeof raw.tradingEnabled === "boolean" ? raw.tradingEnabled : null),
            accountStatus: raw.account_status || raw.status ? String(raw.account_status || raw.status).toUpperCase() : null,
          },
          positions,
          quote,
          at: new Date().toISOString(),
          generatedAt: new Date().toISOString(),
          latencyMs: Math.max(0, Date.now() - streamStartedAt),
        });
      } catch (error) {
        writeSse("error", {
          ok: false,
          error: String(error?.message || "STREAM_ERROR").slice(0, 200),
        });
      } finally {
        sending = false;
      }
    };

    await send();
    const timer = setInterval(() => {
      if (closed) {
        clearInterval(timer);
        return;
      }
      writeHeartbeat();
      send().catch(() => {});
    }, 3000);

    req.on("close", () => {
      clearInterval(timer);
      closed = true;
      try { unsubscribeQuote?.(); } catch {}
      unsubscribeQuote = null;
    });
  });
}
