const DEFINITIVE_REJECTION_STATUS = new Set([400, 401, 403, 404, 405, 409, 410, 413, 422]);

export function isDefinitiveBrokerRejection(error) {
  const status = Number(error?.status ?? error?.statusCode);
  return Number.isInteger(status)
    && status >= 400
    && status < 500
    && status !== 408
    && status !== 425
    && status !== 429;
}

async function tryJournalUpdate(callback, ...args) {
  if (typeof callback !== "function") return;
  try {
    await callback(...args);
  } catch (error) {
    console.error("[KINGBOT EXECUTION JOURNAL] state update failed:", String(error?.message || error).slice(0, 240));
  }
}

function tagged(error, state, code) {
  const result = error instanceof Error ? error : new Error(String(error || code));
  result.submissionState = state;
  result.code = result.code || code;
  return result;
}

/**
 * Executes one broker submission and records its state without ever converting
 * an uncertain or broker-accepted request into a definitive rejection.
 *
 * preflight runs before the network submission. A failure there is safe to mark
 * REJECTED because the broker call has not started.
 * persistAccepted is retried once because repeating the same journal UPDATE is
 * idempotent; it never resubmits the broker order.
 */
export async function submitJournaledOrder({
  preflight = async () => {},
  submit,
  persistAccepted,
  markRejected,
  markUnknown,
  maxPersistAttempts = 2
} = {}) {
  if (typeof submit !== "function") throw new TypeError("BROKER_SUBMIT_CALLBACK_REQUIRED");
  if (typeof persistAccepted !== "function") throw new TypeError("JOURNAL_PERSIST_CALLBACK_REQUIRED");

  try {
    await preflight();
  } catch (error) {
    await tryJournalUpdate(markRejected, error);
    throw tagged(error, "NOT_SUBMITTED", "BROKER_PREFLIGHT_REJECTED");
  }

  let brokerResult;
  try {
    brokerResult = await submit();
  } catch (error) {
    if (isDefinitiveBrokerRejection(error)) {
      await tryJournalUpdate(markRejected, error);
      throw tagged(error, "REJECTED", "BROKER_ORDER_REJECTED");
    }
    await tryJournalUpdate(markUnknown, error, null);
    throw tagged(error, "SUBMISSION_UNKNOWN", "BROKER_SUBMISSION_UNCONFIRMED");
  }

  const attempts = Math.max(1, Math.min(3, Math.floor(Number(maxPersistAttempts) || 2)));
  let persistError = null;
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try {
      await persistAccepted(brokerResult);
      return brokerResult;
    } catch (error) {
      persistError = error;
    }
  }

  const uncertain = new Error("BROKER_ACCEPTED_JOURNAL_PERSIST_FAILED", { cause: persistError });
  uncertain.brokerAccepted = true;
  uncertain.brokerResult = brokerResult;
  await tryJournalUpdate(markUnknown, uncertain, brokerResult);
  throw tagged(uncertain, "SUBMISSION_UNKNOWN", "BROKER_ACCEPTED_JOURNAL_PERSIST_FAILED");
}
