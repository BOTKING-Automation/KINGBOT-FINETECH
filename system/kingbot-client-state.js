/* KINGBOT FINTECH — shared client state fabric
   Read-only coordination layer for product pages. Execution authority remains server-side. */
(function(window,document){
  "use strict";
  const root=window.KINGBOT_CLIENT_STATE||{};
  const state={auth:null,broker:null,account:null,subscription:null,risk:null,bot:null,market:null,events:[],updatedAt:0,loading:false};
  let activeSessionKey="";
  const resetPrivateState=()=>{state.auth=null;state.broker=null;state.account=null;state.subscription=null;state.risk=null;state.bot=null;state.market=null;state.events=[];state.loading=false;};
  const sessionKey=()=>String(window.KINGBOT_FIREBASE?.auth?.currentUser?.uid||"").trim();
  const listeners=new Set();
  const inflight=new Map();
  let bc=null;

  const apiBase=()=>{
    const from=window.KINGBOT_API?.baseUrl||window.KINGBOT_FIREBASE?.API_BASE||"";
    return String(from||"").replace(/\/$/,"");
  };
  const apiUrl=(path)=>{
    const base=apiBase();
    if(!base)throw new Error("KINGBOT_API_BASE_UNAVAILABLE");
    const value=String(path||"");
    // The configured base already ends in /api. Absolute /api/... routes
    // must be resolved from the origin to avoid a duplicated /api/api prefix.
    if(value.startsWith("/api/"))return new URL(value,new URL(base).origin).href;
    return base+(value.startsWith("/")?value:"/"+value);
  };
  const emit=(reason)=>{
    state.updatedAt=Date.now();
    const snapshot=Object.freeze({
      ...state,
      events:Object.freeze(state.events.slice()),
    });
    listeners.forEach(fn=>{try{fn(snapshot,reason)}catch(e){console.warn("[KINGBOT STATE] listener",e)}});
    try{window.dispatchEvent(new CustomEvent("kingbot:state",{detail:{state:snapshot,reason}}))}catch{}
    if(bc){
      const key=activeSessionKey||sessionKey();
      if(key)try{bc.postMessage({type:"STATE_UPDATE",sessionKey:key,reason,payload:snapshot})}catch{}
    }
  };
  const token=async(force=false)=>{
    try{
      // session.js loads Firebase lazily. Wait for its initial auth restoration
      // before making the first protected snapshot request; otherwise the first
      // request can race the onAuthStateChanged callback and receive a false 401.
      if(!window.KINGBOT_FIREBASE && window.KINGBOT_SESSION?.check){
        await window.KINGBOT_SESSION.check({force:true});
      }
      const firebase=window.KINGBOT_FIREBASE;
      if(firebase?.waitForAuthReady) await firebase.waitForAuthReady(10000);
      return firebase?.getToken?await firebase.getToken(Boolean(force)):null;
    }catch(error){
      console.warn("[KINGBOT STATE] Firebase identity is not ready:",error?.message||error);
      return null;
    }
  };
  async function request(path,opts={}){
    const key=String(opts.method||"GET")+":"+path;
    if(inflight.has(key))return inflight.get(key);
    const p=(async()=>{
      const {forceToken,...fetchOptions}=opts;
      let bearer=await token(Boolean(forceToken));
      const send=authorization=>{
        const headers=new Headers(fetchOptions.headers||{});
        headers.set("Accept","application/json");
        if(authorization)headers.set("Authorization","Bearer "+authorization);
        return fetch(apiUrl(path),{...fetchOptions,headers,cache:"no-store"});
      };
      let res=await send(bearer);
      // Recover once from an expired/stale Firebase ID token without making
      // the member refresh the page or exposing the token to the UI.
      if(res.status===401){
        const refreshed=await token(true);
        if(refreshed)res=await send(refreshed);
      }
      const data=await res.json().catch(()=>({}));
      if(!res.ok||data?.ok===false){
        throw new Error(data?.error||data?.reason||("HTTP_"+res.status+"_"+path));
      }
      return data;
    })().finally(()=>inflight.delete(key));
    inflight.set(key,p);
    return p;
  }

  const set=(key,value,reason)=>{state[key]=value;emit(reason||key);};
  async function refresh({includeMarket=false,reason="refresh"}={}){
    const keyAtStart=sessionKey();
    if(activeSessionKey && activeSessionKey!==keyAtStart)resetPrivateState();
    activeSessionKey=keyAtStart;
    if(state.loading)return;
    state.loading=true;emit("refresh:start");
    try{
      let core=null;
      try{core=await request("/api/command/snapshot",{forceToken:false});}
      catch(error){
        state.auth={ok:false,authenticated:false,error:String(error?.message||error)};
        state.broker=null;state.account=null;state.subscription=null;state.risk=null;state.runtime=null;state.botSelection=null;
        emit(reason+":guest");
        return {...state};
      }

      const keyAfter=sessionKey();
      if(keyAtStart && keyAfter!==keyAtStart){
        resetPrivateState();
        activeSessionKey=keyAfter;
        return await refresh({includeMarket,reason:reason+":session-shift"});
      }
      if(keyAfter) activeSessionKey=keyAfter;
      state.auth={ok:true,authenticated:true,user:core.user||null};
      state.broker=core.broker||null;
      state.account=core.account?{ok:true,account:core.account}:null;
      state.subscription=core.subscription?{ok:true,subscription:core.subscription}:null;
      state.risk={ok:true,executionControl:core.risk||{}};
      state.runtime={ok:true,bots:core.bots?.bots||[]};
      const selectedId=core.bots?.selectedBotId||null;
      const selectedBot=(core.bots?.bots||[]).find(x=>x.botId===selectedId)||null;
      state.botSelection={ok:true,selectedBotId:selectedId,updatedAt:core.bots?.selectedAt||null,bot:selectedBot};
      state.market={ok:true,quotes:core.marketQuotes||[],generatedAt:core.generatedAt,latencyMs:core.latencyMs};
      if(includeMarket){
        try{
          const live=await request("/api/markets/live?synthetics=true");
          state.market={...state.market,live};
        }catch{}
      }
      if(core.eventBus)state.eventBus=core.eventBus;
      emit(reason);
      return {...state};
    }finally{state.loading=false;}
  }
  function subscribe(fn){if(typeof fn!=="function")return()=>{};listeners.add(fn);fn({...state,events:state.events.slice()},"subscribe");return()=>listeners.delete(fn)}
  function addEvent(event){
    if(!event||typeof event!=="object")return;
    state.events.unshift(event);
    if(state.events.length>80)state.events.length=80;
    emit("event");
  }
  function initBroadcast(){
    if(!("BroadcastChannel" in window))return;
    try{
      bc=new BroadcastChannel("kingbot-client-state");
      bc.onmessage=async e=>{
        if(e?.data?.type==="STATE_UPDATE"&&e.data.payload){
          const current=sessionKey();
          if(!current || e.data.sessionKey!==current)return;
          const incoming=e.data.payload;
          Object.keys(state).forEach(k=>{if(Object.prototype.hasOwnProperty.call(incoming,k)&&k!=="events")state[k]=incoming[k]});
          if(Array.isArray(incoming.events))state.events=incoming.events.slice(0,80);
          emit("cross-tab");
        }
      };
    }catch{}
  }
  root.state=state;
  root.getState=()=>({...state,events:state.events.slice()});
  root.subscribe=subscribe;
  root.request=request;
  root.refresh=refresh;
  root.set=set;
  root.addEvent=addEvent;
  root.apiBase=apiBase;
  root.ready=true;
  window.KINGBOT_CLIENT_STATE=root;
  initBroadcast();
  window.addEventListener("kingbot:event",e=>addEvent(e.detail));
  window.addEventListener("kingbot:session-change",e=>{
    const next=String(e?.detail?.user?.id||sessionKey()||"").trim();
    if(next!==activeSessionKey){resetPrivateState();activeSessionKey=next;emit("session-reset");}
    refresh({reason:"session-change"});
  });
  if(document.readyState==="loading")document.addEventListener("DOMContentLoaded",()=>refresh(),{once:true}); else void refresh();
})(window,document);
