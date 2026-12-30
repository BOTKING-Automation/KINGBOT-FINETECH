import test from "node:test";
import assert from "node:assert/strict";
import { validateSuccessfulMpesaCallback } from "../src/mpesa-callback-validation.js";

const valid = {
  expectedAmount: 160000,
  expectedPhone: "0712345678",
  expectedMerchantRequestId: "MERCHANT-123",
  callbackAmount: 160000,
  callbackPhone: "254712345678",
  callbackMerchantRequestId: "MERCHANT-123",
  receipt: "QWE1234567"
};

test("accepts a complete matching successful STK callback", () => {
  const result = validateSuccessfulMpesaCallback(valid);
  assert.equal(result.verified, true);
  assert.deepEqual(result.missingFields, []);
});

test("does not accept a callback with missing amount metadata", () => {
  const result = validateSuccessfulMpesaCallback({ ...valid, callbackAmount: null });
  assert.equal(result.verified, false);
  assert.equal(result.amountMatches, false);
  assert.ok(result.missingFields.includes("AMOUNT"));
});

test("does not accept a callback with missing or mismatched phone metadata", () => {
  for (const callbackPhone of [null, "0711111111"]) {
    const result = validateSuccessfulMpesaCallback({ ...valid, callbackPhone });
    assert.equal(result.verified, false);
    assert.equal(result.phoneMatches, false);
  }
});

test("does not accept a callback with missing or mismatched merchant request id", () => {
  for (const callbackMerchantRequestId of [null, "OTHER-MERCHANT"]) {
    const result = validateSuccessfulMpesaCallback({ ...valid, callbackMerchantRequestId });
    assert.equal(result.verified, false);
    assert.equal(result.merchantRequestMatches, false);
  }
});

test("does not accept a successful callback without a receipt", () => {
  const result = validateSuccessfulMpesaCallback({ ...valid, receipt: null });
  assert.equal(result.verified, false);
  assert.equal(result.receiptPresent, false);
});

test("does not accept an invalid expected phone or amount", () => {
  const result = validateSuccessfulMpesaCallback({ ...valid, expectedPhone: "invalid", expectedAmount: 0 });
  assert.equal(result.verified, false);
  assert.equal(result.amountMatches, false);
  assert.equal(result.phoneMatches, false);
});
