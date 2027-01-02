import { CURATED_SOURCE, STARKNET_MAINNET_CHAIN_ID } from "./sources";
import { tokenKey, type TokenAccumulator } from "./token-list";
import type { StandardTokenList, StandardTokenListToken } from "./types";

export const QUBYT_SOURCE = {
  name: "Qubyt launchpad token list",
  url: "https://qubyt.fun/tokenlist.json",
} as const;

export const QUBYT_LAUNCHER_RPC = "https://starknet-rpc.publicnode.com";

// Qubyt launchers whose tokens trade in a plain Ekubo core pool (no
// extension). A list row is labelled only when its `extensions.launcher` is one
// of these and that launcher's onchain registry holds the token, so tokens from
// Qubyt's own DEX launcher (not an Ekubo pool) and any future launcher stay out
// until they are reviewed here.
const LAUNCHERS = [
  0x7a8463abb62b8dbd2c9852ec82c9711122897eaf2b55800e22a63db03c81c06n, // main (STRK)
  0x15ad1a0a686ec1d86706be04c615f4abfe31d8f926052b6909a911006977be3n, // QBYT pair
  0x5c2617dd49979aaaa1d308d59a3dec6a6c33876b183910c37bd77da8fd6c27bn, // any Qubyt token pair
  0x71a6d3738b31ba58d8be75df8ce1326e44f2afade83cf018517673dd17f2bcfn, // wSPYx pair
  0x3039793e301720137ac2dd4660ca62b1456f7313f32a93164b308e0d4d05c4en, // special
  0x4c3bd457c318607d28a05b4422e792d5307d1ccdeb6dd039d247311e9726950n, // main v3
  0x3350bbdfccf03f101257e6d9d9b4906b0a6f8923e5acd91cfdcf262f751d701n, // any Qubyt token pair v3
];

export const QUBYT_EKUBO_LAUNCHERS = new Set(LAUNCHERS.map(String));

// Searchable and priced, but not in the default list. The Starknet liquidity
// rule only demotes rows at 1 and above, so it leaves these alone.
export const QUBYT_VISIBILITY_PRIORITY = 0;

const chainId = STARKNET_MAINNET_CHAIN_ID.toString();
const felt = /^0x[0-9a-fA-F]{1,64}$/;
// starknet_keccak("launch_count") and starknet_keccak("launch_at").
const LAUNCH_COUNT =
  "0x2909cbec54fa14313e5709d13f10f6b636fab9ddedecc5e719687441fe9e57c";
const LAUNCH_AT =
  "0x3bb0c91d30cce45c3652bf097d5519a06b47b3dab208863658b78aea6eb6a5";
const MAX_LAUNCHES_PER_LAUNCHER = 100_000;
const RPC_BATCH_SIZE = 100;

export type StarknetCall = {
  contract: string;
  selector: string;
  calldata: string[];
};

export type StarknetCaller = (calls: StarknetCall[]) => Promise<string[][]>;

type RpcAnswer = { id: number; result?: string[]; error?: unknown };

// Calls view functions at the latest block in JSON-RPC batches.
export function starknetCaller(
  url = QUBYT_LAUNCHER_RPC,
  fetchImplementation: typeof fetch = fetch,
): StarknetCaller {
  return async (calls) => {
    const results: string[][] = [];
    for (let offset = 0; offset < calls.length; offset += RPC_BATCH_SIZE) {
      const batch = calls.slice(offset, offset + RPC_BATCH_SIZE);
      const response = await fetchImplementation(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(
          batch.map((call, id) => ({
            jsonrpc: "2.0",
            id,
            method: "starknet_call",
            params: {
              request: {
                contract_address: call.contract,
                entry_point_selector: call.selector,
                calldata: call.calldata,
              },
              block_id: "latest",
            },
          })),
        ),
      });
      if (!response.ok) {
        throw new Error(`Starknet RPC answered ${response.status}`);
      }
      const answers = (await response.json()) as RpcAnswer[];
      const byId = new Map(answers.map((answer) => [answer.id, answer]));
      for (let id = 0; id < batch.length; id++) {
        const result = byId.get(id)?.result;
        if (!Array.isArray(result) || result.length === 0) {
          throw new Error(
            `Starknet RPC returned no result for ${batch[id]?.contract}`,
          );
        }
        results.push(result);
      }
    }
    return results;
  };
}

