//+------------------------------------------------------------------+
//| GIBSONFX_ACADEMY_SNIPER_FEED.mq5                                 |
//| Read-only XAUUSD market-data bridge for GibsonFX Academy         |
//| This EA DOES NOT place, modify, or close trades.                 |
//+------------------------------------------------------------------+
#property strict
#property version   "1.00"
#property description "Read-only XAUUSD feed: quotes, symbol specs and closed M1-D1 candles."

input string IngestURL             = "https://kingbot-fintech-api-etfv.onrender.com/api/academy/mt5-feed/ingest";
input string FeedToken             = "";       // Generate from authenticated Academy feed token endpoint.
input string MarketSymbol          = "XAUUSD"; // Canonical market.
input string BrokerSymbolOverride  = "";       // Optional exact symbol, e.g. XAUUSDm or GOLD.
input int    PublishIntervalMs     = 1000;
input int    CandleLookback        = 60;        // 2..100 CLOSED candles per timeframe.
input int    HTTPTimeoutMs         = 5000;
input int    MaxQuoteAgeSeconds    = 5;

string g_symbol = "";
string g_last_status = "NOT_STARTED";
int    g_last_http_code = 0;
ulong  g_last_publish_ms = 0;

string JsonEscape(string value)
{
   StringReplace(value, "\\", "\\\\");
   StringReplace(value, "\"", "\\\"");
   StringReplace(value, "\r", "\\r");
   StringReplace(value, "\n", "\\n");
   StringReplace(value, "\t", "\\t");
   return value;
}

string JsonNumber(double value, int digits)
{
   if(!MathIsValidNumber(value)) return "null";
   return DoubleToString(value, digits);
}

string ResolveGoldSymbol()
{
   string requested = BrokerSymbolOverride;
   StringTrimLeft(requested);
   StringTrimRight(requested);
   if(requested != "")
   {
      if(SymbolSelect(requested, true) && SymbolInfoInteger(requested, SYMBOL_EXIST) > 0)
         return requested;
      return "";
   }

   if(SymbolInfoInteger(MarketSymbol, SYMBOL_EXIST) > 0)
   {
      SymbolSelect(MarketSymbol, true);
      return MarketSymbol;
   }

   string wanted = MarketSymbol;
   StringToUpper(wanted);
   int total = SymbolsTotal(false);
   for(int i = 0; i < total; i++)
   {
      string candidate = SymbolName(i, false);
      string upper = candidate;
      StringToUpper(upper);
      if(StringFind(upper, wanted, 0) == 0 && StringFind(upper, "XAUUSD", 0) == 0)
      {
         if(SymbolSelect(candidate, true)) return candidate;
      }
   }
   return "";
}

string TimeframeName(ENUM_TIMEFRAMES timeframe)
{
   if(timeframe == PERIOD_M1)  return "M1";
   if(timeframe == PERIOD_M5)  return "M5";
   if(timeframe == PERIOD_M15) return "M15";
   if(timeframe == PERIOD_H1)  return "H1";
   if(timeframe == PERIOD_H4)  return "H4";
   if(timeframe == PERIOD_D1)  return "D1";
   return "UNKNOWN";
}

string BuildCandleArray(ENUM_TIMEFRAMES timeframe, int requested, int &copied_out)
{
   copied_out = 0;
   MqlRates rates[];
   ArraySetAsSeries(rates, true);

   // Start at shift 1: the still-forming candle at shift 0 is never exported.
   int count = MathMax(2, MathMin(100, requested));
   int copied = CopyRates(g_symbol, timeframe, 1, count, rates);
   if(copied < 2) return "[]";
   copied_out = copied;

   int digits = (int)SymbolInfoInteger(g_symbol, SYMBOL_DIGITS);
   string json = "[";
   bool first = true;
   // Series arrays are newest-first. Reverse the loop for chronological order.
   for(int i = copied - 1; i >= 0; i--)
   {
      if(!first) json += ",";
      first = false;
      json += "{\"time\":" + LongToString((long)rates[i].time) + ",";
      json += "\"open\":" + JsonNumber(rates[i].open, digits) + ",";
      json += "\"high\":" + JsonNumber(rates[i].high, digits) + ",";
      json += "\"low\":" + JsonNumber(rates[i].low, digits) + ",";
      json += "\"close\":" + JsonNumber(rates[i].close, digits) + ",";
      json += "\"tickVolume\":" + LongToString((long)rates[i].tick_volume) + ",";
      json += "\"spread\":" + IntegerToString((int)rates[i].spread) + ",";
      json += "\"closed\":true}";
   }
   json += "]";
   return json;
}

