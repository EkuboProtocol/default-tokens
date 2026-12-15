import { readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import postgres from "postgres";
import {
  createCloudflareImages,
  hostTokenLogos,
  type ImageSourceCache,
} from "../src/cloudflare-images";
import {
  type CoinGeckoAssetPlatform,
  validateCoinGeckoAssetPlatforms,
  validateCoinGeckoTokenList,
} from "../src/coingecko";
import {
  emptyMarketCache,
  marketsFromCache,
  mergeMarketRefresh,
  selectMarketIdsToRefresh,
  type CoinGeckoMarketCache,
} from "../src/coingecko-markets";
import {
  enrichCoinGeckoSupplies,
  indexCoinGeckoTokenIds,
  type CoinGeckoCoin,
  type CoinGeckoMarket,
} from "../src/coingecko-supply";
import {
  buildBridgeRelationships,
  collectBridgeSourceLinks,
} from "../src/bridge-sources";
import { linksFromTokenList, type ProvenancedLink } from "../src/bridges";
import { fetchJson, isRateLimited } from "../src/fetch-json";
import {
  addQubytTokens,
  QUBYT_SOURCE,
  readQubytLaunches,
  starknetCaller,
} from "../src/qubyt";
import {
  addLaunchyTokens,
  previousIndependentTokens,
  readLaunchyTokens,
} from "../src/launchy";
import {
  COINGECKO_PRO_API_BASE_URL,
  COINGECKO_PRO_TOKEN_LISTS,
  COINGECKO_SUPPLY_PLATFORMS,
  CURATED_SOURCE,
  NATIVE_CURRENCIES,
  PREVIOUS_OUTPUT_SOURCE,
  REMOTE_TOKEN_LISTS,
  sourceVisibilityPriority,
  STARKNET_AVNU_TOKEN_SOURCES,
  STARKNET_MAINNET_CHAIN_ID,
  TOKEN_REGISTRY_SOURCE,
} from "../src/sources";
import { validateTokenListSchema } from "../src/schema";
import {
  applyStarknetLiquidityRule,
  describeStarknetDemotion,
  fetchStarknetMarketData,
  restorePreviousStarknetDemotions,
} from "../src/starknet-liquidity";
import {
  TokenAccumulator,
  assertHostedLogos,
  backfillPreviousTokens,
  restorePreviousSupplies,
  validateBridgeRelationships,
  validateGeneratedBridgeRelationships,
  validateNativeCurrencies,
  validateTokenList,
} from "../src/token-list";
import type {
  CoinGeckoTokenSource,
  StandardTokenList,
  Token,
  TokenListDocument,
  TokenProvenance,
  TokenSource,
} from "../src/types";

const root = resolve(import.meta.dir, "..");
const withoutRegistrations = process.argv.includes("--without-registrations");
const addressRegex = /^0x[a-fA-F0-9]+$/;
const coinGeckoMarketBatchSize = 250;

type AvnuToken = {
  name: string;
  address: string;
  symbol: string;
  decimals: number;
  logoUri?: string;
  extensions?: {
    coingeckoId?: string;
  };
};

type AvnuTokenResponse = {
  content?: AvnuToken[];
};

async function readJson<T>(path: string, fallback?: T): Promise<T> {
  try {
    return JSON.parse(await readFile(resolve(root, path), "utf8")) as T;
  } catch (error) {
    if (fallback !== undefined) return fallback;
    throw error;
  }
}

async function writeJson(path: string, value: unknown): Promise<void> {
  await writeFile(resolve(root, path), `${JSON.stringify(value, null, 2)}\n`);
}

async function fetchCoinGeckoMarkets(
  coinIds: string[],
  headers: HeadersInit,
): Promise<CoinGeckoMarket[]> {
  const markets: CoinGeckoMarket[] = [];
  for (
    let offset = 0;
    offset < coinIds.length;
    offset += coinGeckoMarketBatchSize
  ) {
    const batch = coinIds.slice(offset, offset + coinGeckoMarketBatchSize);
    const parameters = new URLSearchParams({
      vs_currency: "usd",
      ids: batch.join(","),
      per_page: String(batch.length),
      page: "1",
      sparkline: "false",
      locale: "en",
      precision: "full",
    });
    const response = await fetchJson<CoinGeckoMarket[]>(
      `CoinGecko Pro markets batch ${offset / coinGeckoMarketBatchSize + 1}`,
      `${COINGECKO_PRO_API_BASE_URL}/coins/markets?${parameters}`,
      { headers },
    );
    if (!Array.isArray(response)) {
      throw new Error("CoinGecko Pro markets did not return an array");
    }
    const requestedIds = new Set(batch);
    const unexpectedMarket = response.find(
      (market) => typeof market.id === "string" && !requestedIds.has(market.id),
    );
    if (unexpectedMarket?.id) {
      throw new Error(
        `CoinGecko Pro markets returned unexpected coin ${unexpectedMarket.id}`,
      );
    }
    markets.push(...response);
  }
  return markets;
}

// A remote list that cannot be downloaded must not fail the run or delete the
// rows it contributed: the source is skipped and the previous generated list
// is folded back in (see the backfill in main). Generation starts from the
// curated inputs each time, so without the backfill a skipped source's tokens
// would vanish from the published list.
function warnSourceSkipped(sourceName: string, error: unknown): void {
  console.warn(
    `Skipping ${sourceName}: ${error instanceof Error ? error.message : String(error)}. ` +
      `This run publishes the previous run's rows for that source, so it is degraded, not current.`,
  );
}

// A CoinGecko quota problem degrades the list to the last known good CoinGecko
// data instead of deleting the ~24 chains CoinGecko is the only source for.
function warnCoinGeckoSkipped(phase: string, error: unknown): void {
  console.warn(
    `CoinGecko is rate limited (429): SKIPPING ${phase}. This run publishes the previous run's CoinGecko data, so it is degraded, not current — check the COINGECKO_API_KEY plan and quota.`,
  );
  console.warn(error instanceof Error ? error.message : String(error));
}

async function addCoinGeckoChainList(
  accumulator: TokenAccumulator,
  listLinks: ProvenancedLink[],
  source: CoinGeckoTokenSource,
  headers: HeadersInit,
): Promise<void> {
  const list = await fetchJson<StandardTokenList>(source.name, source.url, {
    headers,
  });
  validateCoinGeckoTokenList(list, source);
  const added = addStandardTokenList(accumulator, listLinks, source, list);
  console.log(`Added ${added} tokens from ${source.name}`);
}

async function addCoinGeckoProTokenLists(
  accumulator: TokenAccumulator,
  listLinks: ProvenancedLink[],
  headers: HeadersInit,
): Promise<{
  platforms: CoinGeckoAssetPlatform[] | null;
  skippedSources: string[];
}> {
  try {
    const platforms = await fetchJson<CoinGeckoAssetPlatform[]>(
      "CoinGecko Pro asset platforms",
      `${COINGECKO_PRO_API_BASE_URL}/asset_platforms`,
      { headers },
    );
    validateCoinGeckoAssetPlatforms(platforms, COINGECKO_PRO_TOKEN_LISTS);

    const skippedSources: string[] = [];
    for (const source of COINGECKO_PRO_TOKEN_LISTS) {
      try {
        await addCoinGeckoChainList(accumulator, listLinks, source, headers);
      } catch (error) {
        skippedSources.push(source.name);
        warnSourceSkipped(source.name, error);
      }
    }
    return { platforms, skippedSources };
  } catch (error) {
    if (!isRateLimited(error)) {
      warnSourceSkipped("the CoinGecko Pro token lists", error);
      return { platforms: null, skippedSources: [] };
    }
    warnCoinGeckoSkipped("the CoinGecko Pro token lists", error);
    return { platforms: null, skippedSources: [] };
  }
}

function logSupplyStats(
  tokens: Token[],
  supplyStats: ReturnType<typeof enrichCoinGeckoSupplies>,
  ambiguousTokenCount: number,
): void {
  const totalSupplyCount = tokens.filter(
    (token) => token.total_supply != null,
  ).length;
  const circulatingSupplyCount = tokens.filter(
    (token) => token.circulating_supply != null,
  ).length;
  console.log(
    [
      `CoinGecko supply enrichment mapped ${supplyStats.tokensWithCoinGeckoId}/${tokens.length} tokens (${ambiguousTokenCount} ambiguous)`,
      `found market data for ${supplyStats.tokensWithMarketData}`,
      `added ${supplyStats.circulatingSuppliesAdded} circulating and ${supplyStats.totalSuppliesAdded} total supplies`,
      `finished with ${circulatingSupplyCount} circulating and ${totalSupplyCount} total supplies`,
      `skipped ${supplyStats.invalidSupplyValues} invalid values`,
      `observed ${supplyStats.inconsistentCoinGeckoSupplies} upstream supply inconsistencies`,
    ].join(", "),
  );
}

async function refreshCoinGeckoSupplies(options: {
  tokens: Token[];
  accumulator: TokenAccumulator;
  platforms: CoinGeckoAssetPlatform[];
  headers: HeadersInit;
  previousMarketCache: CoinGeckoMarketCache;
}): Promise<{ marketCache: CoinGeckoMarketCache; skipped: boolean }> {
  const { tokens, accumulator, platforms, headers, previousMarketCache } =
    options;
  try {
    const coinGeckoCoins = await fetchJson<CoinGeckoCoin[]>(
      "CoinGecko Pro coins list",
      `${COINGECKO_PRO_API_BASE_URL}/coins/list?include_platform=true`,
      { headers },
    );
    const { idsByToken, ambiguousTokenKeys } = indexCoinGeckoTokenIds(
      tokens,
      coinGeckoCoins,
      platforms,
      COINGECKO_SUPPLY_PLATFORMS,
      accumulator.coinGeckoIds,
    );
    const coinIds = [...new Set(idsByToken.values())].sort();
    const refreshedIds = selectMarketIdsToRefresh(coinIds, previousMarketCache);
    const marketCache = mergeMarketRefresh({
      cache: previousMarketCache,
      coinIds,
      refreshedIds,
      markets: await fetchCoinGeckoMarkets(refreshedIds, headers),
      refreshedAt: new Date().toISOString(),
    });
    console.log(
      `Refreshed CoinGecko supplies for ${refreshedIds.length}/${coinIds.length} coins (slot ${previousMarketCache.rotation_slot ?? 0} of ${marketCache.rotation_slots})`,
    );
    logSupplyStats(
      tokens,
      enrichCoinGeckoSupplies(
        tokens,
        idsByToken,
        marketsFromCache(marketCache),
      ),
      ambiguousTokenKeys.length,
    );
    return { marketCache, skipped: false };
  } catch (error) {
    if (!isRateLimited(error)) throw error;
    warnCoinGeckoSkipped("the CoinGecko supply refresh", error);
    return { marketCache: previousMarketCache, skipped: true };
  }
}

function addStandardTokenList(
  accumulator: TokenAccumulator,
  listLinks: ProvenancedLink[],
  source: TokenSource,
  list: StandardTokenList,
): number {
  if (!Array.isArray(list.tokens)) {
    throw new Error(`${source.name} did not return a token list`);
  }

  let added = 0;
  for (const token of list.tokens) {
    try {
      added += Number(
        accumulator.add(
          {
            chain_id: String(token.chainId),
            token_address: token.address,
            token_name: token.name,
            token_symbol: token.symbol,
            token_decimals: token.decimals,
            logo_url: token.logoURI ?? null,
            visibility_priority: sourceVisibilityPriority(
              source,
              String(token.chainId),
            ),
            sort_order: 0,
          },
          source.name,
          source.url,
          token.extensions?.coinGeckoId ?? token.extensions?.coingeckoId,
        ),
      );
    } catch (error) {
      console.warn(
        `Skipping invalid token from ${source.name}: ${token.address}`,
        error,
      );
    }
  }
  listLinks.push(...linksFromTokenList(list, source));

  return added;
}

async function addRemoteTokenLists(
  accumulator: TokenAccumulator,
  listLinks: ProvenancedLink[],
): Promise<string[]> {
  const skippedSources: string[] = [];
  for (const source of REMOTE_TOKEN_LISTS) {
    try {
      const list = await fetchJson<StandardTokenList>(source.name, source.url);
      const added = addStandardTokenList(accumulator, listLinks, source, list);
      console.log(`Added ${added} tokens from ${source.name}`);
    } catch (error) {
      skippedSources.push(source.name);
      warnSourceSkipped(source.name, error);
    }
  }
  return skippedSources;
}

function isValidAvnuToken(token: AvnuToken): boolean {
  return (
    Boolean(token.name) &&
    Boolean(token.symbol) &&
    typeof token.decimals === "number" &&
    addressRegex.test(token.address)
  );
}

async function addAvnuSource(
  accumulator: TokenAccumulator,
  source: (typeof STARKNET_AVNU_TOKEN_SOURCES)[number],
  trackedAvnuAddresses: Set<string>,
): Promise<number> {
  const response = await fetchJson<AvnuTokenResponse>(source.name, source.url);
  if (!Array.isArray(response.content)) {
    throw new Error(`${source.name} did not return a token page`);
  }

  let added = 0;
  for (const token of response.content) {
    if (!isValidAvnuToken(token)) {
      continue;
    }
    const addressKey = token.address.toLowerCase();
    if (source.skipIfTracked && trackedAvnuAddresses.has(addressKey)) continue;
    trackedAvnuAddresses.add(addressKey);

    added += Number(
      accumulator.add(
        {
          chain_id: STARKNET_MAINNET_CHAIN_ID.toString(),
          token_address: token.address,
          token_name: token.name,
          token_symbol: token.symbol,
          token_decimals: token.decimals,
          logo_url: token.logoUri ?? null,
          visibility_priority: source.visibilityPriority,
          sort_order: 0,
        },
        source.name,
        source.url,
        token.extensions?.coingeckoId,
      ),
    );
  }
  return added;
}

async function addQubytList(accumulator: TokenAccumulator): Promise<string[]> {
  try {
    const [list, launched] = await Promise.all([
      fetchJson<StandardTokenList>(QUBYT_SOURCE.name, QUBYT_SOURCE.url),
      readQubytLaunches(starknetCaller()),
    ]);
    console.log(
      `Added ${addQubytTokens(accumulator, list, launched)} tokens from ${QUBYT_SOURCE.name} (${launched.size} launches onchain)`,
    );
    return [];
  } catch (error) {
    warnSourceSkipped(QUBYT_SOURCE.name, error);
    return [QUBYT_SOURCE.name];
  }
}

async function addAvnuTokens(accumulator: TokenAccumulator): Promise<string[]> {
  const skippedSources: string[] = [];
  const trackedAvnuAddresses = new Set<string>();
  for (const source of STARKNET_AVNU_TOKEN_SOURCES) {
    try {
      const added = await addAvnuSource(
        accumulator,
        source,
        trackedAvnuAddresses,
      );
      console.log(`Added ${added} tokens from ${source.name}`);
    } catch (error) {
      skippedSources.push(source.name);
      warnSourceSkipped(source.name, error);
    }
  }
  return skippedSources;
}

async function addIndexedTokens(
  accumulator: TokenAccumulator,
  previous: Token[],
): Promise<Token[]> {
  if (withoutRegistrations) {
    if (previous.some((token) => token.tags?.includes("launchy"))) {
      throw new Error(
        "Cannot replace a tagged export with --without-registrations",
      );
    }
    return [];
  }
  const connectionString = process.env.PG_CONNECTION_STRING;
  if (!connectionString) {
    throw new Error(
      "PG_CONNECTION_STRING is required (or pass --without-registrations for a source-only local run)",
    );
  }

  const sql = postgres(connectionString, { connect_timeout: 10 });
  try {
    const tokens = await sql<
      {
        chain_id: bigint;
        token_address: string;
        token_name: string;
        token_symbol: string;
        token_decimals: number;
        total_supply: string;
      }[]
    >`
      SELECT chain_id,
             address AS token_address,
             name AS token_name,
             symbol AS token_symbol,
             decimals AS token_decimals,
             total_supply
      FROM latest_token_registrations_view
    `;

    let added = 0;
    for (const token of tokens) {
      added += Number(
        accumulator.add(
          {
            chain_id: token.chain_id.toString(),
            token_address: `0x${BigInt(token.token_address).toString(16)}`,
            token_name: token.token_name,
            token_symbol: token.token_symbol,
            token_decimals: token.token_decimals,
            total_supply: token.total_supply,
            logo_url: null,
            visibility_priority: -1,
            sort_order: -1,
          },
          TOKEN_REGISTRY_SOURCE.name,
          TOKEN_REGISTRY_SOURCE.url,
        ),
      );
    }
    console.log(`Added ${added} onchain-registered tokens`);
    return await readLaunchyTokens(sql, previous);
  } finally {
    await sql.end({ timeout: 5 });
  }
}

async function applyStarknetVisibility(
  tokens: Token[],
  accumulator: TokenAccumulator,
  previousTokens: Token[],
): Promise<void> {
  let marketData;
  try {
    marketData = await fetchStarknetMarketData();
  } catch (error) {
    const restored = restorePreviousStarknetDemotions(tokens, previousTokens);
    console.warn(
      `Skipping the Starknet liquidity rule: ${error instanceof Error ? error.message : String(error)}. ` +
        `Kept ${restored} demotions from the previous generated list.`,
    );
    return;
  }
  const curatedKeys = new Set(
    [...accumulator.provenance.entries()]
      .filter(
        ([, provenance]) => provenance.source_name === CURATED_SOURCE.name,
      )
      .map(([key]) => key),
  );
  const demotions = applyStarknetLiquidityRule(tokens, marketData, curatedKeys);
  console.log(
    `Demoted ${demotions.length} Starknet tokens without a price or Ekubo liquidity`,
  );
  for (const demotion of demotions) {
    const line = describeStarknetDemotion(demotion);
    // A curated token is a deliberate choice: surface its demotion as a
    // workflow warning so it is reviewed, and either fixed at the source or
    // exempted in STARKNET_LIQUIDITY_EXEMPTIONS.
    if (demotion.curated) {
      console.warn(`::warning title=Curated Starknet token demoted::${line}`);
    } else {
      console.log(`  ${line}`);
    }
  }
}

async function main(): Promise<void> {
  const curatedDocument = await readJson<TokenListDocument>(
    "curated-tokens.json",
  );
  validateTokenListSchema(curatedDocument, "curated-tokens.json");
  validateNativeCurrencies(
    curatedDocument.tokens,
    NATIVE_CURRENCIES,
    "curated",
    "curated-tokens.json",
  );
  const previousDocument = await readJson<TokenListDocument>(
    "tokens.json",
    curatedDocument,
  );
  validateTokenListSchema(previousDocument, "tokens.json");
  const imageSourceCache = await readJson<ImageSourceCache>(
    "image-sources.json",
    {},
  );

  const accumulator = new TokenAccumulator();
  const listLinks: ProvenancedLink[] = [];

  for (const token of curatedDocument.tokens) {
    if (token.tags)
      throw new Error("Curated tokens cannot assign indexed origin tags");
    accumulator.add(token, CURATED_SOURCE.name, CURATED_SOURCE.url);
  }
  console.log(`Loaded ${accumulator.tokens.size} curated tokens`);

  const launchyTokens = await addIndexedTokens(
    accumulator,
    previousDocument.tokens,
  );

  const skippedSources = await addRemoteTokenLists(accumulator, listLinks);

  const coinGeckoApiKey = process.env.COINGECKO_API_KEY?.trim();
  if (!coinGeckoApiKey) {
    throw new Error(
      "COINGECKO_API_KEY is required to download the CoinGecko Pro token lists",
    );
  }
  const coinGeckoHeaders = {
    "x-cg-pro-api-key": coinGeckoApiKey,
  };
  const { platforms: coinGeckoPlatforms, skippedSources: skippedCoinGecko } =
    await addCoinGeckoProTokenLists(accumulator, listLinks, coinGeckoHeaders);
  skippedSources.push(...skippedCoinGecko);

  skippedSources.push(...(await addAvnuTokens(accumulator)));
  skippedSources.push(...(await addQubytList(accumulator)));

  const bridgeSources = await collectBridgeSourceLinks();

  if (!coinGeckoPlatforms || skippedSources.length > 0) {
    if (skippedSources.length > 0) {
      console.warn(
        `Skipped ${skippedSources.length} token source(s): ${skippedSources.join(", ")}.`,
      );
    }
    const backfill = backfillPreviousTokens(
      accumulator,
      previousIndependentTokens(
        previousDocument.tokens,
        await readJson<TokenProvenance[]>("token-sources.json"),
      ),
      PREVIOUS_OUTPUT_SOURCE.name,
      PREVIOUS_OUTPUT_SOURCE.url,
    );
    console.warn(
      `Backfilled ${backfill.tokensRestored} tokens and ${backfill.suppliesRestored} supplies from the previous generated list`,
    );
  }

  console.log(
    `Added ${addLaunchyTokens(accumulator, launchyTokens)} Launchy-only tokens`,
  );
  const tokens = [...accumulator.tokens.values()];
  await applyStarknetVisibility(tokens, accumulator, previousDocument.tokens);
  const previousMarketCache = await readJson<CoinGeckoMarketCache>(
    "coingecko-markets.json",
    emptyMarketCache(),
  );
  const supplyRefresh = coinGeckoPlatforms
    ? await refreshCoinGeckoSupplies({
        tokens,
        accumulator,
        platforms: coinGeckoPlatforms,
        headers: coinGeckoHeaders,
        previousMarketCache,
      })
    : { marketCache: previousMarketCache, skipped: true };
  const marketCache = supplyRefresh.marketCache;
  if (supplyRefresh.skipped) {
    const restored = restorePreviousSupplies(tokens, previousDocument.tokens);
    console.warn(
      `Restored ${restored} supplies from the previous generated list`,
    );
  }

  const cloudflareAccountId = process.env.CLOUDFLARE_ACCOUNT_ID;
  const cloudflareApiToken = process.env.CLOUDFLARE_API_TOKEN;
  const cloudflareDeliveryHash = process.env.CLOUDFLARE_IMAGES_DELIVERY_HASH;
  const cloudflareVariant = process.env.CLOUDFLARE_IMAGES_VARIANT ?? "logo";
  const cloudflareRequestIntervalMs = Number(
    process.env.CLOUDFLARE_IMAGES_REQUEST_INTERVAL_MS ?? "300",
  );
  if (!cloudflareAccountId || !cloudflareApiToken || !cloudflareDeliveryHash) {
    throw new Error(
      "CLOUDFLARE_ACCOUNT_ID, CLOUDFLARE_API_TOKEN, and CLOUDFLARE_IMAGES_DELIVERY_HASH are required",
    );
  }
  if (
    !Number.isFinite(cloudflareRequestIntervalMs) ||
    cloudflareRequestIntervalMs < 0
  ) {
    throw new Error(
      "CLOUDFLARE_IMAGES_REQUEST_INTERVAL_MS must be a non-negative number",
    );
  }

  const provenance = [...accumulator.provenance.values()];
  const bridgeRelationships = buildBridgeRelationships({
    tokens,
    curated: curatedDocument.bridge_relationships,
    batches: bridgeSources.batches,
    listLinks,
    previous: previousDocument.bridge_relationships,
    skippedSources: [...skippedSources, ...bridgeSources.skippedSources],
  });
  const cache = await hostTokenLogos({
    tokens,
    previousTokens: previousDocument.tokens,
    imageSourceCache,
    logoCandidates: accumulator.logoCandidates,
    cloudflare: await createCloudflareImages({
      accountId: cloudflareAccountId,
      apiToken: cloudflareApiToken,
      deliveryHash: cloudflareDeliveryHash,
      variant: cloudflareVariant,
      requestIntervalMs: cloudflareRequestIntervalMs,
    }),
  });

  validateTokenList(tokens);
  validateBridgeRelationships(bridgeRelationships);
  validateGeneratedBridgeRelationships(bridgeRelationships, tokens);
  validateNativeCurrencies(
    tokens,
    NATIVE_CURRENCIES,
    "generated",
    "tokens.json",
  );
  assertHostedLogos(tokens, cloudflareDeliveryHash, cloudflareVariant);
  const tokenList = {
    $schema: "./token-list.schema.json",
    tokens,
    bridge_relationships: bridgeRelationships,
  } satisfies TokenListDocument;
  validateTokenListSchema(tokenList);

  await Promise.all([
    writeJson("tokens.json", tokenList),
    writeJson("token-sources.json", provenance),
    writeJson("image-sources.json", cache),
    writeJson("coingecko-markets.json", marketCache),
  ]);

  console.log(
    `Wrote ${tokens.length} tokens and ${bridgeRelationships.length} bridge relationships`,
  );
}

main().catch((error) => {
  console.error("Token-list update failed", error);
  process.exitCode = 1;
});
