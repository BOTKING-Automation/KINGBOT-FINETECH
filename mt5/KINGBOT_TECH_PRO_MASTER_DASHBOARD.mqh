//+------------------------------------------------------------------+
//| KINGBOT TECH PRO - Master EA Dashboard                           |
//| Reusable MT5 visual module. Display only: no order functions.     |
//+------------------------------------------------------------------+
#ifndef KINGBOT_TECH_PRO_MASTER_DASHBOARD_MQH
#define KINGBOT_TECH_PRO_MASTER_DASHBOARD_MQH

#define KB_DASH_PREFIX "KBTP_DASH_"
#define KB_DASH_PAUSE_BUTTON "KBTP_DASH_PAUSE"

struct KB_DashboardData
{
   string symbol;
   string accountMode;
   string accountCurrency;
   string marketRegime;
   string h4Bias;
   string m15Setup;
   string m5Trigger;
   string signalSide;
   string consensus;
   string llmStatus;
   string feedStatus;
   string brokerStatus;
   string lastEvent;

   double balance;
   double equity;
   double freeMargin;
   double floatingPL;
   double riskPercent;
   double plannedRR;
   double spreadPoints;
   double quoteAgeMs;
   double dailyDrawdownPercent;

   int openPositions;

   bool engineEnabled;
   bool brokerConnected;
   bool dataReady;
   bool quoteFresh;
   bool councilApproved;
   bool riskApproved;
   bool stopsValid;
};

int  g_kb_dash_x = 14;
int  g_kb_dash_y = 22;
bool g_kb_dash_paused = true;

color KB_DASH_BG       = C'8,12,18';
color KB_DASH_PANEL    = C'15,21,29';
color KB_DASH_CARD     = C'20,28,38';
color KB_DASH_BORDER   = C'43,57,72';
color KB_DASH_GOLD     = C'220,183,94';
color KB_DASH_CYAN     = C'65,215,245';
color KB_DASH_GREEN    = C'65,205,145';
color KB_DASH_RED      = C'245,92,105';
color KB_DASH_AMBER    = C'237,174,75';
color KB_DASH_WHITE    = C'232,238,245';
color KB_DASH_MUTED    = C'133,151,169';

string KB_DashName(const string suffix)
{
   return KB_DASH_PREFIX + suffix;
}

string KB_DashText(string value,const string fallback="—")
{
   StringTrimLeft(value);
   StringTrimRight(value);
   if(value=="")
      return fallback;
   return value;
}

string KB_DashUpper(string value)
{
   StringToUpper(value);
   return value;
}

string KB_DashMoney(const double value,const string currency)
{
   return DoubleToString(value,2) + " " + KB_DashText(currency,"USD");
}

color KB_DashStateColor(const bool ok)
{
   return ok ? KB_DASH_GREEN : KB_DASH_RED;
}

string KB_DashStateText(const bool ok)
{
   return ok ? "PASS" : "BLOCK";
}

void KB_DashRect(const string suffix,const int x,const int y,
                 const int width,const int height,
                 const color background,const color border)
{
   string name=KB_DashName(suffix);
   if(ObjectFind(0,name)<0)
      ObjectCreate(0,name,OBJ_RECTANGLE_LABEL,0,0,0);

   ObjectSetInteger(0,name,OBJPROP_CORNER,CORNER_LEFT_UPPER);
   ObjectSetInteger(0,name,OBJPROP_XDISTANCE,x);
   ObjectSetInteger(0,name,OBJPROP_YDISTANCE,y);
   ObjectSetInteger(0,name,OBJPROP_XSIZE,width);
   ObjectSetInteger(0,name,OBJPROP_YSIZE,height);
   ObjectSetInteger(0,name,OBJPROP_BGCOLOR,background);
   ObjectSetInteger(0,name,OBJPROP_COLOR,border);
   ObjectSetInteger(0,name,OBJPROP_BORDER_TYPE,BORDER_FLAT);
   ObjectSetInteger(0,name,OBJPROP_BACK,false);
   ObjectSetInteger(0,name,OBJPROP_HIDDEN,true);
   ObjectSetInteger(0,name,OBJPROP_SELECTABLE,false);
}

