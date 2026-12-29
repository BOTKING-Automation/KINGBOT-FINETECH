import test from "node:test";
import assert from "node:assert/strict";
import { allowedOrigins, sameTenant, redactLogValue } from "../src/security.js";

test("sameTenant rejects missing or different ownership", () => {
  assert.equal(sameTenant({id:"user-a"}, "user-a"), true);
  assert.equal(sameTenant({id:"user-a"}, "user-b"), false);
  assert.equal(sameTenant(null, "user-a"), false);
  assert.equal(sameTenant({id:"user-a"}, ""), false);
});

test("redactLogValue removes control characters and caps length", () => {
  const value = redactLogValue("abc\nsecret\tdata\r", 8);
  assert.equal(value, "abc secr");
});

test("allowedOrigins never falls back to wildcard origin", () => {
  const origins = allowedOrigins();
  assert.equal(origins.has("*"), false);
  assert.equal(origins.has("http://127.0.0.1:5501"), true);
  assert.equal(origins.has("http://localhost:5500"), true);
  assert.equal(origins instanceof Set, true);
});

test("production CORS never includes localhost development origins", async () => {
  const { allowedOrigins } = await import("../src/security.js");
  const origins = allowedOrigins({
    production: true,
    configuredOrigins: ["https://app.example.com", "http://localhost:5500", "http://127.0.0.1:10000"]
  });
  assert.equal(origins.has("https://app.example.com"), true);
  assert.equal(origins.has("https://botking-automation.github.io"), true);
  assert.equal(origins.has("https://kingbot-finetech.vercel.app"), true);
  assert.equal(origins.has("http://localhost:5500"), false);
  assert.equal(origins.has("http://127.0.0.1:10000"), false);
});

test("development CORS retains localhost origins while allowing configured origins", async () => {
  const { allowedOrigins } = await import("../src/security.js");
  const origins = allowedOrigins({ production: false, configuredOrigins: ["https://dev-preview.example.com"] });
  assert.equal(origins.has("http://localhost:5500"), true);
  assert.equal(origins.has("https://dev-preview.example.com"), true);
});
