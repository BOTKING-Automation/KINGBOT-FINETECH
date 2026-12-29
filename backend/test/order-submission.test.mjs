import test from "node:test";
import assert from "node:assert/strict";
import { submitJournaledOrder } from "../src/order-submission.js";

function callbacks(overrides = {}) {
  const events = [];
  return {
    events,
    preflight: async () => { events.push("preflight"); },
    submit: async () => { events.push("submit"); return { orderId: "broker-123" }; },
    persistAccepted: async order => { events.push(["persist", order.orderId]); },
    markRejected: async error => { events.push(["rejected", error.message]); },
    markNotSubmitted: async error => { events.push(["not-submitted", error.message]); },
    markUnknown: async (error, order) => { events.push(["unknown", error.message, order?.orderId || null]); },
    ...overrides
  };
}

test("records broker acceptance and persists the original broker result", async () => {
  const c = callbacks();
  const result = await submitJournaledOrder(c);
  assert.deepEqual(result, { orderId: "broker-123" });
  assert.deepEqual(c.events, ["preflight", "submit", ["persist", "broker-123"]]);
});

test("does not submit when preflight authorization fails", async () => {
  const c = callbacks({ preflight: async () => { throw new Error("LIVE_EXECUTION_NOT_AUTHORIZED"); } });
  await assert.rejects(
    submitJournaledOrder(c),
    error => error.submissionState === "NOT_SUBMITTED" && error.message === "LIVE_EXECUTION_NOT_AUTHORIZED"
  );
  assert.equal(c.events.includes("submit"), false);
  assert.ok(c.events.some(event => Array.isArray(event) && event[0] === "not-submitted"));
  assert.equal(c.events.some(event => Array.isArray(event) && event[0] === "rejected"), false);
});

test("marks explicit broker 4xx rejections as rejected", async () => {
  const c = callbacks({ submit: async () => { throw Object.assign(new Error("INVALID_ORDER"), { status: 422 }); } });
  await assert.rejects(submitJournaledOrder(c), error => error.submissionState === "REJECTED");
  assert.ok(c.events.some(event => Array.isArray(event) && event[0] === "rejected"));
  assert.equal(c.events.some(event => Array.isArray(event) && event[0] === "unknown"), false);
});

test("keeps timeout or transport failures in submission-unknown state", async () => {
  const c = callbacks({ submit: async () => { throw new Error("socket hang up"); } });
  await assert.rejects(submitJournaledOrder(c), error => error.submissionState === "SUBMISSION_UNKNOWN");
  assert.ok(c.events.some(event => Array.isArray(event) && event[0] === "unknown"));
  assert.equal(c.events.some(event => Array.isArray(event) && event[0] === "rejected"), false);
});

test("retries an idempotent journal update without resubmitting the broker order", async () => {
  let submissions = 0, persists = 0;
  const c = callbacks({
    submit: async () => { submissions += 1; return { orderId: "broker-456" }; },
    persistAccepted: async () => { persists += 1; if (persists === 1) throw new Error("temporary database disconnect"); }
  });
  await submitJournaledOrder(c);
  assert.equal(submissions, 1);
  assert.equal(persists, 2);
  assert.equal(c.events.some(event => Array.isArray(event) && event[0] === "unknown"), false);
});

test("preserves broker-accepted result as unknown if journal persistence repeatedly fails", async () => {
  let submissions = 0, persists = 0;
  const c = callbacks({
    submit: async () => { submissions += 1; return { orderId: "broker-789" }; },
    persistAccepted: async () => { persists += 1; throw new Error("database unavailable"); }
  });
  await assert.rejects(
    submitJournaledOrder(c),
    error => error.submissionState === "SUBMISSION_UNKNOWN"
      && error.brokerAccepted === true
      && error.brokerResult.orderId === "broker-789"
  );
  assert.equal(submissions, 1);
  assert.equal(persists, 2);
  assert.ok(c.events.some(event => Array.isArray(event) && event[0] === "unknown" && event[2] === "broker-789"));
});
