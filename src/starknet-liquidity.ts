import { fetchJson } from "./fetch-json";
import { STARKNET_MAINNET_CHAIN_ID } from "./sources";
import { tokenKey } from "./token-list";
import type { Token } from "./types";

// The Starknet token picker shows tokens at visibility priority 1 and above
// first. A token there that nobody can trade on Ekubo — no pool liquidity worth
// mentioning, or no USD price at all — only gets in the way of the tokens
// people are looking for. This rule demotes those tokens on Starknet only:
// elsewhere Ekubo is one venue among many, and Ekubo liquidity says little
// about whether a token belongs in the picker.

export const EKUBO_API_BASE_URL = "https://prod-api.ekubo.org";

// "Approximately zero liquidity": the USD value of the token's balance across
// every Ekubo pool on Starknet, at the latest Ekubo price, is below this.
// Measured on 2026-12-10, every visible Starknet token below $1,000 held less
// than $310 and every one above held more than $2,000, so the cut-off is not
// sensitive to the exact figure.
export const STARKNET_MIN_LIQUIDITY_USD = 1_000;

// Demoted tokens drop to 0, not -1: they stay searchable, and Ekubo's Starknet
// price fetchers only price tokens at priority 0 and above. A token demoted
// below 0 would never get a price back, so it could never be promoted again.
export const STARKNET_DEMOTED_VISIBILITY_PRIORITY = 0;

// A curated token that should stay visible despite the rule, with the reason.
// Keys are lowercase hex addresses without leading zeros. Every exemption is a
// deliberate, reviewed decision; the rule never skips a curated token
// silently.
export const STARKNET_LIQUIDITY_EXEMPTIONS: Readonly<Record<string, string>> =
  {};

export type StarknetMarketData = {
  // USD price of one whole token, keyed by token address.
  usdPrices: ReadonlyMap<bigint, number>;
  // Raw token balance held in Ekubo pools on Starknet, keyed by address.
  poolBalances: ReadonlyMap<bigint, bigint>;
};

export type StarknetDemotionReason = "no_price" | "low_liquidity";

export type StarknetDemotion = {
  token: Token;
  previousPriority: number;
  usdPrice: number | null;
  liquidityUsd: number | null;
  reason: StarknetDemotionReason;
  curated: boolean;
};

type TvlResponse = {
  tvlByToken?: { token: string; balance: string; chain_id: string }[];
};

export function isStarknetToken(token: Pick<Token, "chain_id">): boolean {
  return BigInt(token.chain_id) === STARKNET_MAINNET_CHAIN_ID;
}

export function parseStarknetMarketData(
  prices: Record<string, number>,
  tvl: TvlResponse,
): StarknetMarketData {
  const usdPrices = new Map<bigint, number>();
  for (const [address, price] of Object.entries(prices)) {
    if (Number.isFinite(price) && price > 0) {
      usdPrices.set(BigInt(address), price);
    }
  }
  const poolBalances = new Map<bigint, bigint>();
  for (const entry of tvl.tvlByToken ?? []) {
    if (BigInt(entry.chain_id) !== STARKNET_MAINNET_CHAIN_ID) continue;
    const address = BigInt(entry.token);
    poolBalances.set(
      address,
      (poolBalances.get(address) ?? 0n) + BigInt(entry.balance),
    );
  }
  // An empty answer means the API is broken, not that Starknet has no
  // liquidity. Demoting every token on it would empty the token picker.
  if (usdPrices.size === 0 || poolBalances.size === 0) {
    throw new Error(
      `Ekubo API returned ${usdPrices.size} Starknet prices and ${poolBalances.size} pool balances`,
    );
  }
  return { usdPrices, poolBalances };
}

export async function fetchStarknetMarketData(
  fetchImplementation?: typeof globalThis.fetch,
): Promise<StarknetMarketData> {
  const chainId = STARKNET_MAINNET_CHAIN_ID.toString();
  const config = { fetch: fetchImplementation };
  // Prices for every token row, not only visible ones, so a demoted token is
  // promoted again once it has a price.
  const prices = await fetchJson<Record<string, number>>(
    "Ekubo Starknet token prices",
    `${EKUBO_API_BASE_URL}/tokens/prices?chainId=${chainId}&minVisibilityPriority=-100`,
    config,
  );
  const tvl = await fetchJson<TvlResponse>(
    "Ekubo Starknet TVL",
    `${EKUBO_API_BASE_URL}/overview/tvl?chainId=${chainId}`,
    config,
  );
  return parseStarknetMarketData(prices, tvl);
}