string BuildCandles(int &m1, int &m5, int &m15, int &h1, int &h4, int &d1)
{
   int counts[];
   ArrayResize(counts, 6);
   ENUM_TIMEFRAMES frames[6] = {PERIOD_M1, PERIOD_M5, PERIOD_M15, PERIOD_H1, PERIOD_H4, PERIOD_D1};
   string output = "{";
   for(int i = 0; i < 6; i++)
   {
      int copied = 0;
      string rows = BuildCandleArray(frames[i], CandleLookback, copied);
      if(i > 0) output += ",";
      output += "\"" + TimeframeName(frames[i]) + "\":" + rows;
      counts[i] = copied;
   }
   output += "}";
   m1 = counts[0]; m5 = counts[1]; m15 = counts[2];
   h1 = counts[3]; h4 = counts[4]; d1 = counts[5];
   return output;
}

string BuildPayload()
{
   MqlTick tick;
   if(!SymbolInfoTick(g_symbol, tick)) return "";

   int digits = (int)SymbolInfoInteger(g_symbol, SYMBOL_DIGITS);
   double point = SymbolInfoDouble(g_symbol, SYMBOL_POINT);
   double tick_size = SymbolInfoDouble(g_symbol, SYMBOL_TRADE_TICK_SIZE);
   double tick_value = SymbolInfoDouble(g_symbol, SYMBOL_TRADE_TICK_VALUE);
   double contract_size = SymbolInfoDouble(g_symbol, SYMBOL_TRADE_CONTRACT_SIZE);
   double spread_points = (point > 0.0 ? (tick.ask - tick.bid) / point : 0.0);
   datetime server_time = TimeTradeServer();
   long quote_age = (long)(server_time - tick.time);
   bool connected = (TerminalInfoInteger(TERMINAL_CONNECTED) != 0);

   int n_m1=0, n_m5=0, n_m15=0, n_h1=0, n_h4=0, n_d1=0;
   string candles = BuildCandles(n_m1, n_m5, n_m15, n_h1, n_h4, n_d1);

   string json = "{";
   json += "\"market\":\"XAUUSD\",";
   json += "\"brokerSymbol\":\"" + JsonEscape(g_symbol) + "\",";
   json += "\"brokerServer\":\"" + JsonEscape(AccountInfoString(ACCOUNT_SERVER)) + "\",";
   json += "\"terminalTime\":" + LongToString((long)server_time) + ",";
   json += "\"quote\":{";
   json += "\"bid\":" + JsonNumber(tick.bid, digits) + ",";
   json += "\"ask\":" + JsonNumber(tick.ask, digits) + ",";
   json += "\"last\":" + JsonNumber(tick.last, digits) + ",";
   json += "\"timeMsc\":" + LongToString((long)tick.time_msc) + ",";
   json += "\"spreadPoints\":" + JsonNumber(spread_points, 2) + ",";
   json += "\"point\":" + JsonNumber(point, 10) + ",";
   json += "\"digits\":" + IntegerToString(digits) + "},";
   json += "\"specs\":{";
   json += "\"point\":" + JsonNumber(point, 10) + ",";
   json += "\"tickSize\":" + JsonNumber(tick_size, 10) + ",";
   json += "\"tickValue\":" + JsonNumber(tick_value, 10) + ",";
   json += "\"contractSize\":" + JsonNumber(contract_size, 4) + ",";
   json += "\"digits\":" + IntegerToString(digits) + ",";
   json += "\"stopsLevel\":" + IntegerToString((int)SymbolInfoInteger(g_symbol, SYMBOL_TRADE_STOPS_LEVEL)) + "},";
   json += "\"candles\":" + candles + ",";
   json += "\"health\":{";
   json += "\"terminalConnected\":" + (connected ? "true" : "false") + ",";
   json += "\"quoteAgeSeconds\":" + LongToString(quote_age) + ",";
   json += "\"quoteFresh\":" + ((quote_age >= 0 && quote_age <= MaxQuoteAgeSeconds) ? "true" : "false") + ",";
   json += "\"ratesReady\":{";
   json += "\"M1\":" + IntegerToString(n_m1) + ",\"M5\":" + IntegerToString(n_m5) + ",";
   json += "\"M15\":" + IntegerToString(n_m15) + ",\"H1\":" + IntegerToString(n_h1) + ",";
   json += "\"H4\":" + IntegerToString(n_h4) + ",\"D1\":" + IntegerToString(n_d1) + "}}";
   json += "}";
   return json;
}

