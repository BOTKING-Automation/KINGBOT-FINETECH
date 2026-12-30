import test from "node:test";
import assert from "node:assert/strict";
import { DerivTraderClient } from "../src/deriv-trader-client.js";

test("symbol specifications do not fetch contract catalogs during normal scans", async () => {
  const client = new DerivTraderClient();
  let marketRequests = 0;
  let contractRequests = 0;

  client.getMarkets = async () => {
    marketRequests += 1;
    await new Promise(resolve => setTimeout(resolve, 5));
    return [{ symbol: "frxXAUUSD", pipSize: 0.01 }];
  };
  client.getContractsFor = async () => {
    contractRequests += 1;
    throw new Error("contract catalog should be deferred");
  };

  const [first, concurrent] = await Promise.all([
    client.getSymbolSpecification("frxXAUUSD"),
    client.getSymbolSpecification("frxXAUUSD")
  ]);
  const cached = await client.getSymbolSpecification("frxXAUUSD");

  assert.equal(first.point, 0.01);
  assert.equal(concurrent.tickSize, 0.01);
  assert.equal(cached.symbol, "frxXAUUSD");
  assert.equal(marketRequests, 1);
  assert.equal(contractRequests, 0);
  assert.equal(Object.hasOwn(first, "availableContracts"), false);
});

test("contract catalog requests are deduplicated and cached after success", async () => {
  const client = new DerivTraderClient();
  let requests = 0;
  const contracts = { available: [{ contract_type: "MULTUP" }, { contract_type: "MULTDOWN" }] };

  client.resolveMarketSymbol = async symbol => symbol;
  client.marketOneShot = async payload => {
    requests += 1;
    assert.equal(payload.contracts_for, "frxXAUUSD");
    await new Promise(resolve => setTimeout(resolve, 10));
    return { contracts_for: contracts };
  };

  const [first, concurrent] = await Promise.all([
    client.getContractsFor("frxXAUUSD"),
    client.getContractsFor("frxXAUUSD")
  ]);
  const cached = await client.getContractsFor("frxXAUUSD");

  assert.deepEqual(first, contracts);
  assert.deepEqual(concurrent, contracts);
  assert.deepEqual(cached, contracts);
  assert.equal(requests, 1);
});

test("transient contract catalog failures trigger bounded retry cooldown", async () => {
  const client = new DerivTraderClient();
  let requests = 0;

  client.resolveMarketSymbol = async symbol => symbol;
  client.marketOneShot = async () => {
    requests += 1;
    throw new Error("DERIV_MARKET_REQUEST_TIMEOUT");
  };

  await assert.rejects(
    client.getContractsFor("frxXAUUSD"),
    /DERIV_MARKET_REQUEST_TIMEOUT/
  );
  await assert.rejects(
    client.getContractsFor("frxXAUUSD"),
    /DERIV_CONTRACT_CATALOG_COOLDOWN/
  );

  assert.equal(requests, 1);
  assert.equal(client.contractCatalogRetry.get("FRXXAUUSD").attempts, 1);
});

test("contract catalogs are fetched only when explicitly requested with a specification", async () => {
  const client = new DerivTraderClient();
  let contractRequests = 0;

  client.getMarkets = async () => [{ symbol: "frxXAUUSD", pipSize: 0.01 }];
  client.getContractsFor = async () => {
    contractRequests += 1;
    return { available: [{ contract_type: "MULTUP" }] };
  };

  const normal = await client.getSymbolSpecification("frxXAUUSD");
  assert.equal(contractRequests, 0);
  assert.equal(Object.hasOwn(normal, "availableContracts"), false);

  const withContracts = await client.getSymbolSpecification("frxXAUUSD", { includeContracts: true });
  assert.equal(contractRequests, 1);
  assert.equal(withContracts.availableContracts.available[0].contract_type, "MULTUP");
});