const hex = (value: bigint) => `0x${value.toString(16)}`;

// Every token the reviewed launchers have launched, as decimal strings, read
// from each launcher's `launch_count()` and `launch_at(i)`.
export async function readQubytLaunches(
  call: StarknetCaller,
): Promise<Set<string>> {
  const counts = (
    await call(
      LAUNCHERS.map((launcher) => ({
        contract: hex(launcher),
        selector: LAUNCH_COUNT,
        calldata: [],
      })),
    )
  ).map(([count]) => BigInt(count ?? "0x0"));
  const reads = LAUNCHERS.flatMap((launcher, index) => {
    const count = counts[index] ?? 0n;
    if (count > BigInt(MAX_LAUNCHES_PER_LAUNCHER)) {
      throw new Error(
        `Qubyt launcher ${hex(launcher)} reports ${count} launches`,
      );
    }
    return Array.from({ length: Number(count) }, (_, i) => ({
      contract: hex(launcher),
      selector: LAUNCH_AT,
      calldata: [hex(BigInt(i))],
    }));
  });
  const tokens = await call(reads);
  return new Set(tokens.map(([token]) => BigInt(token ?? "0x0").toString()));
}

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

function addQubytToken(
  accumulator: TokenAccumulator,
  token: StandardTokenListToken,
): boolean {
  const added = accumulator.add(
    {
      chain_id: chainId,
      token_address: token.address,
      token_name: token.name,
      token_symbol: token.symbol,
      token_decimals: token.decimals,
      logo_url: token.logoURI ?? null,
      visibility_priority: QUBYT_VISIBILITY_PRIORITY,
      sort_order: 0,
      tags: ["qubyt"],
    },
    QUBYT_SOURCE.name,
    QUBYT_SOURCE.url,
  );
  const existing = accumulator.tokens.get(tokenKey(chainId, token.address));
  if (existing && existing.visibility_priority < QUBYT_VISIBILITY_PRIORITY) {
    existing.visibility_priority = QUBYT_VISIBILITY_PRIORITY;
  }
  return added;
}

// Adds Qubyt launches with the `qubyt` origin tag at priority 0. A token
// another source already supplied keeps its fields, is raised to 0 if it was
// hidden, and gains the tag, except Ekubo's curated rows, which this list never
// labels. Rows whose launch the launcher contracts do not confirm are skipped.
export function addQubytTokens(
  accumulator: TokenAccumulator,
  list: StandardTokenList,
  launched: ReadonlySet<string>,
): number {
  if (!Array.isArray(list.tokens)) {
    throw new Error(`${QUBYT_SOURCE.name} did not return a token list`);
  }
  let added = 0;
  let unconfirmed = 0;
  for (const token of list.tokens.filter(isEkuboLaunch)) {
    if (!launched.has(BigInt(token.address).toString())) {
      unconfirmed++;
      continue;
    }
    const key = tokenKey(chainId, token.address);
    if (accumulator.provenance.get(key)?.source_name === CURATED_SOURCE.name)
      continue;
    try {
      added += Number(addQubytToken(accumulator, token));
    } catch (error) {
      console.warn(
        `Skipping invalid token from ${QUBYT_SOURCE.name}: ${token.address}`,
        error,
      );
    }
  }
  if (unconfirmed > 0) {
    console.warn(
      `Skipped ${unconfirmed} ${QUBYT_SOURCE.name} rows that no reviewed launcher launched`,
    );
  }
  return added;
}
