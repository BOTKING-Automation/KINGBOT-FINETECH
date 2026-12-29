import crypto from "node:crypto";
import { Router } from "express";
import { resolveFirebaseUser } from "./auth.js";
import { isAdminEmail } from "./admin-access.js";
import { appendCommercialLedger } from "./commercial-ledger.js";
import { initiateStkPush, queryStkPush, normalizeMpesaPhone, mpesaStatus, createStkReference } from "./mpesa.js";
import { validateSuccessfulMpesaCallback } from "./mpesa-callback-validation.js";
import {
  calculatePaystackAmountKes,
  getPaystackConfig,
  initializePaystackTransaction,
  paystackStatus,
  verifyPaystackTransaction,
  verifyPaystackWebhookSignature
} from "./paystack.js";

const BOT_PLANS = {
  strategic: { id:"strategic", name:"Strategic", priceUsd:350, billing:"monthly", billingOptions:[1,3], botLimit:1, selectableBots:[], bots:["strategic"], requiresBotSelection:false, public:true, features:["One dedicated engine licence","KINGBOT platform access","Account-level risk controls","Subscription and access oversight"] },
  flipper: { id:"flipper", name:"Flipper", priceUsd:550, billing:"monthly", billingOptions:[1,3], botLimit:1, selectableBots:[], bots:["flipper"], requiresBotSelection:false, public:true, features:["One dedicated engine licence","KINGBOT platform access","Account-level risk controls","Subscription and access oversight"] },
  breakout: { id:"breakout", name:"Breakout", priceUsd:700, billing:"monthly", billingOptions:[1,3], botLimit:1, selectableBots:[], bots:["breakout"], requiresBotSelection:false, public:true, features:["One dedicated engine licence","KINGBOT platform access","Account-level risk controls","Subscription and access oversight"] },
  "smc-pro": { id:"smc-pro", name:"SMC PRO", priceUsd:850, billing:"monthly", billingOptions:[1,3], botLimit:1, selectableBots:[], bots:["smc-pro"], requiresBotSelection:false, public:true, features:["One dedicated engine licence","KINGBOT platform access","Account-level risk controls","Subscription and access oversight"] },
  "ladder-flip": { id:"ladder-flip", name:"Ladder Flip V8", priceUsd:1100, billing:"monthly", billingOptions:[1,3], botLimit:1, selectableBots:[], bots:["ladder-flip"], requiresBotSelection:false, public:true, features:["One dedicated engine licence","KINGBOT platform access","Account-level risk controls","Subscription and access oversight"] }
};
const LEGACY_PLANS = {
  starter: { id:"starter", name:"Basic (legacy)", priceUsd:130, billing:"monthly", botLimit:1, selectableBots:["strategic","breakout"], bots:["strategic","breakout"], requiresBotSelection:true, public:false, features:["Legacy subscription record"] },
  pro: { id:"pro", name:"Professional (legacy)", priceUsd:465, billing:"monthly", botLimit:3, selectableBots:[], bots:["strategic","breakout","smc-pro"], requiresBotSelection:false, public:false, features:["Legacy subscription record"] },
  institutional: { id:"institutional", name:"Institutional (legacy)", priceUsd:800, billing:"monthly", botLimit:5, selectableBots:[], bots:["strategic","breakout","smc-pro","flipper","ladder-flip"], requiresBotSelection:false, public:false, features:["Legacy subscription record"] }
};
const PLANS = { ...BOT_PLANS, ...LEGACY_PLANS };
const BOT_NAMES = { strategic:"KINGBOT STRATEGIC", flipper:"KINGBOT FLIPPER", breakout:"KINGBOT BREAKOUT", "smc-pro":"KINGBOT SMC PRO", "ladder-flip":"KINGBOT LADDER FLIP V8" };
const hashToken = token => crypto.createHash("sha256").update(token).digest("hex");
const planId = value => String(value || "").trim().toLowerCase();
const mpesaCode = value => String(value || "").trim().toUpperCase().replace(/\s+/g,"");
const normalizeBotId = value => String(value || "").trim().toLowerCase();

function resolvePlanBots(plan, selectedBotId){
  if(plan?.id==="starter"){
    const selected=normalizeBotId(selectedBotId);
    return plan.selectableBots.includes(selected) ? [selected] : [];
  }
  return plan ? [...plan.bots] : [];
}

async function syncPaystackPayment(pool, reference){
  const q=await pool.query(
    "SELECT id,user_id,plan_id,amount_kes,billing_months,status,payment_method,provider_status FROM kingbot_payments WHERE provider_reference=$1 LIMIT 1",
    [String(reference||"")]
  );
  if(!q.rowCount)return null;
  const payment=q.rows[0];
  if(String(payment.payment_method||"").toUpperCase()!=="PAYSTACK")return null;
  if(String(payment.provider_status||"").toLowerCase()==="success" || String(payment.status||"").toLowerCase()==="approved"){
    return payment;
  }

  const transaction=await verifyPaystackTransaction({reference});
  const transactionStatus=String(transaction?.status||"").trim().toLowerCase();
  const metadata=typeof transaction?.metadata==="string"
    ? (()=>{try{return JSON.parse(transaction.metadata)}catch{return {}}})()
    : (transaction?.metadata||{});
  const amountMatches=Number(transaction?.amount)===Math.round(Number(payment.amount_kes)*100);
  const currencyMatches=String(transaction?.currency||"").toUpperCase()==="KES";
  const referenceMatches=String(transaction?.reference||"")===String(reference);
  const metadataMatches=
    String(metadata.kingbot_payment_id||"")===String(payment.id) &&
    String(metadata.kingbot_user_id||"")===String(payment.user_id) &&
    String(metadata.kingbot_plan_id||"")===String(payment.plan_id) &&
    Number(metadata.kingbot_billing_months)===Number(payment.billing_months);

  if(transactionStatus==="success" && !(amountMatches&&currencyMatches&&referenceMatches&&metadataMatches)){
    await pool.query(
      "UPDATE kingbot_payments SET status='failed',provider_status='mismatch',reviewer_note='Paystack transaction verification did not match the KINGBOT order.' WHERE id=$1 AND status<>'approved' AND provider_status IS DISTINCT FROM 'success'",
      [payment.id]
    );
  }else if(transactionStatus==="success"){
    const updated=await pool.query(
      "UPDATE kingbot_payments SET status=CASE WHEN status='awaiting_payment' THEN 'pending' ELSE status END,provider_status='success',provider_channel=$2,provider_paid_at=COALESCE(provider_paid_at,NOW()),reviewer_note=CASE WHEN status='awaiting_payment' THEN 'Paystack test transaction verified; awaiting administrator approval.' ELSE reviewer_note END WHERE id=$1 AND status<>'approved' AND provider_status IS DISTINCT FROM 'success' RETURNING id",
      [payment.id,String(transaction.channel||"").slice(0,40)||null]
    );
    if(updated.rowCount){
      await pool.query(
        "INSERT INTO kingbot_audit_log(user_id,event_type,metadata) VALUES($1,'PAYSTACK_TEST_PAYMENT_VERIFIED',$2::jsonb)",
        [payment.user_id,JSON.stringify({paymentId:payment.id,reference,amountKes:payment.amount_kes,channel:transaction.channel||null})]
      );
    }
  }else if(["failed","abandoned"].includes(transactionStatus)){
    await pool.query(
      "UPDATE kingbot_payments SET status='failed',provider_status=$2,reviewer_note='Paystack test checkout was not completed.' WHERE id=$1 AND status='awaiting_payment' AND provider_status IS DISTINCT FROM 'success'",
      [payment.id,transactionStatus]
    );
  }else{
    await pool.query(
      "UPDATE kingbot_payments SET provider_status=$2 WHERE id=$1 AND status='awaiting_payment' AND provider_status IS DISTINCT FROM 'success'",
      [payment.id,transactionStatus||"pending"]
    );
  }

  const latest=await pool.query(
    "SELECT id,plan_id,amount_kes,mpesa_code,status,payment_method,provider_reference,provider_status,provider_channel,provider_paid_at,reviewer_note,submitted_at FROM kingbot_payments WHERE id=$1 LIMIT 1",
    [payment.id]
  );
  return latest.rows[0]||payment;
}

export async function expireStaleSubscriptions(pool){
  if(!pool)return {expired:0};
  const expired=await pool.query("UPDATE kingbot_subscriptions SET status='expired' WHERE status='active' AND expires_at IS NOT NULL AND expires_at<=NOW() RETURNING id,user_id,plan_id,expires_at");
  if(expired.rowCount){
    const ids=expired.rows.map(row=>row.id);
    await pool.query("UPDATE kingbot_bot_entitlements SET active=FALSE WHERE subscription_id=ANY($1::uuid[])",[ids]);
    for(const row of expired.rows){
      await pool.query("INSERT INTO kingbot_audit_log(user_id,event_type,metadata) VALUES($1,'SUBSCRIPTION_EXPIRED',$2::jsonb)",[row.user_id,JSON.stringify({subscriptionId:row.id,planId:row.plan_id,expiredAt:row.expires_at})]);
    }
  }
  return {expired:expired.rowCount};
}

