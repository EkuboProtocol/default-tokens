import { expect, test } from "bun:test";
import {
  applyStarknetLiquidityRule,
  fetchStarknetMarketData,
  parseStarknetMarketData,
  restorePreviousStarknetDemotions,
  STARKNET_DEMOTED_VISIBILITY_PRIORITY,
  type StarknetMarketData,
} from "./starknet-liquidity";
import { tokenKey } from "./token-list";
import type { Token } from "./types";

const STARKNET = "0x534e5f4d41494e";

function token(address: string, overrides: Partial<Token> = {}): Token {
  return {
    chain_id: STARKNET,
    token_address: address,
    token_name: `Token ${address}`,
    token_symbol: `T${address}`,
    token_decimals: 18,
    logo_url: null,
    visibility_priority: 1,
    sort_order: 0,
    ...overrides,
  };
}

const ONE = 10n ** 18n;
// 0xa: healthy, 0xb: priced but ~$0 in pools, 0xc: liquid but unpriced.
const market: StarknetMarketData = {
  usdPrices: new Map([
    [0xan, 2],
    [0xbn, 100],
  ]),
  poolBalances: new Map([
    [0xan, 50_000n * ONE],
    [0xbn, ONE / 1_000n],
    [0xcn, 1_000_000n * ONE],
  ]),
};

test("demotes a visible Starknet token with approximately zero liquidity", () => {
  const thin = token("0xb");
  const [demotion] = applyStarknetLiquidityRule([thin], market, new Set());
  expect(thin.visibility_priority).toBe(STARKNET_DEMOTED_VISIBILITY_PRIORITY);
  expect(demotion?.reason).toBe("low_liquidity");
  expect(demotion?.previousPriority).toBe(1);
  expect(demotion?.liquidityUsd).toBeCloseTo(0.1);
});

test("demotes a visible Starknet token with no price, however liquid", () => {
  const unpriced = token("0x0c", { visibility_priority: 3 });
  const [demotion] = applyStarknetLiquidityRule([unpriced], market, new Set());
  expect(unpriced.visibility_priority).toBe(
    STARKNET_DEMOTED_VISIBILITY_PRIORITY,
  );
  expect(demotion).toMatchObject({
    reason: "no_price",
    previousPriority: 3,
    usdPrice: null,
    liquidityUsd: null,
  });
});

test("leaves a healthy Starknet token unchanged, in either chain ID form", () => {
  const hex = token("0xa", { visibility_priority: 3 });
  const decimal = token("0x0a", { chain_id: "23448594291968334" });
  expect(applyStarknetLiquidityRule([hex, decimal], market, new Set())).toEqual(
    [],
  );
  expect(hex.visibility_priority).toBe(3);
  expect(decimal.visibility_priority).toBe(1);
});

test("leaves a token with approximately zero liquidity on another chain unchanged", () => {
  const ethereum = token("0xb", { chain_id: "1" });
  const unpriced = token("0xc", { chain_id: "8453" });
  expect(
    applyStarknetLiquidityRule([ethereum, unpriced], market, new Set()),
  ).toEqual([]);
  expect(ethereum.visibility_priority).toBe(1);
  expect(unpriced.visibility_priority).toBe(1);
});

test("does not touch Starknet tokens that are already below priority 1", () => {
  const searchable = token("0xb", { visibility_priority: 0 });
  const hidden = token("0xc", { visibility_priority: -1 });
  expect(
    applyStarknetLiquidityRule([searchable, hidden], market, new Set()),
  ).toEqual([]);
  expect(hidden.visibility_priority).toBe(-1);
});

test("flags curated demotions and honours explicit exemptions", () => {
  const curated = token("0xb");
  const exempt = token("0xc");
  const demotions = applyStarknetLiquidityRule(
    [curated, exempt],
    market,
    new Set([tokenKey(curated.chain_id, curated.token_address)]),
    { "0xc": "kept visible for a reviewed reason" },
  );
  expect(demotions.map((demotion) => demotion.curated)).toEqual([true]);
  expect(exempt.visibility_priority).toBe(1);
});

test("a token is promoted again once its price and liquidity return", () => {
  // Each run starts from the source priority, so the rule is the only thing
  // that can lower it.
  const recovered = token("0xc");
  const priced: StarknetMarketData = {
    ...market,
    usdPrices: new Map([...market.usdPrices, [0xcn, 1]]),
  };
  expect(applyStarknetLiquidityRule([recovered], priced, new Set())).toEqual(
    [],
  );
  expect(recovered.visibility_priority).toBe(1);
});

test("refuses an empty API answer instead of demoting every token", () => {
  expect(() => parseStarknetMarketData({}, { tvlByToken: [] })).toThrow();
  expect(() =>
    parseStarknetMarketData(
      { "0xa": 1 },
      { tvlByToken: [{ token: "0xa", balance: "1", chain_id: "0x1" }] },
    ),
  ).toThrow();
});

test("reads Ekubo prices and sums Starknet pool balances", async () => {
  const responses: Record<string, unknown> = {
    "/tokens/prices": { "0x0a": 2, "0x0b": 0 },
    "/overview/tvl": {
      tvlByToken: [
        { token: "0xa", balance: "5", chain_id: STARKNET },
        { token: "0x0a", balance: "7", chain_id: STARKNET },
        { token: "0xa", balance: "1000", chain_id: "0x1" },
      ],
    },
  };
  const fetchStub = ((input: string) => {
    const url = new URL(input);
    expect(url.searchParams.get("chainId")).toBe("23448594291968334");
    return Promise.resolve(Response.json(responses[url.pathname]));
  }) as typeof globalThis.fetch;
  const data = await fetchStarknetMarketData(fetchStub);
  expect([...data.usdPrices]).toEqual([[0xan, 2]]);
  expect([...data.poolBalances]).toEqual([[0xan, 12n]]);
});

test("keeps the previous demotions when the API cannot be read", () => {
  const demoted = token("0xb");
  const neverDemoted = token("0xa");
  const elsewhere = token("0xb", { chain_id: "1" });
  const restored = restorePreviousStarknetDemotions(
    [demoted, neverDemoted, elsewhere],
    [
      token("0x0b", { chain_id: "23448594291968334", visibility_priority: 0 }),
      token("0xa"),
      token("0xb", { chain_id: "1", visibility_priority: 0 }),
    ],
  );
  expect(restored).toBe(1);
  expect(demoted.visibility_priority).toBe(0);
  expect(neverDemoted.visibility_priority).toBe(1);
  expect(elsewhere.visibility_priority).toBe(1);
});