void KB_DashLabel(const string suffix,const string value,
                  const int x,const int y,const int fontSize,
                  const color textColor,const string font="Arial")
{
   string name=KB_DashName(suffix);
   if(ObjectFind(0,name)<0)
      ObjectCreate(0,name,OBJ_LABEL,0,0,0);

   ObjectSetInteger(0,name,OBJPROP_CORNER,CORNER_LEFT_UPPER);
   ObjectSetInteger(0,name,OBJPROP_ANCHOR,ANCHOR_LEFT_UPPER);
   ObjectSetInteger(0,name,OBJPROP_XDISTANCE,x);
   ObjectSetInteger(0,name,OBJPROP_YDISTANCE,y);
   ObjectSetInteger(0,name,OBJPROP_FONTSIZE,fontSize);
   ObjectSetInteger(0,name,OBJPROP_COLOR,textColor);
   ObjectSetInteger(0,name,OBJPROP_HIDDEN,true);
   ObjectSetInteger(0,name,OBJPROP_SELECTABLE,false);
   ObjectSetString(0,name,OBJPROP_FONT,font);
   ObjectSetString(0,name,OBJPROP_TEXT,value);
}

void KB_DashButton(const string value,const int x,const int y,
                   const int width,const int height)
{
   if(ObjectFind(0,KB_DASH_PAUSE_BUTTON)<0)
      ObjectCreate(0,KB_DASH_PAUSE_BUTTON,OBJ_BUTTON,0,0,0);

   ObjectSetInteger(0,KB_DASH_PAUSE_BUTTON,OBJPROP_CORNER,CORNER_LEFT_UPPER);
   ObjectSetInteger(0,KB_DASH_PAUSE_BUTTON,OBJPROP_XDISTANCE,x);
   ObjectSetInteger(0,KB_DASH_PAUSE_BUTTON,OBJPROP_YDISTANCE,y);
   ObjectSetInteger(0,KB_DASH_PAUSE_BUTTON,OBJPROP_XSIZE,width);
   ObjectSetInteger(0,KB_DASH_PAUSE_BUTTON,OBJPROP_YSIZE,height);
   ObjectSetInteger(0,KB_DASH_PAUSE_BUTTON,OBJPROP_COLOR,KB_DASH_WHITE);
   ObjectSetInteger(0,KB_DASH_PAUSE_BUTTON,OBJPROP_BGCOLOR,KB_DASH_CARD);
   ObjectSetInteger(0,KB_DASH_PAUSE_BUTTON,OBJPROP_BORDER_COLOR,KB_DASH_GOLD);
   ObjectSetInteger(0,KB_DASH_PAUSE_BUTTON,OBJPROP_FONTSIZE,8);
   ObjectSetInteger(0,KB_DASH_PAUSE_BUTTON,OBJPROP_HIDDEN,true);
   ObjectSetInteger(0,KB_DASH_PAUSE_BUTTON,OBJPROP_SELECTABLE,true);
   ObjectSetInteger(0,KB_DASH_PAUSE_BUTTON,OBJPROP_STATE,false);
   ObjectSetString(0,KB_DASH_PAUSE_BUTTON,OBJPROP_FONT,"Arial");
   ObjectSetString(0,KB_DASH_PAUSE_BUTTON,OBJPROP_TEXT,value);
}