async function currentUser(pool, req) {
  return resolveFirebaseUser(pool, req);
}
export async function requireUser(pool, req, res) {
  const u = await currentUser(pool,req);
  if (!u) { res.status(401).json({ok:false,error:"Authentication required."}); return null; }
  if (!u.email_verified) { res.status(403).json({ok:false,error:"Email verification is required."}); return null; }
  if (u.admin_blocked) { res.status(403).json({ok:false,error:"This account has been disabled by KINGBOT administration."}); return null; }
  return u;
}
export async function requireRecentAuth(pool, req, res, maxAgeSeconds=600) {
  // Sensitive credential changes require a recent, non-revoked Firebase identity.
  const u=await resolveFirebaseUser(pool,req,{checkRevoked:true});
  if(!u){
    res.status(401).json({ok:false,error:"AUTHENTICATION_REQUIRED",message:"Sign in again before changing live-trading authorization."});
    return null;
  }
  if(!u.email_verified){
    res.status(403).json({ok:false,error:"EMAIL_VERIFICATION_REQUIRED"});
    return null;
  }
  if(u.admin_blocked){
    res.status(403).json({ok:false,error:"ACCOUNT_DISABLED"});
    return null;
  }
  const authTime=Number(u.firebaseAuthTime||0);
  const ageSeconds=Math.floor(Date.now()/1000)-authTime;
  if(!Number.isFinite(authTime)||authTime<=0||ageSeconds<0||ageSeconds>maxAgeSeconds){
    res.status(401).json({ok:false,error:"RECENT_AUTH_REQUIRED",message:"A fresh sign-in is required before changing live-trading authorization."});
    return null;
  }
  return u;
}
async function requireAdmin(pool, req, res) {
  const u = await requireUser(pool,req,res); if (!u) return null;
  if (!isAdminEmail(u.email)) { res.status(403).json({ok:false,error:"Administrator access required."}); return null; }
  return u;
}
export function createSubscriptionRouter({pool,broker}) {
  const router = Router();

  router.get("/plans",(_req,res)=>res.json({ok:true,plans:Object.values(PLANS).filter(p=>p.public!==false).map(p=>({...p,billingOptions:[{months:1,discountPercent:0,totalUsd:p.priceUsd},{months:3,discountPercent:30,totalUsd:Number((p.priceUsd*2.1).toFixed(2))}],selectableBotDetails:[]})),mpesaReceiver:process.env.MPESA_RECEIVER_PHONE||"0748275015",mpesaStatus:mpesaStatus(),paystackStatus:paystackStatus()}));

  router.get("/me",async(req,res)=>{
    const u=await requireUser(pool,req,res); if(!u)return;
    try {
      await expireStaleSubscriptions(pool);
      const s=await pool.query("SELECT id,plan_id,status,started_at,expires_at,approved_at FROM kingbot_subscriptions WHERE user_id=$1 AND status='active' AND expires_at>NOW() ORDER BY expires_at DESC LIMIT 1",[u.id]);
      const e=await pool.query("SELECT e.bot_id FROM kingbot_bot_entitlements e JOIN kingbot_subscriptions s ON s.id=e.subscription_id WHERE e.user_id=$1 AND e.active=TRUE AND s.status='active' AND s.expires_at>NOW() ORDER BY e.bot_id",[u.id]);
      const p=await pool.query("SELECT id,plan_id,status,payment_method,mpesa_code,provider_reference,provider_status,provider_channel,provider_paid_at,mpesa_receipt,amount_kes,payer_phone,payer_name,stk_status,stk_result_code,stk_result_desc,submitted_at,reviewed_at,reviewer_note,selected_bot_id,billing_months FROM kingbot_payments WHERE user_id=$1 ORDER BY submitted_at DESC LIMIT 20",[u.id]);
      res.json({
        ok:true,
        isAdmin:isAdminEmail(u.email),
        subscription:s.rows[0]||null,
        entitlements:e.rows.map(x=>({botId:x.bot_id,botName:BOT_NAMES[x.bot_id]||x.bot_id})),
        payments:p.rows,
        latestPayment:p.rows[0]||null,
        accessState:p.rows[0]?.status==="approved" ? "approved" : p.rows[0]?.status==="rejected" ? "denied" : p.rows[0]?.status==="pending" ? "waiting" : (s.rows[0] ? "approved" : "waiting")
      });
    } catch(err){console.error("[KINGBOT BILLING]",err?.message||err);res.status(500).json({ok:false,error:"Subscription service unavailable."});}
  });

  router.post("/payments",async(req,res)=>{
    const u=await requireUser(pool,req,res); if(!u)return;
    const p=planId(req.body?.planId), code=mpesaCode(req.body?.mpesaCode), amount=Number(req.body?.amountKes), phone=String(req.body?.payerPhone||"").trim(), payerName=String(req.body?.payerName||"").trim().replace(/\s+/g," "), selectedBot=normalizeBotId(req.body?.selectedBotId), billingMonths=Number(req.body?.billingMonths||1);
    if(!PLANS[p]||PLANS[p].public===false)return res.status(400).json({ok:false,error:"Invalid subscription plan."});
    if(![1,3].includes(billingMonths))return res.status(400).json({ok:false,error:"Choose a one-month or three-month billing term."});
    if(PLANS[p].requiresBotSelection && !PLANS[p].selectableBots.includes(selectedBot))return res.status(400).json({ok:false,error:"Basic requires selecting either Strategic or Breakout."});
    if(!PLANS[p].requiresBotSelection && selectedBot && !PLANS[p].bots.includes(selectedBot))return res.status(400).json({ok:false,error:"The selected bot is not included in this plan."});
    if(!/^[A-Z0-9]{6,30}$/.test(code))return res.status(400).json({ok:false,error:"Enter a valid M-Pesa transaction code."});
    if(!Number.isFinite(amount)||amount<=0||amount>100000000)return res.status(400).json({ok:false,error:"Enter the exact amount paid in KES."});
    if(!phone||!/^\+?[0-9]{9,15}$/.test(phone.replace(/[\s-]/g,"")))return res.status(400).json({ok:false,error:"Enter the M-Pesa phone number used for payment."});
    if(!payerName||payerName.length<2)return res.status(400).json({ok:false,error:"Enter the M-Pesa account name used for payment."});
    if(payerName.length>120)return res.status(400).json({ok:false,error:"M-Pesa account name is too long."});
    try {
      const d=await pool.query("SELECT id,status FROM kingbot_payments WHERE mpesa_code=$1",[code]);
      if(d.rowCount){
        const state=String(d.rows[0].status||"submitted").toLowerCase();
        const message=state==="approved"
          ? "FAILED: This M-Pesa transaction code has already been verified and cannot be reused."
          : "FAILED: This M-Pesa transaction code has already been submitted and cannot be reused.";
        return res.status(409).json({ok:false,code:"MPESA_CODE_REUSED",error:message});
      }
      const q=await pool.query("INSERT INTO kingbot_payments(user_id,plan_id,amount_kes,mpesa_code,payer_phone,payer_name,selected_bot_id,billing_months,status) VALUES($1,$2,$3,$4,$5,$6,$7,$8,'pending') RETURNING id,plan_id,amount_kes,mpesa_code,payer_phone,payer_name,billing_months,status,submitted_at",[u.id,p,amount,code,phone,payerName,selectedBot||null,billingMonths]);
      await pool.query("INSERT INTO kingbot_audit_log(user_id,event_type,metadata) VALUES($1,'PAYMENT_SUBMITTED',$2::jsonb)",[u.id,JSON.stringify({paymentId:q.rows[0].id,planId:p,mpesaCode:code,selectedBotId:selectedBot||null,billingMonths})]);
      res.status(201).json({ok:true,payment:q.rows[0],message:"Payment submitted for manual verification. Access remains locked until an administrator approves it."});
    } catch(err){
      if(err?.code==="23505" && String(err?.constraint||"").toLowerCase().includes("mpesa")){
        return res.status(409).json({
          ok:false,
          code:"MPESA_CODE_REUSED",
          error:"FAILED: This M-Pesa transaction code has already been used and cannot be reused."
        });
      }
      console.error("[KINGBOT BILLING]",err?.message||err);
      res.status(500).json({ok:false,error:"Payment submission failed."});
    }
  });

  router.post("/payments/stk-push",async(req,res)=>{
    const u=await requireUser(pool,req,res); if(!u)return;
    const p=planId(req.body?.planId);
    const amount=Number(req.body?.amountKes);
    const phone=String(req.body?.payerPhone||"").trim();
    const payerName=String(req.body?.payerName||"").trim().replace(/\s+/g," ");
    const selectedBot=normalizeBotId(req.body?.selectedBotId);
    const billingMonths=Number(req.body?.billingMonths||1);
    if(!PLANS[p]||PLANS[p].public===false)return res.status(400).json({ok:false,error:"Invalid subscription plan."});
    if(![1,3].includes(billingMonths))return res.status(400).json({ok:false,error:"Choose a one-month or three-month billing term."});
    if(PLANS[p].requiresBotSelection && !PLANS[p].selectableBots.includes(selectedBot))return res.status(400).json({ok:false,error:"Basic requires selecting either Strategic or Breakout."});
    if(!PLANS[p].requiresBotSelection && selectedBot && !PLANS[p].bots.includes(selectedBot))return res.status(400).json({ok:false,error:"The selected bot is not included in this plan."});
    if(!Number.isFinite(amount)||amount<=0||amount>100000000)return res.status(400).json({ok:false,error:"Enter the exact amount to charge in KES."});
    if(!normalizeMpesaPhone(phone))return res.status(400).json({ok:false,error:"Enter a valid Kenyan M-Pesa phone number."});
    if(!payerName||payerName.length<2)return res.status(400).json({ok:false,error:"Enter the M-Pesa account name used for payment."});
    if(payerName.length>120)return res.status(400).json({ok:false,error:"M-Pesa account name is too long."});
    if(!mpesaStatus().configured)return res.status(503).json({ok:false,error:"MPESA_STK_NOT_CONFIGURED",message:"M-Pesa STK Push is not configured on the payment server yet."});

    const client=await pool.connect();
    let paymentId="";
    try{
      await client.query("BEGIN");
      const placeholder=createStkReference(u.id);
      const q=await client.query(
        "INSERT INTO kingbot_payments(user_id,plan_id,amount_kes,mpesa_code,payer_phone,payer_name,selected_bot_id,billing_months,status,payment_method,stk_status) VALUES($1,$2,$3,$4,$5,$6,$7,$8,'pending','STK_PUSH','INITIATING') RETURNING id,plan_id,amount_kes,payer_phone,payer_name,billing_months,status,payment_method,stk_status,submitted_at",
        [u.id,p,Math.floor(amount),placeholder,normalizeMpesaPhone(phone),payerName,selectedBot||null,billingMonths]
      );
      paymentId=String(q.rows[0].id);
      await client.query("COMMIT");

      let stk;
      try{
        stk=await initiateStkPush({
          amount:Math.floor(amount),
          phone,
          accountReference:"KB"+paymentId.replace(/[^A-Za-z0-9]/g,"").slice(0,10),
          transactionDesc:"KINGBOT "+p.toUpperCase()+" "+billingMonths+"M"
        });
      }catch(error){
        await pool.query(
          "UPDATE kingbot_payments SET status='failed',stk_status='FAILED',stk_result_desc=$2,reviewed_at=NOW(),reviewer_note='STK initiation failed' WHERE id=$1",
          [paymentId,String(error?.message||"STK initiation failed").slice(0,500)]
        );
        throw error;
      }

      if(String(stk.responseCode)!=="0"||!stk.checkoutRequestId){
        const message=String(stk.responseDescription||"M-Pesa did not accept the STK Push request.").slice(0,500);
        await pool.query(
          "UPDATE kingbot_payments SET status='failed',stk_status='FAILED',stk_result_code=$2,stk_result_desc=$3,reviewed_at=NOW(),reviewer_note='STK request rejected' WHERE id=$1",
          [paymentId,stk.responseCode||null,message]
        );
        return res.status(502).json({ok:false,error:"MPESA_STK_REJECTED",message});
      }

      const updated=await pool.query(
        "UPDATE kingbot_payments SET merchant_request_id=$2,checkout_request_id=$3,stk_status='PROMPT_SENT',stk_initiated_at=NOW(),stk_result_code=NULL,stk_result_desc=$4 WHERE id=$1 RETURNING id,plan_id,amount_kes,payer_phone,payer_name,status,payment_method,stk_status,merchant_request_id,checkout_request_id,submitted_at",
        [paymentId,stk.merchantRequestId||null,stk.checkoutRequestId,String(stk.responseDescription||"STK Push sent").slice(0,500)]
      );
      await pool.query(
        "INSERT INTO kingbot_audit_log(user_id,event_type,metadata) VALUES($1,'MPESA_STK_INITIATED',$2::jsonb)",
        [u.id,JSON.stringify({paymentId,planId:p,checkoutRequestId:stk.checkoutRequestId,merchantRequestId:stk.merchantRequestId||null,amountKes:Math.floor(amount),phone:normalizeMpesaPhone(phone)})]
      );
      res.status(201).json({
        ok:true,
        payment:updated.rows[0],
        checkoutRequestId:stk.checkoutRequestId,
        merchantRequestId:stk.merchantRequestId||null,
        customerMessage:stk.customerMessage||"Check your phone and enter your M-Pesa PIN to complete the payment.",
        message:"M-Pesa payment prompt sent. Complete the prompt on your phone; KINGBOT will update this payment when Safaricom confirms it."
      });
    }catch(error){
      await client.query("ROLLBACK").catch(()=>{});
      console.error("[KINGBOT MPESA STK]",error?.message||error);
      const msg=String(error?.message||"M-Pesa STK Push failed").slice(0,260);
      const status=/NOT_CONFIGURED|INVALID_MPESA_PHONE|INVALID_MPESA_AMOUNT/.test(msg)?400:503;
      res.status(status).json({ok:false,error:msg});
    }finally{
      client.release();
    }
  });

  router.get("/payments/:id/stk-status",async(req,res)=>{
    const u=await requireUser(pool,req,res);if(!u)return;
    try{
      const q=await pool.query(
        "SELECT id,plan_id,amount_kes,payer_phone,payer_name,status,payment_method,mpesa_receipt,stk_status,stk_result_code,stk_result_desc,submitted_at,stk_initiated_at,stk_completed_at,checkout_request_id FROM kingbot_payments WHERE id=$1 AND user_id=$2 LIMIT 1",
        [String(req.params.id||""),u.id]
      );
      if(!q.rowCount)return res.status(404).json({ok:false,error:"Payment not found."});
      const row=q.rows[0];
      res.json({ok:true,payment:row,terminalState:String(row.stk_status||"").toUpperCase()});
    }catch(error){
      console.error("[KINGBOT MPESA STATUS]",error?.message||error);
      res.status(503).json({ok:false,error:"M-Pesa payment status unavailable."});
    }
  });

  router.post("/payments/:id/stk-reconcile",async(req,res)=>{
    const u=await requireUser(pool,req,res);if(!u)return;
    try{
      const q=await pool.query(
        "SELECT id,checkout_request_id,status,stk_status FROM kingbot_payments WHERE id=$1 AND user_id=$2 AND payment_method='STK_PUSH' LIMIT 1",
        [String(req.params.id||""),u.id]
      );
      if(!q.rowCount)return res.status(404).json({ok:false,error:"STK payment not found."});
      const row=q.rows[0];
      if(!row.checkout_request_id)return res.status(409).json({ok:false,error:"STK checkout request is not available."});
      if(String(row.status).toLowerCase()==="approved" || String(row.stk_status).toUpperCase()==="COMPLETED"){
        return res.json({ok:true,alreadyFinal:true,payment:row});
      }
      const result=await queryStkPush(row.checkout_request_id);
      const resultCode=String(result?.ResultCode??"");
      const resultDesc=String(result?.ResultDesc||result?.ResponseDescription||"").slice(0,500);
      let status="pending",stkStatus="PROCESSING";
      if(resultCode && resultCode!=="0"){
        status="failed";
        stkStatus="FAILED";
      }
      const updated=await pool.query(
        "UPDATE kingbot_payments SET status=$2,stk_status=$3,stk_result_code=$4,stk_result_desc=$5 WHERE id=$1 RETURNING id,status,stk_status,stk_result_code,stk_result_desc,mpesa_receipt",
        [row.id,status,stkStatus,resultCode||null,resultDesc||null]
      );
      res.json({ok:true,payment:updated.rows[0],message:resultCode==="0"?"M-Pesa reports the transaction completed; awaiting callback reconciliation.":resultDesc||"M-Pesa is still processing the request."});
    }catch(error){
      console.error("[KINGBOT MPESA RECONCILE]",error?.message||error);
      res.status(503).json({ok:false,error:String(error?.message||"M-Pesa reconciliation failed").slice(0,240)});
    }
  });

  router.post("/payment-callback",async(req,res)=>{
    try{
      const callback=req.body?.Body?.stkCallback;
      const checkoutId=String(callback?.CheckoutRequestID||"").trim();
      const merchantId=String(callback?.MerchantRequestID||"").trim();
      const resultCode=String(callback?.ResultCode??"").trim();
      const resultDesc=String(callback?.ResultDesc||"").slice(0,500);
      if(!checkoutId){
        return res.json({ResultCode:0,ResultDesc:"Accepted"});
      }

      const items=Array.isArray(callback?.CallbackMetadata?.Item)?callback.CallbackMetadata.Item:[];
      const valueOf=name=>{
        const item=items.find(x=>String(x?.Name||"").toLowerCase()===String(name).toLowerCase());
        return item?.Value??null;
      };
      const receipt=valueOf("MpesaReceiptNumber");
      const callbackPhone=valueOf("PhoneNumber");
      const q=await pool.query(
        "SELECT id,user_id,amount_kes,payer_phone,merchant_request_id,status FROM kingbot_payments WHERE checkout_request_id=$1 LIMIT 1",
        [checkoutId]
      );
      if(!q.rowCount){
        console.warn("[KINGBOT MPESA CALLBACK] Unknown checkout request",checkoutId);
        return res.json({ResultCode:0,ResultDesc:"Accepted"});
      }

      const payment=q.rows[0];
      if(resultCode==="0"){
        const validation=validateSuccessfulMpesaCallback({
          expectedAmount:payment.amount_kes,
          expectedPhone:payment.payer_phone,
          expectedMerchantRequestId:payment.merchant_request_id,
          callbackAmount:valueOf("Amount"),
          callbackPhone,
          callbackMerchantRequestId:merchantId,
          receipt
        });
        const mismatch=!validation.verified;
        await pool.query(
          "UPDATE kingbot_payments SET status='pending',stk_status=$2,stk_result_code='0',stk_result_desc=$3,mpesa_receipt=$4,stk_completed_at=NOW(),merchant_request_id=COALESCE(merchant_request_id,$5),reviewer_note=CASE WHEN $2='COMPLETED' THEN NULL ELSE 'STK callback metadata is missing or does not match the payment; verify with M-Pesa before approval' END WHERE id=$1",
          [payment.id,mismatch?"MISMATCH":"COMPLETED",resultDesc,receipt?String(receipt).slice(0,40):null,merchantId||null]
        );
        await pool.query(
          "INSERT INTO kingbot_audit_log(user_id,event_type,metadata) VALUES($1,'MPESA_STK_CALLBACK',$2::jsonb)",
          [payment.user_id,JSON.stringify({paymentId:payment.id,checkoutRequestId:checkoutId,resultCode,receiptPresent:validation.receiptPresent,amountMatches:validation.amountMatches,phoneMatches:validation.phoneMatches,merchantRequestMatches:validation.merchantRequestMatches,missingFields:validation.missingFields,mismatch})]
        );
      }else{
        await pool.query(
          "UPDATE kingbot_payments SET status='failed',stk_status='FAILED',stk_result_code=$2,stk_result_desc=$3,stk_completed_at=NOW(),merchant_request_id=COALESCE($4,merchant_request_id) WHERE id=$1",
          [payment.id,resultCode,resultDesc,merchantId||null]
        );
        await pool.query(
          "INSERT INTO kingbot_audit_log(user_id,event_type,metadata) VALUES($1,'MPESA_STK_FAILED',$2::jsonb)",
          [payment.user_id,JSON.stringify({paymentId:payment.id,checkoutRequestId:checkoutId,resultCode,resultDesc})]
        );
      }
      return res.json({ResultCode:0,ResultDesc:"Accepted"});
    }catch(error){
      console.error("[KINGBOT MPESA CALLBACK]",error?.message||error);
      return res.json({ResultCode:0,ResultDesc:"Accepted"});
    }
  });

  router.post("/payments/paystack/initialize",async(req,res)=>{
    const u=await requireUser(pool,req,res);if(!u)return;
    const config=getPaystackConfig();
    if(!paystackStatus().configured)return res.status(503).json({ok:false,error:"PAYSTACK_TEST_NOT_CONFIGURED",message:"Paystack Test Mode requires a test secret key, webhook signing secret and server-side USD/KES rate."});
    const p=planId(req.body?.planId);
    const billingMonths=Number(req.body?.billingMonths||1);
    const selectedBot=normalizeBotId(req.body?.selectedBotId);
    const plan=PLANS[p];
    if(!plan||plan.public===false)return res.status(400).json({ok:false,error:"Invalid subscription plan."});
    if(![1,3].includes(billingMonths))return res.status(400).json({ok:false,error:"Choose a one-month or three-month billing term."});
    if(plan.requiresBotSelection&&!plan.selectableBots.includes(selectedBot))return res.status(400).json({ok:false,error:"Choose a valid bot for this plan."});
    if(!plan.requiresBotSelection&&selectedBot&&!plan.bots.includes(selectedBot))return res.status(400).json({ok:false,error:"The selected bot is not included in this plan."});
    if(!u.email||!String(u.email).includes("@"))return res.status(400).json({ok:false,error:"A verified account email is required for Paystack checkout."});

    let amountKes;
    try{
      amountKes=calculatePaystackAmountKes(plan.priceUsd,billingMonths,config.usdKesRate);
    }catch(error){
      return res.status(503).json({ok:false,error:"PAYSTACK_PRICE_CONFIGURATION_INVALID"});
    }
    const reference="KB"+Date.now()+"-"+crypto.randomBytes(7).toString("hex");
    let payment;
    try{
      const inserted=await pool.query(
        "INSERT INTO kingbot_payments(user_id,plan_id,amount_kes,mpesa_code,payer_name,selected_bot_id,billing_months,status,payment_method,provider_reference,provider_status) VALUES($1,$2,$3,$4,$5,$6,$7,'awaiting_payment','PAYSTACK',$4,'initializing') RETURNING id,plan_id,amount_kes,status,payment_method,provider_reference,provider_status,submitted_at",
        [u.id,p,amountKes,reference,[u.first_name,u.last_name].filter(Boolean).join(" ")||null,selectedBot||null,billingMonths]
      );
      payment=inserted.rows[0];
    }catch(error){
      if(error?.code==="23505")return res.status(409).json({ok:false,error:"PAYSTACK_REFERENCE_CONFLICT",message:"Could not reserve a unique payment reference. Please retry."});
      console.error("[KINGBOT PAYSTACK INITIALIZE]",error?.message||error);
      return res.status(500).json({ok:false,error:"PAYSTACK_ORDER_CREATE_FAILED"});
    }

    try{
      const checkout=await initializePaystackTransaction({
        email:u.email,
        amountKes,
        reference,
        metadata:{
          kingbot_payment_id:String(payment.id),
          kingbot_user_id:String(u.id),
          kingbot_plan_id:p,
          kingbot_billing_months:billingMonths,
          kingbot_test_mode:true
        }
      });
      const updated=await pool.query(
        "UPDATE kingbot_payments SET provider_status='pending',provider_authorization_url=$2 WHERE id=$1 RETURNING id,plan_id,amount_kes,status,payment_method,provider_reference,provider_status,submitted_at",
        [payment.id,checkout.authorization_url]
      );
      await pool.query(
        "INSERT INTO kingbot_audit_log(user_id,event_type,metadata) VALUES($1,'PAYSTACK_TEST_CHECKOUT_INITIALIZED',$2::jsonb)",
        [u.id,JSON.stringify({paymentId:payment.id,reference,planId:p,billingMonths,amountKes,currency:"KES"})]
      );
      return res.status(201).json({
        ok:true,
        testMode:true,
        payment:updated.rows[0],
        amountKes,
        currency:"KES",
        authorizationUrl:checkout.authorization_url,
        message:"Paystack Test Mode checkout created. No real money will be collected."
      });
    }catch(error){
      await pool.query(
        "UPDATE kingbot_payments SET status='failed',provider_status='initialization_failed',reviewer_note='Paystack sandbox checkout initialization failed.' WHERE id=$1 AND status='awaiting_payment'",
        [payment.id]
      ).catch(()=>{});
      console.error("[KINGBOT PAYSTACK INITIALIZE]",error?.message||error);
      return res.status(502).json({ok:false,error:"PAYSTACK_TEST_INITIALIZATION_FAILED",message:"Paystack could not initialize the test checkout. Review the test credentials and retry."});
    }
  });

  router.get("/payments/paystack/verify",async(req,res)=>{
    const u=await requireUser(pool,req,res);if(!u)return;
    const reference=String(req.query?.reference||"").trim();
    if(!/^[A-Za-z0-9.=-]{8,100}$/.test(reference))return res.status(400).json({ok:false,error:"PAYSTACK_REFERENCE_INVALID"});
    try{
      const owned=await pool.query("SELECT id FROM kingbot_payments WHERE provider_reference=$1 AND user_id=$2 AND payment_method='PAYSTACK' LIMIT 1",[reference,u.id]);
      if(!owned.rowCount)return res.status(404).json({ok:false,error:"PAYSTACK_PAYMENT_NOT_FOUND"});
      const payment=await syncPaystackPayment(pool,reference);
      return res.json({
        ok:true,
        testMode:true,
        verified:String(payment?.provider_status||"").toLowerCase()==="success",
        payment,
        message:String(payment?.provider_status||"").toLowerCase()==="success"
          ? "Test payment verified. Subscription access remains locked until KINGBOT administrator approval."
          : "Paystack has not confirmed a successful payment yet."
      });
    }catch(error){
      console.error("[KINGBOT PAYSTACK VERIFY]",error?.message||error);
      return res.status(503).json({ok:false,error:"PAYSTACK_VERIFICATION_UNAVAILABLE",message:"The Paystack transaction could not be verified right now. Refresh payment status shortly."});
    }
  });

  router.post("/paystack/webhook",async(req,res)=>{
    const valid=verifyPaystackWebhookSignature({
      rawBody:req.rawBody,
      signatureHeader:req.get("paystack-signature"),
      legacySignature:req.get("x-paystack-signature")
    });
    if(!valid)return res.status(401).json({ok:false,error:"PAYSTACK_WEBHOOK_SIGNATURE_INVALID"});
    const event=req.body||{};
    if(String(event.event||"").toLowerCase()==="ping")return res.sendStatus(200);
    const reference=String(event?.data?.reference||"").trim();
    if(reference && ["charge.success","charge.failed"].includes(String(event.event||"").toLowerCase())){
      try{
        await syncPaystackPayment(pool,reference);
      }catch(error){
        console.error("[KINGBOT PAYSTACK WEBHOOK]",error?.message||error);
        return res.sendStatus(503);
      }
    }
    return res.sendStatus(200);
  });

  router.get("/access/:botId",async(req,res)=>{
    const u=await requireUser(pool,req,res); if(!u)return;
    const bot=String(req.params.botId||"").trim().toLowerCase();
    if(!BOT_NAMES[bot]) return res.status(404).json({ok:false,error:"Unknown bot engine."});
    const allowed=isAdminEmail(u.email) ? true : Boolean((await pool.query("SELECT 1 FROM kingbot_bot_entitlements e JOIN kingbot_subscriptions s ON s.id=e.subscription_id WHERE e.user_id=$1 AND e.bot_id=$2 AND e.active=TRUE AND s.status='active' AND (s.expires_at IS NULL OR s.expires_at>NOW()) LIMIT 1",[u.id,bot])).rowCount);
    res.json({ok:true,isAdmin:isAdminEmail(u.email),botId:bot,botName:BOT_NAMES[bot],allowed});
  });

  router.get("/admin/payments",async(req,res)=>{
    const a=await requireAdmin(pool,req,res);if(!a)return;
    try {
      const q=await pool.query("SELECT p.id,p.user_id,u.first_name,u.last_name,u.email,u.phone,p.plan_id,p.amount_kes,p.mpesa_code,p.payer_phone,p.payer_name,p.selected_bot_id,p.billing_months,p.status,p.payment_method,p.provider_reference,p.provider_status,p.provider_channel,p.provider_paid_at,p.mpesa_receipt,p.stk_status,p.stk_result_code,p.stk_result_desc,p.checkout_request_id,p.submitted_at,p.reviewed_at,p.reviewed_by,p.reviewer_note FROM kingbot_payments p JOIN kingbot_users u ON u.id=p.user_id ORDER BY CASE WHEN p.status='pending' THEN 0 ELSE 1 END,p.submitted_at DESC LIMIT 200");
      res.json({ok:true,payments:q.rows});
    }catch(err){console.error("[KINGBOT ADMIN]",err?.message||err);res.status(500).json({ok:false,error:"Payment queue unavailable."});}
  });

  router.post("/admin/payments/:id/approve",async(req,res)=>{
    const a=await requireAdmin(pool,req,res);if(!a)return;
    const client=await pool.connect();
    try {
      await client.query("BEGIN");
      const q=await client.query("SELECT id,user_id,plan_id,amount_kes,selected_bot_id,billing_months,status,payment_method,provider_status FROM kingbot_payments WHERE id=$1 FOR UPDATE",[String(req.params.id||"")]);
      if(!q.rowCount){await client.query("ROLLBACK");return res.status(404).json({ok:false,error:"Payment not found."});}
      const p=q.rows[0]; if(p.status!=="pending"){await client.query("ROLLBACK");return res.status(409).json({ok:false,error:"Payment has already been reviewed."});}
      const amountKes=Number(p.amount_kes);
      if(!Number.isFinite(amountKes)||amountKes<=0){
        await client.query("ROLLBACK");
        return res.status(409).json({ok:false,error:"PAYMENT_AMOUNT_INVALID",message:"The payment amount is missing or invalid. No subscription or ledger entry was created."});
      }
      if(String(p.payment_method||"").toUpperCase()==="PAYSTACK" && String(p.provider_status||"").toLowerCase()!=="success"){
        await client.query("ROLLBACK");
        return res.status(409).json({ok:false,error:"PAYSTACK_PAYMENT_NOT_VERIFIED",message:"This Paystack payment cannot grant access until the server confirms its successful transaction."});
      }
      const plan=PLANS[p.plan_id];
      if(!plan){await client.query("ROLLBACK");return res.status(400).json({ok:false,error:"Payment references an invalid subscription plan."});}
      const grantedBots=resolvePlanBots(plan,p.selected_bot_id);
      if(!grantedBots.length){await client.query("ROLLBACK");return res.status(409).json({ok:false,error:"Basic plan requires a valid Strategic or Breakout bot selection."});}
      await client.query("UPDATE kingbot_payments SET status='approved',reviewed_at=NOW(),reviewed_by=$1,reviewer_note=$2 WHERE id=$3",[a.email,String(req.body?.note||"").trim().slice(0,500)||null,p.id]);
      await client.query("UPDATE kingbot_subscriptions SET status='superseded' WHERE user_id=$1 AND status='active'",[p.user_id]);
      const billingMonths=Number(p.billing_months)===3?3:1;
      const s=await client.query("INSERT INTO kingbot_subscriptions(user_id,plan_id,status,started_at,expires_at,approved_at,approved_by,payment_id) VALUES($1,$2,'active',NOW(),NOW()+($3::int * INTERVAL '1 month'),NOW(),$4,$5) RETURNING id,plan_id,status,started_at,expires_at",[p.user_id,p.plan_id,billingMonths,a.email,p.id]);
      await client.query("UPDATE kingbot_bot_entitlements SET active=FALSE WHERE user_id=$1",[p.user_id]);
      for(const bot of grantedBots) await client.query("INSERT INTO kingbot_bot_entitlements(user_id,bot_id,subscription_id,active) VALUES($1,$2,$3,TRUE)",[p.user_id,bot,s.rows[0].id]);
      await appendCommercialLedger(client,{userId:p.user_id,entryType:"SUBSCRIPTION_SALE",direction:"CREDIT",currency:"KES",amount:amountKes,referenceType:"PAYMENT",referenceId:String(p.id),metadata:{subscriptionId:s.rows[0].id,planId:p.plan_id,grantedBots,billingMonths}});
      await client.query("INSERT INTO kingbot_audit_log(user_id,event_type,metadata) VALUES($1,'PAYMENT_APPROVED',$2::jsonb)",[p.user_id,JSON.stringify({paymentId:p.id,subscriptionId:s.rows[0].id,planId:p.plan_id,selectedBotId:p.selected_bot_id||null,grantedBots,billingMonths,approvedBy:a.email})]);
      await client.query("COMMIT");
      res.json({ok:true,subscription:s.rows[0],billingMonths,grantedBots:grantedBots.map(x=>BOT_NAMES[x])});
    }catch(err){await client.query("ROLLBACK").catch(()=>{});console.error("[KINGBOT ADMIN]",err?.message||err);res.status(500).json({ok:false,error:"Payment approval failed."});}finally{client.release();}
  });

  router.post("/admin/payments/:id/reject",async(req,res)=>{
    const a=await requireAdmin(pool,req,res);if(!a)return;
    const note=String(req.body?.note||"").trim().slice(0,500);if(!note)return res.status(400).json({ok:false,error:"A rejection note is required."});
    try {
      const q=await pool.query("UPDATE kingbot_payments SET status='rejected',reviewed_at=NOW(),reviewed_by=$1,reviewer_note=$2 WHERE id=$3 AND status='pending' RETURNING id,status,reviewed_at",[a.email,note,String(req.params.id||"")]);
      if(!q.rowCount)return res.status(404).json({ok:false,error:"Pending payment not found."});
      await pool.query("INSERT INTO kingbot_audit_log(event_type,metadata) VALUES('PAYMENT_REJECTED',$1::jsonb)",[JSON.stringify({paymentId:q.rows[0].id,reviewedBy:a.email,note})]);
      res.json({ok:true,payment:q.rows[0]});
    }catch(err){console.error("[KINGBOT ADMIN]",err?.message||err);res.status(500).json({ok:false,error:"Payment rejection failed."});}
  });

  router.get("/admin/entitlements",async(req,res)=>{
    const a=await requireAdmin(pool,req,res);if(!a)return;
    const q=await pool.query("SELECT e.user_id,u.email,e.bot_id,e.active,e.granted_at,s.plan_id,s.status,s.expires_at FROM kingbot_bot_entitlements e JOIN kingbot_users u ON u.id=e.user_id LEFT JOIN kingbot_subscriptions s ON s.id=e.subscription_id ORDER BY e.granted_at DESC LIMIT 300");
    res.json({ok:true,entitlements:q.rows});
  });
  router.get("/admin/overview",async(req,res)=>{
    const a=await requireAdmin(pool,req,res);if(!a)return;
    try{
      await expireStaleSubscriptions(pool);
      const [users,verified,active,pending,approved,rejected,running,revenue]=await Promise.all([
        pool.query("SELECT COUNT(*)::int AS count FROM kingbot_users"),
        pool.query("SELECT COUNT(*)::int AS count FROM kingbot_users WHERE email_verified=TRUE"),
        pool.query("SELECT COUNT(*)::int AS count FROM kingbot_subscriptions WHERE status='active' AND expires_at>NOW()"),
        pool.query("SELECT COUNT(*)::int AS count FROM kingbot_payments WHERE status='pending'"),
        pool.query("SELECT COUNT(*)::int AS count FROM kingbot_payments WHERE status='approved'"),
        pool.query("SELECT COUNT(*)::int AS count FROM kingbot_payments WHERE status='rejected'"),
        pool.query("SELECT COUNT(*)::int AS count FROM kingbot_bot_runtime WHERE state='RUNNING'"),
        pool.query("SELECT COALESCE(SUM(amount_kes),0)::numeric(14,2) AS total FROM kingbot_payments WHERE status='approved'")
      ]);
      res.json({ok:true,adminEmail:a.email,metrics:{
        totalUsers:users.rows[0].count,verifiedUsers:verified.rows[0].count,activeSubscriptions:active.rows[0].count,
        pendingPayments:pending.rows[0].count,approvedPayments:approved.rows[0].count,rejectedPayments:rejected.rows[0].count,
        runningBots:running.rows[0].count,approvedRevenueKes:Number(revenue.rows[0].total)
      }});
    }catch(error){console.error("[KINGBOT ADMIN OVERVIEW]",error?.message||error);res.status(500).json({ok:false,error:"Admin overview unavailable."});}
  });

  router.get("/admin/users",async(req,res)=>{
    const a=await requireAdmin(pool,req,res);if(!a)return;
    try{
      await expireStaleSubscriptions(pool);
      const q=await pool.query(`
        SELECT u.id,u.first_name,u.last_name,u.email,u.phone,u.email_verified,u.phone_verified,u.admin_blocked,u.created_at,
               s.plan_id,s.status AS subscription_status,s.started_at,s.expires_at,
               COALESCE((SELECT json_agg(json_build_object('botId',e.bot_id,'active',e.active) ORDER BY e.bot_id)
                         FROM kingbot_bot_entitlements e
                         WHERE e.user_id=u.id AND e.subscription_id=s.id),'[]'::json) AS entitlements,
               lp.status AS latest_payment_status,lp.plan_id AS latest_payment_plan,lp.amount_kes AS latest_payment_amount,
               lp.mpesa_code AS latest_mpesa_code,lp.submitted_at AS latest_payment_at,lp.reviewer_note AS latest_payment_note
        FROM kingbot_users u
        LEFT JOIN LATERAL (
          SELECT * FROM kingbot_subscriptions s1
          WHERE s1.user_id=u.id
          ORDER BY CASE WHEN s1.status='active' AND s1.expires_at>NOW() THEN 0 ELSE 1 END,s1.started_at DESC
          LIMIT 1
        ) s ON TRUE
        LEFT JOIN LATERAL (
          SELECT status,plan_id,amount_kes,mpesa_code,submitted_at,reviewer_note
          FROM kingbot_payments p1 WHERE p1.user_id=u.id
          ORDER BY submitted_at DESC LIMIT 1
        ) lp ON TRUE
        ORDER BY u.created_at DESC
        LIMIT 500
      `);
      res.json({ok:true,users:q.rows});
    }catch(error){console.error("[KINGBOT ADMIN USERS]",error?.message||error);res.status(500).json({ok:false,error:"User registry unavailable."});}
  });

  router.post("/admin/users/:id/status",async(req,res)=>{
    const a=await requireAdmin(pool,req,res);if(!a)return;
    const userId=String(req.params.id||""),blocked=Boolean(req.body?.blocked);
    try{
      const target=await pool.query("SELECT id,email FROM kingbot_users WHERE id=$1",[userId]);
      if(!target.rowCount)return res.status(404).json({ok:false,error:"User not found."});
      if(String(target.rows[0].email).toLowerCase()===String(a.email).toLowerCase() && blocked)return res.status(400).json({ok:false,error:"You cannot disable the currently signed-in administrator account."});
      const q=await pool.query("UPDATE kingbot_users SET admin_blocked=$2 WHERE id=$1 RETURNING id,email,admin_blocked",[userId,blocked]);
      if(blocked)await pool.query("UPDATE kingbot_bot_runtime SET state='STOPPED',last_error='ADMIN_ACCOUNT_DISABLED',updated_at=NOW() WHERE user_id=$1 AND state='RUNNING'",[userId]);
      await pool.query("INSERT INTO kingbot_audit_log(user_id,event_type,metadata) VALUES($1,$2,$3::jsonb)",[userId,blocked?"ADMIN_USER_DISABLED":"ADMIN_USER_ENABLED",JSON.stringify({admin:a.email,targetEmail:q.rows[0].email,blocked})]);
      res.json({ok:true,user:q.rows[0],message:blocked?"User access disabled.":"User access restored."});
    }catch(error){console.error("[KINGBOT ADMIN USER STATUS]",error?.message||error);res.status(500).json({ok:false,error:"User access update failed."});}
  });

  router.post("/admin/users/:id/grant-bot",async(req,res)=>{
    const a=await requireAdmin(pool,req,res);if(!a)return;
    const userId=String(req.params.id||""),bot=normalizeBotId(req.body?.botId);
    if(!BOT_NAMES[bot])return res.status(400).json({ok:false,error:"Unknown bot engine."});
    try{
      const s=await pool.query("SELECT id FROM kingbot_subscriptions WHERE user_id=$1 AND status='active' AND expires_at>NOW() ORDER BY expires_at DESC LIMIT 1",[userId]);
      if(!s.rowCount)return res.status(409).json({ok:false,error:"User has no active subscription."});
      await pool.query("INSERT INTO kingbot_bot_entitlements(user_id,bot_id,subscription_id,active) VALUES($1,$2,$3,TRUE) ON CONFLICT(user_id,bot_id,subscription_id) DO UPDATE SET active=TRUE",[userId,bot,s.rows[0].id]);
      await pool.query("INSERT INTO kingbot_audit_log(user_id,event_type,metadata) VALUES($1,'ADMIN_BOT_GRANTED',$2::jsonb)",[userId,JSON.stringify({admin:a.email,botId:bot,subscriptionId:s.rows[0].id})]);
      res.json({ok:true,botId:bot,botName:BOT_NAMES[bot]});
    }catch(error){console.error("[KINGBOT ADMIN GRANT BOT]",error?.message||error);res.status(500).json({ok:false,error:"Bot grant failed."});}
  });

  router.post("/admin/users/:id/revoke-bot",async(req,res)=>{
    const a=await requireAdmin(pool,req,res);if(!a)return;
    const userId=String(req.params.id||""),bot=normalizeBotId(req.body?.botId);
    if(!BOT_NAMES[bot])return res.status(400).json({ok:false,error:"Unknown bot engine."});
    try{
      const q=await pool.query("UPDATE kingbot_bot_entitlements e SET active=FALSE FROM kingbot_subscriptions s WHERE e.subscription_id=s.id AND e.user_id=$1 AND e.bot_id=$2 AND s.status='active' RETURNING e.bot_id",[userId,bot]);
      if(!q.rowCount)return res.status(404).json({ok:false,error:"Active bot entitlement not found."});
      await pool.query("UPDATE kingbot_bot_runtime SET state='STOPPED',last_error='ADMIN_BOT_ACCESS_REVOKED',updated_at=NOW() WHERE user_id=$1 AND bot_id=$2",[userId,bot]);
      await pool.query("INSERT INTO kingbot_audit_log(user_id,event_type,metadata) VALUES($1,'ADMIN_BOT_REVOKED',$2::jsonb)",[userId,JSON.stringify({admin:a.email,botId:bot})]);
      res.json({ok:true,botId:bot,botName:BOT_NAMES[bot]});
    }catch(error){console.error("[KINGBOT ADMIN REVOKE BOT]",error?.message||error);res.status(500).json({ok:false,error:"Bot revoke failed."});}
  });

  router.get("/admin/activity",async(req,res)=>{
    const a=await requireAdmin(pool,req,res);if(!a)return;
    try{
      const q=await pool.query(`SELECT l.id,l.event_type,l.metadata,l.created_at,u.email FROM kingbot_audit_log l LEFT JOIN kingbot_users u ON u.id=l.user_id ORDER BY l.created_at DESC LIMIT 250`);
      res.json({ok:true,activity:q.rows});
    }catch(error){console.error("[KINGBOT ADMIN ACTIVITY]",error?.message||error);res.status(500).json({ok:false,error:"Activity stream unavailable."});}
  });


  router.get("/admin/runtime",async(req,res)=>{
    const a=await requireAdmin(pool,req,res);if(!a)return;
    try{
      const q=await pool.query(`
        SELECT r.user_id,u.first_name,u.last_name,u.email,
               r.bot_id,r.state,r.symbol,r.timeframe,r.last_signal,r.last_run_at,r.last_error,r.updated_at,
               COALESCE(s.plan_id,'') AS plan_id,
               COALESCE(rs.execution_mode,'DEMO') AS execution_mode,
               COALESCE(rs.kill_switch,FALSE) AS kill_switch,
               COALESCE(rs.max_risk_per_trade_pct,0) AS max_risk_per_trade_pct,
               COALESCE(rs.daily_drawdown_pct,5) AS daily_drawdown_pct,
               COALESCE(rs.total_drawdown_pct,10) AS total_drawdown_pct
        FROM kingbot_bot_runtime r
        JOIN kingbot_users u ON u.id=r.user_id
        LEFT JOIN LATERAL (
          SELECT plan_id FROM kingbot_subscriptions s1
          WHERE s1.user_id=r.user_id
          ORDER BY CASE WHEN s1.status='active' AND (s1.expires_at IS NULL OR s1.expires_at>NOW()) THEN 0 ELSE 1 END,s1.started_at DESC
          LIMIT 1
        ) s ON TRUE
        LEFT JOIN kingbot_bot_risk_settings rs ON rs.user_id=r.user_id AND rs.bot_id=r.bot_id
        ORDER BY CASE WHEN r.state='RUNNING' THEN 0 WHEN r.state='ERROR' THEN 1 ELSE 2 END,r.updated_at DESC
        LIMIT 500
      `);
      res.json({ok:true,runtimes:q.rows});
    }catch(error){
      console.error("[KINGBOT ADMIN RUNTIME]",error?.message||error);
      res.status(500).json({ok:false,error:"Runtime registry unavailable."});
    }
  });

  router.get("/admin/risk",async(req,res)=>{
    const a=await requireAdmin(pool,req,res);if(!a)return;
    try{
      const q=await pool.query(`
        SELECT r.user_id,u.first_name,u.last_name,u.email,r.bot_id,
               r.daily_drawdown_pct,r.total_drawdown_pct,r.max_risk_per_trade_pct,r.max_positions,
               r.max_spread_atr_ratio,r.stale_data_ms,r.max_consecutive_losses,
               r.auto_pause_on_loss_streak,r.execution_mode,r.kill_switch,r.updated_at
        FROM kingbot_bot_risk_settings r
        JOIN kingbot_users u ON u.id=r.user_id
        ORDER BY r.updated_at DESC
        LIMIT 500
      `);
      res.json({ok:true,risk:q.rows});
    }catch(error){
      console.error("[KINGBOT ADMIN RISK]",error?.message||error);
      res.status(500).json({ok:false,error:"Risk registry unavailable."});
    }
  });

  router.get("/admin/brokers",async(req,res)=>{
    const a=await requireAdmin(pool,req,res);if(!a)return;
    try{
      const q=await pool.query(`
        SELECT b.id,b.user_id,u.first_name,u.last_name,u.email,
               b.provider,b.account_id,b.execution_mode,b.enabled,b.created_at,b.updated_at
        FROM kingbot_broker_accounts b
        JOIN kingbot_users u ON u.id=b.user_id
        ORDER BY b.updated_at DESC
        LIMIT 500
      `);
      const accounts=await Promise.all(q.rows.map(async(row)=>{
        let status={configured:true,connected:false,broker:row.provider,accountId:row.account_id,executionMode:row.execution_mode};
        try{
          if(broker?.getStatus)status=await broker.getStatus(row.user_id);
        }catch(error){
          status={...status,connected:false,reason:"BROKER_STATUS_UNAVAILABLE"};
        }
        return {...row,connected:Boolean(status.connected),statusReason:status.reason||null};
      }));
      res.json({ok:true,brokers:accounts});
    }catch(error){
      console.error("[KINGBOT ADMIN BROKERS]",error?.message||error);
      res.status(500).json({ok:false,error:"Broker registry unavailable."});
    }
  });

  router.get("/admin/executions",async(req,res)=>{
    const a=await requireAdmin(pool,req,res);if(!a)return;
    try{
      const q=await pool.query(`
        SELECT j.id,j.user_id,u.email,j.bot_id,j.client_id,j.execution_mode,j.symbol,j.side,
               j.volume,j.status,j.error_message,j.created_at,j.updated_at
        FROM kingbot_execution_journal j
        JOIN kingbot_users u ON u.id=j.user_id
        ORDER BY j.created_at DESC
        LIMIT 300
      `);
      res.json({ok:true,executions:q.rows});
    }catch(error){
      console.error("[KINGBOT ADMIN EXECUTIONS]",error?.message||error);
      res.status(500).json({ok:false,error:"Execution journal unavailable."});
    }
  });

  router.post("/admin/runtime/:userId/:botId/stop",async(req,res)=>{
    const a=await requireAdmin(pool,req,res);if(!a)return;
    const userId=String(req.params.userId||"");
    const botId=normalizeBotId(req.params.botId);
    if(!BOT_NAMES[botId])return res.status(400).json({ok:false,error:"Unknown bot engine."});
    try{
      const q=await pool.query(
        "UPDATE kingbot_bot_runtime SET state='STOPPED',last_error='ADMIN_RUNTIME_STOPPED',updated_at=NOW() WHERE user_id=$1 AND bot_id=$2 RETURNING bot_id,state",
        [userId,botId]
      );
      if(!q.rowCount)return res.status(404).json({ok:false,error:"Bot runtime not found."});
      await pool.query("INSERT INTO kingbot_audit_log(user_id,event_type,metadata) VALUES($1,'ADMIN_RUNTIME_STOPPED',$2::jsonb)",[userId,JSON.stringify({admin:a.email,botId})]);
      res.json({ok:true,...q.rows[0]});
    }catch(error){
      console.error("[KINGBOT ADMIN STOP]",error?.message||error);
      res.status(500).json({ok:false,error:"Runtime stop failed."});
    }
  });

  router.post("/admin/risk/kill-switch",async(req,res)=>{
    const a=await requireAdmin(pool,req,res);if(!a)return;
    const active=Boolean(req.body?.active);
    const userId=req.body?.userId ? String(req.body.userId) : null;
    const botId=req.body?.botId ? normalizeBotId(req.body.botId) : null;
    if(botId&&!BOT_NAMES[botId])return res.status(400).json({ok:false,error:"Unknown bot engine."});
    try{
      if(userId&&botId){
        const q=await pool.query("UPDATE kingbot_bot_risk_settings SET kill_switch=$3,updated_at=NOW() WHERE user_id=$1 AND bot_id=$2 RETURNING user_id,bot_id,kill_switch",[userId,botId,active]);
        if(!q.rowCount)return res.status(404).json({ok:false,error:"Risk profile not found."});
      }else if(userId){
        await pool.query("UPDATE kingbot_bot_risk_settings SET kill_switch=$2,updated_at=NOW() WHERE user_id=$1",[userId,active]);
      }else{
        await pool.query("UPDATE kingbot_bot_risk_settings SET kill_switch=$1,updated_at=NOW()",[active]);
        if(active)await pool.query("UPDATE kingbot_bot_runtime SET state='STOPPED',last_error='ADMIN_GLOBAL_KILL_SWITCH',updated_at=NOW() WHERE state='RUNNING'");
      }
      await pool.query("INSERT INTO kingbot_audit_log(event_type,metadata) VALUES('ADMIN_KILL_SWITCH_UPDATED',$1::jsonb)",[JSON.stringify({admin:a.email,active,userId,botId})]);
      res.json({ok:true,active,userId,botId});
    }catch(error){
      console.error("[KINGBOT ADMIN KILL SWITCH]",error?.message||error);
      res.status(500).json({ok:false,error:"Kill switch update failed."});
    }
  });

  router.post("/admin/brokers/:userId/disconnect",async(req,res)=>{
    const a=await requireAdmin(pool,req,res);if(!a)return;
    const userId=String(req.params.userId||"");
    try{
      const result=broker?.disconnect ? await broker.disconnect(userId) : {connected:false,mode:"NOT_CONNECTED"};
      await pool.query("INSERT INTO kingbot_audit_log(user_id,event_type,metadata) VALUES($1,'ADMIN_BROKER_DISCONNECTED',$2::jsonb)",[userId,JSON.stringify({admin:a.email})]);
      res.json({ok:true,...result});
    }catch(error){
      console.error("[KINGBOT ADMIN BROKER DISCONNECT]",error?.message||error);
      res.status(502).json({ok:false,error:"Broker disconnect failed."});
    }
  });

  return router;
}
export async function ensureSubscriptionSchema(pool){
  if(!pool)return;
  await pool.query("CREATE TABLE IF NOT EXISTS kingbot_payments (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), user_id UUID NOT NULL REFERENCES kingbot_users(id) ON DELETE CASCADE, plan_id TEXT NOT NULL, amount_kes NUMERIC(14,2) NOT NULL, mpesa_code TEXT UNIQUE NOT NULL, payer_phone TEXT, payer_name TEXT, selected_bot_id TEXT, billing_months INTEGER NOT NULL DEFAULT 1, status TEXT NOT NULL DEFAULT 'pending', submitted_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), reviewed_at TIMESTAMPTZ, reviewed_by TEXT, reviewer_note TEXT)");
  await pool.query("ALTER TABLE kingbot_payments ADD COLUMN IF NOT EXISTS payer_phone TEXT");
  await pool.query("ALTER TABLE kingbot_payments ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'pending'");
  await pool.query("ALTER TABLE kingbot_payments ADD COLUMN IF NOT EXISTS submitted_at TIMESTAMPTZ NOT NULL DEFAULT NOW()");
  await pool.query("ALTER TABLE kingbot_payments ADD COLUMN IF NOT EXISTS reviewed_at TIMESTAMPTZ");
  await pool.query("ALTER TABLE kingbot_payments ADD COLUMN IF NOT EXISTS reviewed_by TEXT");
  await pool.query("ALTER TABLE kingbot_payments ADD COLUMN IF NOT EXISTS reviewer_note TEXT");
  await pool.query("ALTER TABLE kingbot_payments ADD COLUMN IF NOT EXISTS selected_bot_id TEXT");
  await pool.query("ALTER TABLE kingbot_payments ADD COLUMN IF NOT EXISTS billing_months INTEGER NOT NULL DEFAULT 1");
  await pool.query("ALTER TABLE kingbot_payments ADD COLUMN IF NOT EXISTS payer_name TEXT");
  await pool.query("ALTER TABLE kingbot_payments ADD COLUMN IF NOT EXISTS payment_method TEXT NOT NULL DEFAULT 'MANUAL_CODE'");
  await pool.query("ALTER TABLE kingbot_payments ADD COLUMN IF NOT EXISTS mpesa_receipt TEXT");
  await pool.query("ALTER TABLE kingbot_payments ADD COLUMN IF NOT EXISTS merchant_request_id TEXT");
  await pool.query("ALTER TABLE kingbot_payments ADD COLUMN IF NOT EXISTS checkout_request_id TEXT");
  await pool.query("ALTER TABLE kingbot_payments ADD COLUMN IF NOT EXISTS provider_reference TEXT");
  await pool.query("ALTER TABLE kingbot_payments ADD COLUMN IF NOT EXISTS provider_status TEXT");
  await pool.query("ALTER TABLE kingbot_payments ADD COLUMN IF NOT EXISTS provider_channel TEXT");
  await pool.query("ALTER TABLE kingbot_payments ADD COLUMN IF NOT EXISTS provider_authorization_url TEXT");
  await pool.query("ALTER TABLE kingbot_payments ADD COLUMN IF NOT EXISTS provider_paid_at TIMESTAMPTZ");
  await pool.query("CREATE UNIQUE INDEX IF NOT EXISTS kingbot_payments_provider_reference_uq ON kingbot_payments(provider_reference) WHERE provider_reference IS NOT NULL");
  await pool.query("ALTER TABLE kingbot_payments ADD COLUMN IF NOT EXISTS stk_status TEXT");
  await pool.query("ALTER TABLE kingbot_payments ADD COLUMN IF NOT EXISTS stk_result_code TEXT");
  await pool.query("ALTER TABLE kingbot_payments ADD COLUMN IF NOT EXISTS stk_result_desc TEXT");
  await pool.query("ALTER TABLE kingbot_payments ADD COLUMN IF NOT EXISTS stk_initiated_at TIMESTAMPTZ");
  await pool.query("ALTER TABLE kingbot_payments ADD COLUMN IF NOT EXISTS stk_completed_at TIMESTAMPTZ");
  await pool.query("CREATE UNIQUE INDEX IF NOT EXISTS kingbot_payments_checkout_request_id_uq ON kingbot_payments(checkout_request_id) WHERE checkout_request_id IS NOT NULL");
  await pool.query("CREATE TABLE IF NOT EXISTS kingbot_subscriptions (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), user_id UUID NOT NULL REFERENCES kingbot_users(id) ON DELETE CASCADE, plan_id TEXT NOT NULL, status TEXT NOT NULL, started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), expires_at TIMESTAMPTZ, approved_at TIMESTAMPTZ, approved_by TEXT, payment_id UUID REFERENCES kingbot_payments(id))");
  await pool.query("ALTER TABLE kingbot_subscriptions ADD COLUMN IF NOT EXISTS started_at TIMESTAMPTZ NOT NULL DEFAULT NOW()");
  await pool.query("ALTER TABLE kingbot_subscriptions ADD COLUMN IF NOT EXISTS expires_at TIMESTAMPTZ");
  await pool.query("ALTER TABLE kingbot_subscriptions ADD COLUMN IF NOT EXISTS approved_at TIMESTAMPTZ");
  await pool.query("ALTER TABLE kingbot_subscriptions ADD COLUMN IF NOT EXISTS approved_by TEXT");
  await pool.query("ALTER TABLE kingbot_subscriptions ADD COLUMN IF NOT EXISTS payment_id UUID");
  await pool.query("UPDATE kingbot_subscriptions SET expires_at=started_at+INTERVAL '1 month' WHERE status='active' AND expires_at IS NULL");
  await pool.query("CREATE TABLE IF NOT EXISTS kingbot_bot_entitlements (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), user_id UUID NOT NULL REFERENCES kingbot_users(id) ON DELETE CASCADE, bot_id TEXT NOT NULL, subscription_id UUID REFERENCES kingbot_subscriptions(id) ON DELETE CASCADE, active BOOLEAN NOT NULL DEFAULT TRUE, granted_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), UNIQUE(user_id,bot_id,subscription_id))");
  // Upgrade pre-subscription entitlement tables in place. CREATE TABLE IF NOT EXISTS
  // does not add columns to an existing legacy table, and old schemas may enforce
  // one entitlement per user/bot instead of one per subscription.
  await pool.query("ALTER TABLE kingbot_bot_entitlements ADD COLUMN IF NOT EXISTS subscription_id UUID REFERENCES kingbot_subscriptions(id) ON DELETE CASCADE");
  await pool.query("ALTER TABLE kingbot_bot_entitlements ADD COLUMN IF NOT EXISTS active BOOLEAN NOT NULL DEFAULT TRUE");
  await pool.query("ALTER TABLE kingbot_bot_entitlements ADD COLUMN IF NOT EXISTS granted_at TIMESTAMPTZ NOT NULL DEFAULT NOW()");
  await pool.query(`
    DO $kb$
    DECLARE legacy_constraint RECORD;
    BEGIN
      FOR legacy_constraint IN
        SELECT c.conname
        FROM pg_constraint c
        WHERE c.conrelid='kingbot_bot_entitlements'::regclass
          AND c.contype='u'
          AND ARRAY(
            SELECT a.attname::text
            FROM unnest(c.conkey) AS key(attnum)
            JOIN pg_attribute a
              ON a.attrelid=c.conrelid AND a.attnum=key.attnum
            ORDER BY a.attname::text
          )=ARRAY['bot_id','user_id']::text[]
      LOOP
        EXECUTE format('ALTER TABLE kingbot_bot_entitlements DROP CONSTRAINT %I',legacy_constraint.conname);
      END LOOP;
    END;
    $kb$;
  `);
  await pool.query("CREATE INDEX IF NOT EXISTS idx_kb_bot_entitlements_subscription ON kingbot_bot_entitlements(user_id,bot_id,subscription_id)");
  await pool.query("CREATE TABLE IF NOT EXISTS kingbot_audit_log (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), user_id UUID REFERENCES kingbot_users(id) ON DELETE SET NULL, event_type TEXT NOT NULL, metadata JSONB NOT NULL DEFAULT '{}'::jsonb, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW())");
}
export function getPlans(){return PLANS;}
export { BOT_NAMES };
