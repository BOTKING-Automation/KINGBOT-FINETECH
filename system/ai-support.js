/*
 KINGBOT INTELLIGENCE — LIVE FRONTEND CLIENT
 The browser talks only to the secured KINGBOT backend.
 No provider names, API keys, broker credentials, or fake telemetry
 are exposed to the browser.
*/

(function (window) {
  "use strict";

  const API_BASE = String(
    window.KINGBOT_API?.baseUrl ||
    (["localhost","127.0.0.1","[::1]","::1"].includes(String(window.location.hostname||"").toLowerCase())
      ? new URL("/api",window.location.origin).href
      : "https://kingbot-fintech-api-etfv.onrender.com/api")
  ).replace(/\/+$/,"");
  const state = {
    context: null,
    health: null,
    busy: false,
    contextBusy: false,
    lastQueryAt: null,
    messages: [],
    storageKey: "KINGBOT_AI_CHAT_V2",
  };

  function byId(id) {
    return document.getElementById(id);
  }

  function setText(id, value) {
    const el = byId(id);
    if (el) el.textContent = value;
  }

  function setStateClass(id, className, on) {
    const el = byId(id);
    if (el) el.classList.toggle(className, Boolean(on));
  }

  function showToast(message, tone = "") {
    const toast = byId("toast");
    if (!toast) return;
    toast.textContent = message;
    toast.dataset.tone = tone;
    toast.classList.add("show");
    window.clearTimeout(showToast.timer);
    showToast.timer = window.setTimeout(() => toast.classList.remove("show"), 3200);
  }

  function loadChatSession() {
    try {
      const raw = sessionStorage.getItem(state.storageKey);
      const parsed = raw ? JSON.parse(raw) : [];
      if (Array.isArray(parsed)) {
        state.messages = parsed
          .filter(item => item && (item.role === "user" || item.role === "assistant"))
          .slice(-12)
          .map(item => ({
            role: item.role,
            content: String(item.content || "").slice(0, 4000),
            at: item.at || Date.now()
          }));
      }
    } catch {
      state.messages = [];
    }
    renderChat();
  }

  function saveChatSession() {
    try {
      sessionStorage.setItem(state.storageKey, JSON.stringify(state.messages.slice(-12)));
    } catch {}
  }

  function escapeText(value) {
    return String(value || "");
  }

  function renderChat() {
    const container = byId("chatScroll");
    if (!container) return;
    container.innerHTML = "";

    if (!state.messages.length) {
      const empty = document.createElement("div");
      empty.id = "chatEmpty";
      empty.className = "chat-empty";
      empty.innerHTML = "KINGBOT INTELLIGENCE IS READY.<br>Ask your first question.";
      container.appendChild(empty);
      return;
    }

    state.messages.forEach(item => {
      const row = document.createElement("div");
      row.className = "chat-message " + item.role;

      const bubble = document.createElement("div");
      bubble.className = "chat-bubble";

      const role = document.createElement("div");
      role.className = "chat-role";
      role.textContent = item.role === "user"
        ? "YOU · " + new Date(item.at || Date.now()).toLocaleTimeString()
        : "KINGBOT INTELLIGENCE · " + new Date(item.at || Date.now()).toLocaleTimeString();

      const body = document.createElement("div");
      body.className = "chat-body";
      body.textContent = escapeText(item.content);

      bubble.append(role, body);
      row.appendChild(bubble);
      container.appendChild(row);
    });

    container.scrollTop = container.scrollHeight;
  }

  function setChatState(value) {
    const el = byId("chatState");
    if (el) el.textContent = value;
  }

  function showTyping() {
    const container = byId("chatScroll");
    if (!container) return;
    const row = document.createElement("div");
    row.id = "chatTyping";
    row.className = "chat-message assistant";
    row.innerHTML = '<div class="chat-bubble"><div class="chat-role">KINGBOT INTELLIGENCE · ANALYZING</div><div class="chat-typing"><i></i><i></i><i></i></div><div style="margin-top:8px;font:700 7px JetBrains Mono;color:var(--muted);letter-spacing:.08em">Checking the relevant KINGBOT systems…</div></div>';
    container.appendChild(row);
    container.scrollTop = container.scrollHeight;
  }

  function hideTyping() {
    byId("chatTyping")?.remove();
  }

  function formatMoney(value, currency = "") {
    const n = Number(value);
    if (!Number.isFinite(n)) return "—";
    const prefix = currency ? currency + " " : "";
    return prefix + n.toLocaleString(undefined, {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2
    });
  }

  function formatCompactNumber(value) {
    const n = Number(value);
    if (!Number.isFinite(n)) return "—";
    return n.toLocaleString(undefined, { maximumFractionDigits: 2 });
  }

  function formatPercent(value) {
    const n = Number(value);
    if (!Number.isFinite(n)) return "—";
    return (n >= 0 ? "+" : "") + n.toFixed(2) + "%";
  }

  function formatTime(value) {
    if (!value) return "—";
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? "—" : date.toLocaleTimeString();
  }

  async function getToken(forceRefresh = false) {
    // The shared session manager is the authoritative browser auth state.
    // Wait for it to restore Firebase persistence before touching currentUser.
    if (window.KINGBOT_SESSION?.check) {
      const session = await window.KINGBOT_SESSION.check({ force: forceRefresh });
      if (!session?.authenticated) {
        throw new Error("Please sign in to use KINGBOT Intelligence.");
      }
      if (!session?.user?.verified) {
        throw new Error("Verify your email before using KINGBOT Intelligence.");
      }
    }

    const user = window.KINGBOT_FIREBASE?.auth?.currentUser;
    if (!user) {
      throw new Error("Please sign in to use KINGBOT Intelligence.");
    }
    if (!user.emailVerified) {
      throw new Error("Verify your email before using KINGBOT Intelligence.");
    }

    // A forced refresh prevents an expired/stale ID token from being sent
    // immediately after Firebase restores a persisted session.
    return user.getIdToken(Boolean(forceRefresh));
  }

  async function requestJson(url, options = {}, auth = true) {
    const makeRequest = async (forceRefresh = false) => {
      const headers = {
        Accept: "application/json",
        ...(options.body ? { "Content-Type": "application/json" } : {}),
        ...(options.headers || {})
      };
      if (auth) headers.Authorization = "Bearer " + await getToken(forceRefresh);
      return fetch(url, {
        ...options,
        headers,
        credentials: "omit",
        cache: "no-store"
      });
    };

    let response = await makeRequest(false);
    if (auth && response.status === 401) response = await makeRequest(true);

    const data = await response.json().catch(() => ({}));
    if (!response.ok || data.ok === false) {
      const message = data.error || data.message || ("Request failed (HTTP " + response.status + ").");
      throw new Error(message);
    }
    return data;
  }

  function setTelemetry(id, value, tone = "") {
    const el = byId(id);
    if (!el) return;
    el.textContent = value;
    el.className = "telemetry-value" + (tone ? " " + tone : "");
  }

  function renderIdentity(data = {}) {
    const identity = data?.identity || {};
    const cognition = data?.cognition || {};
    const plan = data?.cognitivePlan || cognition?.plan || {};
    const intelligence = data?.reply?.intelligence || {};
    const mode = intelligence.mode || plan.mode || "STANDBY";
    const capabilities = Array.isArray(intelligence.capabilities) ? intelligence.capabilities : (Array.isArray(cognition?.capabilities) ? cognition.capabilities : []);
    const loop = Array.isArray(identity.cognitiveLoop) ? identity.cognitiveLoop : [];
    const mission = String(identity.mission || "Observe verified state, reason, challenge, adapt, verify and explain.");
    const identityState = byId("identityState");
    if (identityState) identityState.textContent = data?.ok === false ? "CORE DEGRADED" : "CORE ACTIVE";
    setText("identityName", identity.name || "KINGBOT");
    setText("identityRole", identity.role || "Persistent intelligence operating layer.");
    setText("identityMission", mission);
    setText("identityAuthority", identity.authority || "ANALYSIS AND COORDINATION ONLY");
    setText("identityVersion", identity.version || "3.0.0");
    setText("identityMode", mode.replaceAll("_", " "));
    setText("identityDeliberation", data?.deliberation || identity?.deliberation || "HIGH");
    setText("identityReasoning", "MULTI-PASS");
    setText("identityDeliberation", plan?.thinking?.label || "EXPERT");
    setText("identityReasoning", "NATIVE MULTI-PASS");
    setText("identityCapabilities", capabilities.length ? capabilities.join(" · ") : "PERCEPTION · REASONING · VERIFICATION");
    const loopEl = byId("identityLoop");
    if (loopEl && loop.length) {
      loopEl.innerHTML = "";
      loop.forEach((step, index) => {
        const cell = document.createElement("div");
        cell.className = "orch-plan-cell";
        const n = document.createElement("span");
        n.textContent = String(index + 1).padStart(2, "0");
        const strong = document.createElement("strong");
        strong.textContent = String(step).replaceAll("_", " ");
        cell.append(n, strong);
        loopEl.appendChild(cell);
      });
    }
  }

  function renderHealth() {
    const h = state.health;
    if (!h) return;
    const aiReady = Boolean(h.nativeReady || h.aiReady || h.ok);
    const apiReady = Boolean(h.ok);
    const dbReady = Boolean(h.accountServiceReady);
    const provider = String(h.externalProvider || h.aiProvider || "native").toLowerCase();
    const googleReady = Boolean(h.webResearch?.configured);
    const model = String(h.aiModel || h.model || "KINGBOT-CORE-1");

    setTelemetry(
      "aiCoreStatus",
      aiReady ? "KINGBOT CORTEX" : "OFFLINE",
      aiReady ? "good" : "bad"
    );
    setTelemetry("apiStatus", apiReady ? "LIVE" : "OFFLINE", apiReady ? "good" : "bad");
    setTelemetry("dataServiceStatus", dbReady ? "READY" : "WAITING", dbReady ? "good" : "warn");

    setText(
      "coreStateLabel",
      aiReady ? "KINGBOT CORTEX AI ONLINE" : "AI CORE UNAVAILABLE"
    );
    setText(
      "coreStateSub",
      aiReady
        ? "KINGBOT proprietary intelligence is active through the secured backend" + (model ? " · " + model : "") + (googleReady ? " · GOOGLE RESEARCH READY" : "") + "."
        : "Server AI is not configured or is unavailable."
    );
  }

  function renderContext(data) {
    state.context = data;
    const broker = data?.broker || {};
    const account = data?.account || null;
    const quote = data?.marketQuote || null;
    const runtime = Array.isArray(data?.runtime) ? data.runtime : [];
    const risk = Array.isArray(data?.risk) ? data.risk : [];
    const positions = Array.isArray(data?.positions) ? data.positions : [];

    const connected = Boolean(broker.connected);
    setTelemetry("brokerStatus", connected ? "CONNECTED" : "NOT CONNECTED", connected ? "good" : "muted");
    setTelemetry("accountStatus", account?.available ? "VERIFIED" : "UNAVAILABLE", account?.available ? "good" : "warn");
    const positionStatus = byId("positionStatus");
    if (positionStatus) {
      positionStatus.textContent = "POSITIONS: " + (account?.available ? String(positions.length) : "—");
      positionStatus.className = "status-tag";
    }
    setTelemetry("contextStatus", data?.generatedAt ? "SYNCED" : "WAITING", data?.generatedAt ? "good" : "muted");

    setText("brokerMode", connected ? String(broker.executionMode || "CONNECTED") : "—");
    setText("brokerName", connected ? String(broker.broker || "Broker") : "Awaiting verified broker connection");
    setText("accountBalance", account?.available ? formatMoney(account.balance, account.currency) : "—");
    setText("accountEquity", account?.available ? formatMoney(account.equity, account.currency) : "—");
    setText("accountMargin", account?.available ? formatMoney(account.margin, account.currency) : "—");
    setText("accountFreeMargin", account?.available ? formatMoney(account.freeMargin, account.currency) : "—");
    setText("openPositions", account?.available ? String(positions.length) : "—");
    setText("contextTimestamp", data?.generatedAt ? formatTime(data.generatedAt) : "—");

    const selectedSymbol = byId("symbolSelect")?.value || "";
    const visibleQuote = quote && (!selectedSymbol || quote.symbol === selectedSymbol) ? quote : null;
    setText("quoteSymbol", visibleQuote?.symbol || selectedSymbol || "—");
    setText("quoteBid", visibleQuote ? formatCompactNumber(visibleQuote.bid) : "—");
    setText("quoteAsk", visibleQuote ? formatCompactNumber(visibleQuote.ask) : "—");
    setText("quoteSpread", visibleQuote ? formatCompactNumber(visibleQuote.spread) : "—");
    setText("quoteTime", visibleQuote?.time ? formatTime(visibleQuote.time) : "—");

    const daily = risk.find(r => Number.isFinite(Number(r.daily_drawdown_pct)));
    const total = risk.find(r => Number.isFinite(Number(r.total_drawdown_pct)));
    setText("riskDaily", daily ? Number(daily.daily_drawdown_pct).toFixed(2) + "%" : "5% policy");
    setText("riskTotal", total ? Number(total.total_drawdown_pct).toFixed(2) + "%" : "10% policy");

    const botList = byId("botRuntimeList");
    if (botList) {
      botList.innerHTML = "";
      const botLabels = {
        strategic: ["STRATEGIC", "Multi-Strategy"],
        flipper: ["FLIPPER", "High-Speed Flipping"],
        breakout: ["BREAKOUT", "Breakout & Momentum"],
        "smc-pro": ["SMC PRO", "Smart Money Concepts"],
        "ladder-flip": ["LADDER V8", "Advanced Ladder System"]
      };
      Object.keys(botLabels).forEach(botId => {
        const bot = runtime.find(item => item.bot_id === botId);
        const [code, label] = botLabels[botId];
        const rawState = String(bot?.state || "STOPPED").toUpperCase();
        const lastError = String(bot?.lastError || bot?.last_error || "").toUpperCase();
        const configurationWait = new Set(["DEMO_REQUIRES_DEMO_ACCOUNT","DEMO_REQUIRES_DERIV_DEMO_ACCOUNT","PAPER_REQUIRES_DEMO_ACCOUNT","BROKER_ACCOUNT_NOT_MAPPED_RETRYING","MULTI_TIMEFRAME_DATA_UNAVAILABLE"]);
        const displayState = lastError === "SUBSCRIPTION_NOT_ACTIVE"
          ? "LOCKED"
          : configurationWait.has(lastError) ? "WAITING"
          : rawState === "ERROR" ? "ERROR" : rawState;
        const reason = lastError === "SUBSCRIPTION_NOT_ACTIVE"
          ? "SUBSCRIPTION REQUIRED"
          : lastError.startsWith("MULTI_TIMEFRAME_DATA_UNAVAILABLE")
            ? "MARKET DATA LIMITED"
            : configurationWait.has(lastError) ? "CONFIGURATION REQUIRED"
            : (bot?.lastError || bot?.last_error ? String(bot.lastError || bot.last_error).replaceAll("_", " ") : "SERVER TELEMETRY");
        const row = document.createElement("div");
        row.className = "runtime-row";
        const left = document.createElement("div");
        const codeEl = document.createElement("span");
        codeEl.className = "runtime-code";
        codeEl.textContent = code;
        const nameEl = document.createElement("span");
        nameEl.className = "runtime-name";
        nameEl.textContent = label + " · " + reason;
        const stateEl = document.createElement("div");
        stateEl.className = "runtime-state";
        stateEl.textContent = displayState;
        left.append(codeEl, nameEl);
        row.append(left, stateEl);
        botList.appendChild(row);
      });
    }

    const positionsList = byId("positionsList");
    if (positionsList) {
      positionsList.innerHTML = "";
      if (!positions.length) {
        const empty = document.createElement("div");
        empty.className = "empty-state";
        empty.textContent = account?.available ? "No open positions reported by the broker." : "Connect a verified broker to load positions.";
        positionsList.appendChild(empty);
      } else {
        positions.slice(0, 12).forEach(position => {
          const row = document.createElement("div");
          row.className = "position-row";
          const symbol = String(position.symbol || "—");
          const type = String(position.type || position.side || "POSITION");
          const left=document.createElement("div");
          const strong=document.createElement("strong");
          strong.textContent=symbol;
          const meta=document.createElement("span");
          meta.textContent=type + " · " + formatCompactNumber(position.volume);
          left.append(strong,meta);
          const profit=document.createElement("div");
          profit.className="position-profit";
          profit.textContent=formatMoney(position.profit, account?.currency || "");
          row.append(left,profit);
          positionsList.appendChild(row);
        });
      }
    }

    const contextNote = byId("contextNote");
    if (contextNote) {
      if (connected && quote) {
        contextNote.textContent = "AI queries can use the shared live Market page feed plus verified broker quote, account telemetry, positions, runtime state and risk controls."
      } else if (connected) {
        contextNote.textContent = "KINGBOT can read the shared live Market page feed without a broker connection; broker connection adds account and execution telemetry."
      } else {
        contextNote.textContent = "AI remains available for product, strategy and risk education. Live account-specific analysis requires a verified broker connection.";
      }
    }
  }

  async function loadHealth() {
    try {
      state.health = await requestJson(API_BASE + "/health", {}, false);
      renderHealth();
      loadAgentStatus();
    } catch (error) {
      state.health = { ok: false, aiReady: false, accountServiceReady: false };
      renderHealth();
    }
  }

  async function loadAgentStatus() {
    try {
      const data = await requestJson(API_BASE + "/ai/agent/status");
      renderIdentity(data);
    } catch {}
  }

  function localConversationReply(message, conversation = []) {
    // The browser has a resilient conversation/knowledge floor. Simple
    // language must remain useful even if the native API is temporarily down.
    const raw = String(message || "").trim();
    const t = raw.toLowerCase().replace(/\s+/g, " ");
    const variants = [
      "I'm here and ready. 🤖 What are we working on?",
      "KINGBOT is online and listening. What should we tackle?",
      "All good here. Give me the next thing you want me to think through."
    ];
    const seed = (t + "|" + conversation.map(x => x.content || "").join("|"))
      .split("")
      .reduce((sum, ch) => sum + ch.charCodeAt(0), 0) % variants.length;

    if (/^(hi|hello|hey|hey there|yo|hiya|howdy|greetings)([\s,!.?]+.*)?$/i.test(t)) {
      if (/\b(sup|what'?s up|how are you|you good|are you good)\b/i.test(t)) {
        return {
          answer: ["Hey! 👋 I'm good and fully online. What's up?", "Hey! 🤖 All good here. What are we working on?", "I'm online and doing well. What's next?"][seed],
          conversationOnly: true
        };
      }
      return { answer: variants[seed], conversationOnly: true };
    }

    if (/^(ok|okay|alright|right|sure|yes|yep|yeah|got it|understood|i see|cool|nice|exactly)\s+(good|nice|great|then|now|bro|man)[!.? ]*$/i.test(t)
      || /^(ok|okay|alright|sure|yes|yep|yeah|got it|understood|i see|cool|nice|exactly)[!.? ]*$/i.test(t)) {
      return { answer: ["Got it — I'm following you. 🤖", "Understood. I'm with you.", "Yep, I follow. Go ahead."][seed], conversationOnly: true };
    }

    if (/^(now|so)\s+(what|whats|what's)\b/i.test(t)
      || /\bwhat do you have (today|now)\b|\bwhat can we do (today|now)\b|\bwhat are we doing today\b/i.test(t)) {
      return {
        answer: "Today I can help with KINGBOT market intelligence, verified platform and broker state, strategy and risk logic, technical-analysis learning, coding/debugging, and current research where verified sources are available. I won't invent live data, and chat never authorizes execution. Tell me which area you want to tackle first.",
        conversationOnly: true
      };
    }

    if (/^(what is|what's|tell me about|explain)\s+(kingbot|kingbot fintech|this platform|the platform)\b/i.test(t)
      || /\bwhat does kingbot do\b|\bwhat is kingbot fintech\b|\bwhat can kingbot do\b/i.test(t)) {
      return {
        answer: "KINGBOT is a proprietary trading-technology platform by GIBSONFX Tech. It combines verified market data, native KINGBOT AI intelligence, strategy engines, risk controls, broker connectivity, execution infrastructure and analytics in one environment. I can explain the platform and reason over verified data, but chat itself never authorizes a trade.",
        conversationOnly: true
      };
    }

    if (/^(how are you|how are u|are you good|are you okay|you good|you okay|all good|what'?s up|whats up|sup)[?! .]*$/i.test(t)) {
      return {
        answer: ["I'm good on the system side. 🤖 Ready for the next task.", "All good here. KINGBOT is online and ready.", "I'm online and working normally. What do you want to tackle?"][seed],
        conversationOnly: true
      };
    }

    if (/^(you there|are you there|you online|are you online|still there|still online)[?! .]*$/i.test(t)) {
      return { answer: "Yes — I'm here and online. 🤖", conversationOnly: true };
    }

    if (/^(thanks|thank you|thank u|much appreciated|appreciate it)[!. ,]*$/i.test(t)) {
      return { answer: ["You're welcome. 🤝", "Glad to help. 🤖", "Absolutely."][seed], conversationOnly: true };
    }

    return null;
  }

  async function runBackendAgent(clean, conversation) {
    const symbol = byId("symbolSelect")?.value || "XAUUSD";
    const timeframe = byId("timeframeSelect")?.value || "15m";
    const thinkingLevel = byId("thinkingLevelSelect")?.value || "EXPERT";
    const data = await requestJson(API_BASE + "/ai/agent", {
      method: "POST",
      body: JSON.stringify({ message: clean, symbol, timeframe, thinkingLevel, conversation: conversation.slice(-4) })
    });
    const reply = data?.reply || {};
    renderIdentity(data);
    let answer = String(reply.answer || data?.message || "KINGBOT AI returned no answer.");

    // Internal cognitive telemetry is never rendered in the user-facing chat.
    // The response should read like a real assistant, not a debug trace.

    const sources = Array.isArray(data?.sources) ? data.sources.slice(0,6) : [];
    if(sources.length){
      answer += "\n\nSOURCES\n" + sources.map((s,i) => (i+1)+". "+String(s.title||"Source")+" — "+String(s.url||"")).join("\n");
    }
    return { answer, data, provider: "KINGBOT_CORTEX", model: String(data?.model || "KINGBOT-CORTEX-1") };
  }

  async function runGenerativeLayer(question, conversation, nativeResult) {
    if (byId("puterLlmOptIn")?.checked !== true) return nativeResult;
    const client = window.KINGBOT_PUTER_AI;
    if (!client?.complete) {
      showToast("Puter AI is unavailable; native CORTEX response used.", "warn");
      return nativeResult;
    }
    const data = nativeResult?.data || {};
    const generated = await client.complete({
      question,
      intent: data.intent || "",
      conversation,
      cortexReply: data.reply || {},
      sources: Array.isArray(data.sources) ? data.sources : []
    });
    if (!generated?.ok) {
      if (generated?.reason !== "INTENT_NOT_ELIGIBLE" &&
          generated?.reason !== "SENSITIVE_CONTEXT" &&
          generated?.reason !== "RESEARCH_SOURCES_REQUIRED") {
        showToast("Puter AI unavailable; native CORTEX response used.", "warn");
      }
      return nativeResult;
    }
    return {
      ...nativeResult,
      answer: generated.answer,
      provider: "PUTER",
      model: generated.model || client.model
    };
  }

  async function loadContext() {
    if (state.contextBusy) return;
    state.contextBusy = true;
    const button = byId("refreshContext");
    if (button) button.disabled = true;
    try {
      const symbol = byId("symbolSelect")?.value || "XAUUSD";
      const query = symbol ? "?symbol=" + encodeURIComponent(symbol) : "";
      const data = await requestJson(API_BASE + "/intelligence/context" + query);
      renderContext(data);
      showToast("Verified intelligence context synchronized.", "good");
    } catch (error) {
      setTelemetry("contextStatus", "ERROR", "bad");
      showToast(error?.message || "Unable to load intelligence context.", "bad");
    } finally {
      state.contextBusy = false;
      if (button) button.disabled = false;
    }
  }

  function addHistory(role, message) {
    state.messages.push({
      role,
      content: String(message || ""),
      at: Date.now()
    });
    state.messages = state.messages.slice(-12);
    saveChatSession();
    renderChat();
  }

  async function runQuery(message) {
    if (state.busy) return;
    const clean = String(message || "").trim();
    if (!clean) return;

    state.busy = true;
    const input = byId("commandInput");
    const button = byId("runQuery");

    if (input) input.disabled = true;
    if (button) button.disabled = true;
    setChatState("KINGBOT AI · THINKING");
    addHistory("user", clean);
    showTyping();

    let conversation = [];
    try {
      if (!state.context) void loadContext();

      conversation = state.messages
        .slice(0, -1)
        .slice(-4)
        .map(item => ({
          role: item.role,
          content: String(item.content || "").slice(0, 1800)
        }));

      // The secured native backend classifies every prompt first. Puter is
      // an optional language layer only; its client enforces a strict intent
      // allowlist and blocks market/account/broker/risk/execution context.
      const nativeResult = await runBackendAgent(clean, conversation);
      const result = await runGenerativeLayer(clean, conversation, nativeResult);

      hideTyping();
      addHistory("assistant", result.answer);
      window.dispatchEvent(new CustomEvent("kingbot:ai-response", { detail: result }));

      state.lastQueryAt = new Date();
      setText("lastQuery", state.lastQueryAt.toLocaleTimeString());
      const generativeUsed = result.provider === "PUTER";
      setChatState(generativeUsed ? "CORTEX + PUTER LLM" : "KINGBOT CORTEX ONLINE");
      showToast(generativeUsed ? "KINGBOT generative response ready." : "KINGBOT CORTEX response ready.", "good");
    } catch (error) {
      hideTyping();
      // Never expose raw HTTP/infra failures as the assistant's answer.
      // Fall back to the same high-quality conversation floor used before
      // the backend request, then mark the UI as degraded rather than broken.
      const fallback = localConversationReply(clean, conversation);
      const messageText = fallback?.answer
        || "KINGBOT AI is still here, but one intelligence service is temporarily unavailable. I won't guess or fabricate live data. Please try the request again.";
      addHistory("assistant", messageText);
      setChatState("KINGBOT CORTEX · DEGRADED");
      showToast("KINGBOT recovered in native fallback mode.", "warn");
    } finally {
      state.busy = false;
      if (input) input.disabled = false;
      if (button) button.disabled = false;
      if (input) {
        input.value = "";
        input.focus();
      }
    }
  }

  function focusCommand() {
    const input = byId("commandInput");
    if (!input) return;
    input.focus();
    input.scrollIntoView({ behavior: "auto", block: "center" });
  }

  function clearHistory() {
    state.messages = [];
    saveChatSession();
    renderChat();

    const history = byId("history");
    if (history) {
      history.innerHTML = '<div class="history-empty">NO AI SESSION DATA YET</div>';
    }

    setChatState("READY");
    showToast("AI session cleared.", "good");
  }

  function applyPrompt(text) {
    const input = byId("commandInput");
    if (!input) return;
    input.value = text;
    focusCommand();
  }

  function wire() {
    const form = byId("commandForm");
    const input = byId("commandInput");
    const button = byId("runQuery");
    const refresh = byId("refreshContext");
    const clear = byId("clearHistory");
    const symbol = byId("symbolSelect");
    const focus = byId("openConsole");
    const mobileToggle = byId("mobileToggle");
    const nav = byId("nav");
    const puterToggle = byId("puterLlmOptIn");

    form?.addEventListener("submit", event => {
      event.preventDefault();
      runQuery(input?.value || "");
    });

    document.querySelectorAll("[data-prompt]").forEach(card => {
      card.addEventListener("click", () => applyPrompt(card.dataset.prompt || ""));
      card.addEventListener("keydown", event => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          applyPrompt(card.dataset.prompt || "");
        }
      });
    });

    refresh?.addEventListener("click", loadContext);
    clear?.addEventListener("click", clearHistory);
    symbol?.addEventListener("change", loadContext);
    focus?.addEventListener("click", focusCommand);
    puterToggle?.addEventListener("change", () => {
      if (puterToggle.checked) {
        if (window.KINGBOT_PUTER_AI?.isAvailable?.()) {
          showToast("Generative LLM enabled. Eligible prompts may incur Puter AI usage charges.", "warn");
          setChatState("PUTER LLM ENABLED · OPT-IN");
        } else {
          showToast("Puter.js is not available. Native CORTEX remains active.", "warn");
          setChatState("CORTEX ONLY · PUTER UNAVAILABLE");
        }
      } else {
        setChatState("KINGBOT CORTEX ONLINE");
        showToast("Native CORTEX only. No Puter AI calls will be made.", "good");
      }
    });

    mobileToggle?.addEventListener("click", () => {
      nav?.classList.toggle("mobile-open");
    });

    input?.addEventListener("keydown", event => {
      if (event.key === "Enter" && !event.shiftKey) {
        event.preventDefault();
        form?.requestSubmit();
      }
    });

    loadChatSession();
    setChatState("READY");
    setInterval(loadContext, 20000);
    loadHealth();
    /* KINGBOT Cortex is the production chat path. No external reasoning model is required. */
    setTelemetry("aiCoreStatus", "KINGBOT CORTEX", "good");
    setText("coreStateLabel", "KINGBOT CORTEX AI ONLINE");
    setText("coreStateSub", "KINGBOT proprietary intelligence is active. External browser AI providers are not required.");
    window.setTimeout(() => {
      loadAgentStatus();
      loadContext();
    }, 700);
    window.addEventListener("kingbot:session-change", () => {
      loadAgentStatus();
      loadContext();
    });
    window.addEventListener("kingbot:access-ready", () => loadContext(), { once: true });
  }

  function init() {
    if (window.__KINGBOT_AI_INITIALIZED) return;
    window.__KINGBOT_AI_INITIALIZED = true;
    wire();
  }

  window.KINGBOT_AI = {
    runQuery,
    refreshContext: loadContext,
    focusCommand,
    clearHistory,
    getState: () => ({ ...state })
  };

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init, { once: true });
  } else {
    init();
  }
})(window);