export function starknetTokenMarket(
  token: Token,
  data: StarknetMarketData,
): { usdPrice: number | null; liquidityUsd: number | null } {
  const address = BigInt(token.token_address);
  const usdPrice = data.usdPrices.get(address) ?? null;
  if (usdPrice === null) return { usdPrice, liquidityUsd: null };
  const balance = data.poolBalances.get(address) ?? 0n;
  const liquidityUsd =
    (Number(balance) / 10 ** token.token_decimals) * usdPrice;
  return { usdPrice, liquidityUsd };
}

function demotionReason(
  market: ReturnType<typeof starknetTokenMarket>,
): StarknetDemotionReason | null {
  if (market.usdPrice === null) return "no_price";
  if ((market.liquidityUsd ?? 0) < STARKNET_MIN_LIQUIDITY_USD) {
    return "low_liquidity";
  }
  return null;
}

// Demotes, in place, every visible Starknet token without a price or with
// approximately zero Ekubo liquidity, and returns what it demoted. The rule
// runs on each update from the source priorities, so a token is promoted
// again as soon as its price and liquidity return.
export function applyStarknetLiquidityRule(
  tokens: Token[],
  data: StarknetMarketData,
  curatedKeys: ReadonlySet<string>,
  exemptions: Readonly<Record<string, string>> = STARKNET_LIQUIDITY_EXEMPTIONS,
): StarknetDemotion[] {
  const demotions: StarknetDemotion[] = [];
  for (const token of tokens) {
    if (token.visibility_priority <= STARKNET_DEMOTED_VISIBILITY_PRIORITY)
      continue;
    if (!isStarknetToken(token)) continue;
    const address = BigInt(token.token_address);
    if (exemptions[`0x${address.toString(16)}`] !== undefined) continue;
    const market = starknetTokenMarket(token, data);
    const reason = demotionReason(market);
    if (reason === null) continue;
    demotions.push({
      token,
      previousPriority: token.visibility_priority,
      ...market,
      reason,
      curated: curatedKeys.has(tokenKey(token.chain_id, token.token_address)),
    });
    token.visibility_priority = STARKNET_DEMOTED_VISIBILITY_PRIORITY;
  }
  return demotions;
}

// When the Ekubo API cannot be read, keep the previous run's demotions rather
// than promoting every token back to its source priority for the outage.
export function restorePreviousStarknetDemotions(
  tokens: Token[],
  previousTokens: Token[],
): number {
  const previousPriority = new Map<string, number>();
  for (const previous of previousTokens) {
    if (isStarknetToken(previous)) {
      previousPriority.set(
        tokenKey(previous.chain_id, previous.token_address),
        previous.visibility_priority,
      );
    }
  }
  let restored = 0;
  for (const token of tokens) {
    if (!isStarknetToken(token)) continue;
    const previous = previousPriority.get(
      tokenKey(token.chain_id, token.token_address),
    );
    if (
      previous === STARKNET_DEMOTED_VISIBILITY_PRIORITY &&
      token.visibility_priority > previous
    ) {
      token.visibility_priority = previous;
      restored++;
    }
  }
  return restored;
}

function formatUsd(value: number | null): string {
  return value === null ? "none" : `$${value.toFixed(2)}`;
}

export function describeStarknetDemotion(demotion: StarknetDemotion): string {
  const { token } = demotion;
  return (
    `${token.token_symbol} ${token.token_address}: priority ` +
    `${demotion.previousPriority} -> ${STARKNET_DEMOTED_VISIBILITY_PRIORITY} ` +
    `(${demotion.reason}; price ${formatUsd(demotion.usdPrice)}, ` +
    `Ekubo liquidity ${formatUsd(demotion.liquidityUsd)})`
  );
}
