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

test("full and lightweight position reads share one successful portfolio request", async () => {
  const client = new DerivTraderClient();
  let requests = 0;
  const contracts = [{
    contract_id: 12345,
    underlying_symbol: "frxXAUUSD",
    contract_type: "MULTUP",
    buy_price: 1,
    entry_spot: 2000
  }];

  client.request = async payload => {
    requests += 1;
    assert.deepEqual(payload, { portfolio: 1 });
    await new Promise(resolve => setTimeout(resolve, 10));
    return { portfolio: { contracts } };
  };
  client.enrichContract = async contract => client.mapContract(contract);

  const [snapshot, live] = await Promise.all([
    client.getPortfolioSnapshot(),
    client.getLivePositions()
  ]);

  assert.equal(snapshot.length, 1);
  assert.equal(live.length, 1);
  assert.equal(snapshot[0].id, 12345);
  assert.equal(live[0].id, 12345);
  assert.equal(requests, 1);

  await client.getPortfolioSnapshot();
  await client.getLivePositions();
  assert.equal(requests, 1);
});

test("portfolio rate-limit failures share a fail-closed cooldown across position methods", async () => {
  const client = new DerivTraderClient();
  let requests = 0;

  client.request = async () => {
    requests += 1;
    throw new Error("You have reached the rate limit for portfolio.");
  };

  await assert.rejects(
    client.getPositions(),
    /rate limit for portfolio/i
  );

  await assert.rejects(
    client.getLivePositions(),
    /DERIV_PORTFOLIO_COOLDOWN/
  );

  // An explicit force refresh must not bypass a broker rate-limit cooldown.
  await assert.rejects(
    client.getLivePositions({ force: true }),
    /DERIV_PORTFOLIO_COOLDOWN/
  );

  assert.equal(requests, 1);
  assert.equal(client.portfolioRetry.attempts, 1);
  assert.ok(client.portfolioRetry.retryAt > Date.now());
  assert.equal(client.portfolioRequestCache, null);
});

test("portfolio polling recovers after its retry cooldown and clears the backoff", async () => {
  const client = new DerivTraderClient();
  let requests = 0;

  client.request = async () => {
    requests += 1;
    if (requests === 1) {
      throw new Error("You have reached the rate limit for portfolio.");
    }
    return { portfolio: { contracts: [] } };
  };

  await assert.rejects(client.getPositions(), /rate limit for portfolio/i);
  assert.equal(requests, 1);

  client.portfolioRetry.retryAt = Date.now() - 1;

  const positions = await client.getLivePositions();
  assert.deepEqual(positions, []);
  assert.equal(requests, 2);
  assert.deepEqual(client.portfolioRetry, { attempts: 0, retryAt: 0, reason: "" });
});