void KB_DashboardInit(const int x=14,const int y=22)
{
   g_kb_dash_x=x;
   g_kb_dash_y=y;
   g_kb_dash_paused=true;
   ChartSetInteger(0,CHART_EVENT_OBJECT_CLICK,true);

   int px=g_kb_dash_x;
   int py=g_kb_dash_y;

   KB_DashRect("FRAME",px,py,306,622,KB_DASH_BG,KB_DASH_GOLD);
   KB_DashRect("TOP_ACCENT",px,py,306,3,KB_DASH_GOLD,KB_DASH_GOLD);
   KB_DashLabel("BRAND","KINGBOT",px+14,py+12,15,KB_DASH_GOLD,"Arial Black");
   KB_DashLabel("PRODUCT","TECH PRO  /  MASTER TERMINAL",px+15,py+34,8,KB_DASH_MUTED);
   KB_DashRect("MODE_BADGE",px+190,py+12,102,25,KB_DASH_CARD,KB_DASH_BORDER);
   KB_DashLabel("MODE","DEMO  |  LIVE LOCKED",px+198,py+19,7,KB_DASH_CYAN,"Arial Bold");

   KB_DashRect("ACCOUNT_CARD",px+10,py+61,286,76,KB_DASH_PANEL,KB_DASH_BORDER);
   KB_DashLabel("ACCOUNT_TITLE","ACCOUNT OVERVIEW",px+20,py+70,8,KB_DASH_MUTED,"Arial Bold");
   KB_DashLabel("BALANCE_CAP","BALANCE",px+20,py+91,7,KB_DASH_MUTED);
   KB_DashLabel("EQUITY_CAP","EQUITY",px+164,py+91,7,KB_DASH_MUTED);
   KB_DashLabel("BALANCE","—",px+20,py+106,11,KB_DASH_WHITE,"Arial Bold");
   KB_DashLabel("EQUITY","—",px+164,py+106,11,KB_DASH_WHITE,"Arial Bold");
   KB_DashLabel("FREE_MARGIN","FREE MARGIN: —",px+20,py+123,7,KB_DASH_MUTED);
   KB_DashLabel("FLOATING","FLOAT P/L: —",px+164,py+123,7,KB_DASH_MUTED);

   KB_DashRect("MARKET_CARD",px+10,py+145,286,68,KB_DASH_PANEL,KB_DASH_BORDER);
   KB_DashLabel("MARKET_TITLE","PRIORITY MARKET",px+20,py+153,8,KB_DASH_MUTED,"Arial Bold");
   KB_DashLabel("SYMBOL","XAUUSD",px+20,py+171,12,KB_DASH_GOLD,"Arial Bold");
   KB_DashLabel("REGIME","REGIME: WAITING FOR DATA",px+112,py+173,8,KB_DASH_WHITE);
   KB_DashLabel("SPREAD","SPREAD: —",px+20,py+194,8,KB_DASH_MUTED);
   KB_DashLabel("QUOTE_AGE","QUOTE AGE: —",px+155,py+194,8,KB_DASH_MUTED);

   KB_DashRect("MTF_CARD",px+10,py+221,286,70,KB_DASH_PANEL,KB_DASH_BORDER);
   KB_DashLabel("MTF_TITLE","CORTEX  /  MULTI-TIMEFRAME",px+20,py+229,8,KB_DASH_MUTED,"Arial Bold");
   KB_DashLabel("H4","4H  |  WAIT",px+20,py+250,9,KB_DASH_WHITE,"Arial Bold");
   KB_DashLabel("M15","15M | WAIT",px+112,py+250,9,KB_DASH_WHITE,"Arial Bold");
   KB_DashLabel("M5","5M  |  WAIT",px+208,py+250,9,KB_DASH_WHITE,"Arial Bold");
   KB_DashLabel("SIGNAL","SIGNAL: NONE",px+20,py+272,8,KB_DASH_MUTED);

   KB_DashRect("CONSENSUS_CARD",px+10,py+299,286,72,KB_DASH_PANEL,KB_DASH_BORDER);
   KB_DashLabel("CONSENSUS_TITLE","STRATEGY COUNCIL  /  CONSENSUS",px+20,py+307,8,KB_DASH_MUTED,"Arial Bold");
   KB_DashLabel("CONSENSUS","WAITING FOR ENGINE",px+20,py+327,10,KB_DASH_AMBER,"Arial Bold");
   KB_DashLabel("LLM","LOCAL LLM: NOT CONNECTED",px+20,py+350,8,KB_DASH_MUTED);

   KB_DashRect("RISK_CARD",px+10,py+379,286,67,KB_DASH_PANEL,KB_DASH_BORDER);
   KB_DashLabel("RISK_TITLE","RISK GOVERNOR",px+20,py+387,8,KB_DASH_MUTED,"Arial Bold");
   KB_DashLabel("RISK","RISK / TRADE: —",px+20,py+408,9,KB_DASH_WHITE);
   KB_DashLabel("RR","PLANNED R:R: —",px+156,py+408,9,KB_DASH_WHITE);
   KB_DashLabel("DRAWDOWN","DAILY DD: —",px+20,py+429,8,KB_DASH_MUTED);
   KB_DashLabel("POSITIONS","OPEN POSITIONS: 0",px+156,py+429,8,KB_DASH_MUTED);

   KB_DashRect("GATES_CARD",px+10,py+454,286,91,KB_DASH_PANEL,KB_DASH_BORDER);
   KB_DashLabel("GATES_TITLE","SAFETY & DATA GATES",px+20,py+462,8,KB_DASH_MUTED,"Arial Bold");
   KB_DashLabel("GATE_DATA","DATA  ·  BLOCK",px+20,py+484,8,KB_DASH_RED);
   KB_DashLabel("GATE_QUOTE","QUOTE · BLOCK",px+158,py+484,8,KB_DASH_RED);
   KB_DashLabel("GATE_COUNCIL","COUNCIL · BLOCK",px+20,py+503,8,KB_DASH_RED);
   KB_DashLabel("GATE_RISK","RISK · BLOCK",px+158,py+503,8,KB_DASH_RED);
   KB_DashLabel("GATE_STOPS","SL/TP · BLOCK",px+20,py+522,8,KB_DASH_RED);
   KB_DashLabel("GATE_BROKER","BROKER · BLOCK",px+158,py+522,8,KB_DASH_RED);

   KB_DashRect("FOOTER",px+10,py+553,286,58,KB_DASH_PANEL,KB_DASH_BORDER);
   KB_DashButton("RESUME ENGINE",px+20,py+564,112,27);
   KB_DashLabel("AUTHORITY","ENGINE: OFF / NOT ARMED",px+143,py+566,7,KB_DASH_CYAN,"Arial Bold");
   KB_DashLabel("LAST_EVENT","LAST EVENT: —",px+143,py+581,7,KB_DASH_MUTED);
   ChartRedraw(0);
}

