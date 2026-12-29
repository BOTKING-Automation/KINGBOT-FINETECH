import { normalizeMpesaPhone } from "./mpesa.js";

function normalizeAmount(value) {
  if (value === null || value === undefined || value === "") return null;
  const amount = Number(value);
  return Number.isFinite(amount) && amount > 0 ? Math.floor(amount) : null;
}

export function validateSuccessfulMpesaCallback({
  expectedAmount,
  expectedPhone,
  expectedMerchantRequestId,
  callbackAmount,
  callbackPhone,
  callbackMerchantRequestId,
  receipt
} = {}) {
  const expected = normalizeAmount(expectedAmount);
  const received = normalizeAmount(callbackAmount);
  const expectedMsisdn = normalizeMpesaPhone(expectedPhone);
  const receivedMsisdn = normalizeMpesaPhone(callbackPhone);
  const expectedMerchant = String(expectedMerchantRequestId || "").trim();
  const receivedMerchant = String(callbackMerchantRequestId || "").trim();
  const receiptReference = String(receipt || "").trim();

  const amountMatches = expected !== null && received !== null && expected === received;
  const phoneMatches = Boolean(expectedMsisdn && receivedMsisdn && expectedMsisdn === receivedMsisdn);
  const merchantRequestMatches = Boolean(expectedMerchant && receivedMerchant && expectedMerchant === receivedMerchant);
  const receiptPresent = receiptReference.length >= 6 && receiptReference.length <= 40;

  const missingFields = [];
  if (received === null) missingFields.push("AMOUNT");
  if (!receivedMsisdn) missingFields.push("PHONE_NUMBER");
  if (!receivedMerchant) missingFields.push("MERCHANT_REQUEST_ID");
  if (!receiptPresent) missingFields.push("MPESA_RECEIPT_NUMBER");
  if (!expectedMerchant) missingFields.push("EXPECTED_MERCHANT_REQUEST_ID");
  if (!expectedMsisdn) missingFields.push("EXPECTED_PAYER_PHONE");

  return {
    verified: amountMatches && phoneMatches && merchantRequestMatches && receiptPresent,
    amountMatches,
    phoneMatches,
    merchantRequestMatches,
    receiptPresent,
    missingFields
  };
}