bool PublishSnapshot()
{
   if(!TerminalInfoInteger(TERMINAL_CONNECTED))
   {
      g_last_status = "TERMINAL_DISCONNECTED";
      return false;
   }

   string body = BuildPayload();
   if(body == "")
   {
      g_last_status = "QUOTE_UNAVAILABLE";
      return false;
   }

   char data[];
   int size = StringToCharArray(body, data, 0, WHOLE_ARRAY, CP_UTF8);
   if(size > 0) ArrayResize(data, size - 1);

   char result[];
   string result_headers;
   string headers = "Content-Type: application/json\r\n";
   headers += "Accept: application/json\r\n";
   headers += "Authorization: Bearer " + FeedToken + "\r\n";
   headers += "User-Agent: GIBSONFX-Academy-MT5-Feed/1.0\r\n";

   ResetLastError();
   g_last_http_code = WebRequest("POST", IngestURL, headers, HTTPTimeoutMs,
                                 data, ArraySize(data), result, result_headers);
   if(g_last_http_code < 0)
   {
      int error_code = GetLastError();
      g_last_status = "WEBREQUEST_ERROR_" + IntegerToString(error_code);
      Print("[GIBSONFX FEED] WebRequest failed: ", error_code,
            ". Add the API origin to MT5 Tools > Options > Expert Advisors > allowed WebRequest URLs.");
      return false;
   }

   string response = CharArrayToString(result, 0, -1, CP_UTF8);
   if(g_last_http_code < 200 || g_last_http_code >= 300)
   {
      g_last_status = "HTTP_ERROR_" + IntegerToString(g_last_http_code);
      Print("[GIBSONFX FEED] API rejected snapshot. HTTP=", g_last_http_code, " response=", response);
      return false;
   }

   g_last_status = "FEED_POSTED";
   return true;
}

int OnInit()
{
   string url = IngestURL;
   StringToUpper(url);
   if(StringFind(url, "HTTPS://", 0) != 0)
   {
      Print("[GIBSONFX FEED] HTTPS IngestURL is required.");
      return INIT_PARAMETERS_INCORRECT;
   }
   if(StringLen(FeedToken) < 32)
   {
      Print("[GIBSONFX FEED] FeedToken is missing or invalid. Generate a GibsonFX Academy feed token first.");
      return INIT_PARAMETERS_INCORRECT;
   }
   g_symbol = ResolveGoldSymbol();
   if(g_symbol == "")
   {
      Print("[GIBSONFX FEED] XAUUSD symbol not found. Set BrokerSymbolOverride to the exact broker symbol.");
      return INIT_FAILED;
   }

   EventSetMillisecondTimer(MathMax(1000, PublishIntervalMs));
   Print("[GIBSONFX FEED] READ-ONLY feed started | market=XAUUSD | brokerSymbol=", g_symbol,
         " | timeframes=M1,M5,M15,H1,H4,D1 | no trade execution functions.");
   return INIT_SUCCEEDED;
}

void OnDeinit(const int reason)
{
   EventKillTimer();
   Print("[GIBSONFX FEED] Stopped | reason=", reason, " | lastStatus=", g_last_status,
         " | lastHTTP=", g_last_http_code);
}

void OnTimer()
{
   ulong now = GetTickCount64();
   if(now - g_last_publish_ms < (ulong)MathMax(1000, PublishIntervalMs)) return;
   g_last_publish_ms = now;
   PublishSnapshot();
}

void OnTick()
{
   // Intentionally empty. Data publication is timer-driven and read-only.
}
