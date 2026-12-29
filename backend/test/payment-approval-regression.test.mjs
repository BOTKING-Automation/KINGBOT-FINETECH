import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { appendCommercialLedger } from "../src/commercial-ledger.js";

const subscriptionSource = readFileSync(
  new URL("../src/subscriptions.js", import.meta.url),
  "utf8"
);

test("payment approval selects and validates amount_kes before changing payment state", () => {
  const lockedPaymentQuery = subscriptionSource.match(
    /SELECT id,user_id,plan_id,amount_kes,selected_bot_id,billing_months,status,payment_method,provider_status FROM kingbot_payments WHERE id=\$1 FOR UPDATE/
  );
  assert.ok(lockedPaymentQuery, "the FOR UPDATE query must select amount_kes");

  assert.match(subscriptionSource, /const amountKes=Number\(p\.amount_kes\);/);
  assert.match(subscriptionSource, /if\(!Number\.isFinite\(amountKes\)\|\|amountKes<=0\)/);
  assert.match(subscriptionSource, /amount:amountKes,referenceType:"PAYMENT"/);
});

test("commercial ledger rejects missing and non-finite amounts before SQL", async () => {
  let queryCount = 0;
  const db = {
    async query() {
      queryCount += 1;
      return { rows: [] };
    }
  };

  for (const amount of [undefined, Number.NaN, Number.POSITIVE_INFINITY, -1]) {
    await assert.rejects(
      appendCommercialLedger(db, {
        userId: "00000000-0000-4000-8000-000000000001",
        entryType: "SUBSCRIPTION_SALE",
        direction: "CREDIT",
        currency: "KES",
        amount,
        referenceType: "PAYMENT",
        referenceId: "payment-test"
      }),
      /COMMERCIAL_LEDGER_INVALID_ENTRY/
    );
  }

  assert.equal(queryCount, 0, "invalid ledger amounts must never reach SQL");
});

test("commercial ledger receives the validated KES amount for a subscription sale", async () => {
  let captured = null;
  const db = {
    async query(sql, values) {
      captured = { sql, values };
      return { rows: [{ id: 1, amount: values[4] }] };
    }
  };

  const entry = await appendCommercialLedger(db, {
    userId: "00000000-0000-4000-8000-000000000001",
    entryType: "SUBSCRIPTION_SALE",
    direction: "CREDIT",
    currency: "KES",
    amount: 160000,
    referenceType: "PAYMENT",
    referenceId: "payment-test"
  });

  assert.equal(entry.amount, 160000);
  assert.equal(captured.values[4], 160000);
  assert.match(captured.sql, /INSERT INTO kingbot_commercial_ledger/);
});
