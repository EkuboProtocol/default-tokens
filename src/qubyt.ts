import { CURATED_SOURCE, STARKNET_MAINNET_CHAIN_ID } from "./sources";
import { tokenKey, type TokenAccumulator } from "./token-list";
import type { StandardTokenList, StandardTokenListToken, Token } from "./types";

export const QUBYT_SOURCE = {
  name: "Qubyt launchpad token list",
  url: "https://qubyt.fun/tokenlist.json",
} as const;

// Qubyt launchers whose tokens trade in a plain Ekubo core pool (no
// extension). A list row is labelled only when its `extensions.launcher` is one
// of these, so tokens from Qubyt's own DEX launcher (not an Ekubo pool) and
// any future launcher stay out until they are reviewed here.
export const QUBYT_EKUBO_LAUNCHERS = new Set(
  [
    0x7a8463abb62b8dbd2c9852ec82c9711122897eaf2b55800e22a63db03c81c06n, // main (STRK)
    0x15ad1a0a686ec1d86706be04c615f4abfe31d8f926052b6909a911006977be3n, // QBYT pair
    0x5c2617dd49979aaaa1d308d59a3dec6a6c33876b183910c37bd77da8fd6c27bn, // any Qubyt token pair
    0x71a6d3738b31ba58d8be75df8ce1326e44f2afade83cf018517673dd17f2bcfn, // wSPYx pair
    0x3039793e301720137ac2dd4660ca62b1456f7313f32a93164b308e0d4d05c4en, // special
  ].map(String),
);

const chainId = STARKNET_MAINNET_CHAIN_ID.toString();
const felt = /^0x[0-9a-fA-F]{1,64}$/;

function isEkuboLaunch(token: StandardTokenListToken): boolean {
  const launcher = token.extensions?.launcher;
  return (
    String(token.chainId).toLowerCase() === "0x534e5f4d41494e" &&
    felt.test(token.address) &&
    typeof launcher === "string" &&
    felt.test(launcher) &&
    QUBYT_EKUBO_LAUNCHERS.has(BigInt(launcher).toString())
  );
}

function qubytToken(token: StandardTokenListToken): Token {
  return {
    chain_id: chainId,
    token_address: token.address,
    token_name: token.name,
    token_symbol: token.symbol,
    token_decimals: token.decimals,
    logo_url: token.logoURI ?? null,
    visibility_priority: -1,
    sort_order: -1,
    tags: ["qubyt"],
  };
}

// Adds Qubyt launches at -1 with the `qubyt` origin tag. A token another
// source already supplied keeps its fields and gains only the tag, except
// Ekubo's curated rows, which this list never labels.
export function addQubytTokens(
  accumulator: TokenAccumulator,
  list: StandardTokenList,
): number {
  if (!Array.isArray(list.tokens)) {
    throw new Error(`${QUBYT_SOURCE.name} did not return a token list`);
  }
  let added = 0;
  for (const token of list.tokens.filter(isEkuboLaunch)) {
    const key = tokenKey(chainId, token.address);
    if (accumulator.provenance.get(key)?.source_name === CURATED_SOURCE.name)
      continue;
    try {
      added += Number(
        accumulator.add(qubytToken(token), QUBYT_SOURCE.name, QUBYT_SOURCE.url),
      );
    } catch (error) {
      console.warn(
        `Skipping invalid token from ${QUBYT_SOURCE.name}: ${token.address}`,
        error,
      );
    }
  }
  return added;
}