void KB_DashboardRefresh(const KB_DashboardData &d)
{
   int px=g_kb_dash_x;
   int py=g_kb_dash_y;
   string currency=KB_DashText(d.accountCurrency,"USD");
   string accountMode=KB_DashUpper(KB_DashText(d.accountMode,"DEMO"));

   KB_DashLabel("MODE",accountMode+"  |  LIVE LOCKED",
                px+198,py+19,7,KB_DASH_CYAN,"Arial Bold");
   KB_DashLabel("BALANCE",KB_DashMoney(d.balance,currency),px+20,py+106,11,KB_DASH_WHITE,"Arial Bold");
   KB_DashLabel("EQUITY",KB_DashMoney(d.equity,currency),px+164,py+106,11,KB_DASH_WHITE,"Arial Bold");
   KB_DashLabel("FREE_MARGIN","FREE: "+KB_DashMoney(d.freeMargin,currency),
                px+20,py+123,7,KB_DASH_MUTED);
   KB_DashLabel("FLOATING","FLOAT: "+KB_DashMoney(d.floatingPL,currency),
                px+164,py+123,7,(d.floatingPL>=0.0?KB_DASH_GREEN:KB_DASH_RED));

   KB_DashLabel("SYMBOL",KB_DashText(d.symbol,"XAUUSD"),px+20,py+171,12,KB_DASH_GOLD,"Arial Bold");
   KB_DashLabel("REGIME","REGIME: "+KB_DashText(d.marketRegime,"WAIT"),
                px+112,py+173,8,KB_DASH_WHITE);
   KB_DashLabel("SPREAD","SPREAD: "+DoubleToString(d.spreadPoints,1)+" pts",
                px+20,py+194,8,KB_DASH_MUTED);
   KB_DashLabel("QUOTE_AGE","QUOTE AGE: "+DoubleToString(d.quoteAgeMs,0)+" ms",
                px+155,py+194,8,KB_DASH_MUTED);

   KB_DashLabel("H4","4H  |  "+KB_DashText(d.h4Bias,"WAIT"),
                px+20,py+250,9,KB_DASH_WHITE,"Arial Bold");
   KB_DashLabel("M15","15M |  "+KB_DashText(d.m15Setup,"WAIT"),
                px+112,py+250,9,KB_DASH_WHITE,"Arial Bold");
   KB_DashLabel("M5","5M  |  "+KB_DashText(d.m5Trigger,"WAIT"),
                px+208,py+250,9,KB_DASH_WHITE,"Arial Bold");
   KB_DashLabel("SIGNAL","SIGNAL: "+KB_DashText(d.signalSide,"NONE"),
                px+20,py+272,8,KB_DASH_MUTED);

   KB_DashLabel("CONSENSUS",KB_DashText(d.consensus,"WAITING FOR ENGINE"),
                px+20,py+327,10,(d.councilApproved?KB_DASH_GREEN:KB_DASH_AMBER),"Arial Bold");
   KB_DashLabel("LLM","LOCAL LLM: "+KB_DashText(d.llmStatus,"NOT CONNECTED"),
                px+20,py+350,8,KB_DASH_MUTED);

   KB_DashLabel("RISK","RISK / TRADE: "+DoubleToString(d.riskPercent,2)+"%",
                px+20,py+408,9,KB_DASH_WHITE);
   KB_DashLabel("RR","PLANNED R:R: 1:"+DoubleToString(d.plannedRR,2),
                px+156,py+408,9,KB_DASH_WHITE);
   KB_DashLabel("DRAWDOWN","DAILY DD: "+DoubleToString(d.dailyDrawdownPercent,2)+"%",
                px+20,py+429,8,KB_DASH_MUTED);
   KB_DashLabel("POSITIONS","OPEN POSITIONS: "+IntegerToString(d.openPositions),
                px+156,py+429,8,KB_DASH_MUTED);

   KB_DashLabel("GATE_DATA","DATA  ·  "+KB_DashStateText(d.dataReady),
                px+20,py+484,8,KB_DashStateColor(d.dataReady));
   KB_DashLabel("GATE_QUOTE","QUOTE · "+KB_DashStateText(d.quoteFresh),
                px+158,py+484,8,KB_DashStateColor(d.quoteFresh));
   KB_DashLabel("GATE_COUNCIL","COUNCIL · "+KB_DashStateText(d.councilApproved),
                px+20,py+503,8,KB_DashStateColor(d.councilApproved));
   KB_DashLabel("GATE_RISK","RISK · "+KB_DashStateText(d.riskApproved),
                px+158,py+503,8,KB_DashStateColor(d.riskApproved));
   KB_DashLabel("GATE_STOPS","SL/TP · "+KB_DashStateText(d.stopsValid),
                px+20,py+522,8,KB_DashStateColor(d.stopsValid));
   KB_DashLabel("GATE_BROKER","BROKER · "+KB_DashStateText(d.brokerConnected),
                px+158,py+522,8,KB_DashStateColor(d.brokerConnected));

   string engine=(d.engineEnabled && !g_kb_dash_paused)?"ENGINE: ACTIVE":"ENGINE: PAUSED/OFF";
   KB_DashLabel("AUTHORITY",engine+"  |  "+KB_DashText(d.brokerStatus,"STATUS UNKNOWN"),
                px+143,py+566,7,(d.engineEnabled && !g_kb_dash_paused)?KB_DASH_GREEN:KB_DASH_AMBER,"Arial Bold");
   KB_DashLabel("LAST_EVENT","LAST EVENT: "+KB_DashText(d.lastEvent,"—"),
                px+143,py+581,7,KB_DASH_MUTED);

   ObjectSetString(0,KB_DASH_PAUSE_BUTTON,OBJPROP_TEXT,
                   g_kb_dash_paused?"RESUME ENGINE":"PAUSE ENGINE");
   ChartRedraw(0);
}

void KB_DashboardOnChartEvent(const int id,const long &lparam,
                              const double &dparam,const string &sparam)
{
   if(id==CHARTEVENT_OBJECT_CLICK && sparam==KB_DASH_PAUSE_BUTTON)
   {
      g_kb_dash_paused=!g_kb_dash_paused;
      ObjectSetInteger(0,KB_DASH_PAUSE_BUTTON,OBJPROP_STATE,false);
      ObjectSetString(0,KB_DASH_PAUSE_BUTTON,OBJPROP_TEXT,
                      g_kb_dash_paused?"RESUME ENGINE":"PAUSE ENGINE");
      ChartRedraw(0);
   }
}

bool KB_DashboardIsPaused()
{
   return g_kb_dash_paused;
}

void KB_DashboardSetPaused(const bool paused)
{
   g_kb_dash_paused=paused;
   if(ObjectFind(0,KB_DASH_PAUSE_BUTTON)>=0)
   {
      ObjectSetInteger(0,KB_DASH_PAUSE_BUTTON,OBJPROP_STATE,false);
      ObjectSetString(0,KB_DASH_PAUSE_BUTTON,OBJPROP_TEXT,
                      g_kb_dash_paused?"RESUME ENGINE":"PAUSE ENGINE");
      ChartRedraw(0);
   }
}

void KB_DashboardDeinit()
{
   ObjectsDeleteAll(0,KB_DASH_PREFIX);
   if(ObjectFind(0,KB_DASH_PAUSE_BUTTON)>=0)
      ObjectDelete(0,KB_DASH_PAUSE_BUTTON);
   ChartRedraw(0);
}

#endif // KINGBOT_TECH_PRO_MASTER_DASHBOARD_MQH
