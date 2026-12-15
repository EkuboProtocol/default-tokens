import { expect, test } from "bun:test";
import { previousIndependentTokens } from "./launchy";
import {
  addQubytTokens,
  QUBYT_SOURCE,
  readQubytLaunches,
  starknetCaller,
  type StarknetCall,
} from "./qubyt";
import { CURATED_SOURCE } from "./sources";
import { TokenAccumulator, tokenKey } from "./token-list";
import type { StandardTokenListToken, Token } from "./types";

const MAIN =
  "0x07a8463abb62b8dbd2c9852ec82c9711122897eaf2b55800e22a63db03c81c06";
const DEX =
  "0x0254a3b61e824c8493275cf7d6520a9e6d0e87efb698cb484e33bef0ed3e3264";
const STARKNET = "23448594291968334";
// Every address used below counts as launched unless a test says otherwise.
const launched = new Set(
  ["0xaa", "0xab", "0xa1", "0xa2", "0xa3"].map((a) => BigInt(a).toString()),
);

function row(address: string, launcher = MAIN): StandardTokenListToken {
  return {
    chainId: "0x534e5f4d41494e",
    address,
    name: "Launch",
    symbol: "LNCH",
    decimals: 18,
    logoURI: "https://qubyt.fun/ipfs/logo",
    extensions: { launchpad: "Qubyt", launcher },
  };
}

const listed: Token = {
  chain_id: STARKNET,
  token_address: "0xab",
  token_name: "Listed",
  token_symbol: "LIST",
  token_decimals: 18,
  logo_url: "https://example.com/listed.png",
  visibility_priority: 0,
  sort_order: 0,
};

test("adds confirmed Ekubo-pool launches at 0 with the qubyt tag", () => {
  const accumulator = new TokenAccumulator();
  expect(
    addQubytTokens(accumulator, { tokens: [row("0x0aa")] }, launched),
  ).toBe(1);
  const key = tokenKey(STARKNET, "0xaa");
  expect(accumulator.tokens.get(key)).toMatchObject({
    chain_id: STARKNET,
    visibility_priority: 0,
    sort_order: 0,
    logo_url: "https://qubyt.fun/ipfs/logo",
    tags: ["qubyt"],
  });
  expect(accumulator.provenance.get(key)?.source_name).toBe(QUBYT_SOURCE.name);
});

test("reads only reviewed launchers on Starknet mainnet", () => {
  const accumulator = new TokenAccumulator();
  const otherChain = { ...row("0xa3"), chainId: 1 };
  const noLauncher = { ...row("0xa2"), extensions: { launchpad: "Qubyt" } };
  const added = addQubytTokens(
    accumulator,
    {
      tokens: [row("0xa1", DEX), noLauncher, otherChain, row("bad")],
    },
    launched,
  );
  expect(added).toBe(0);
  expect(accumulator.tokens.size).toBe(0);
});

test("skips rows no reviewed launcher launched onchain", () => {
  const accumulator = new TokenAccumulator();
  expect(
    addQubytTokens(accumulator, { tokens: [row("0xbad")] }, launched),
  ).toBe(0);
  expect(accumulator.tokens.size).toBe(0);
});

test("raises a hidden listed token to 0 and tags it", () => {
  const accumulator = new TokenAccumulator();
  accumulator.add(
    { ...listed, visibility_priority: -1, sort_order: -1 },
    "Onchain token registrations",
    "https://registry",
  );
  addQubytTokens(accumulator, { tokens: [row("0xab")] }, launched);
  expect(accumulator.tokens.get(tokenKey(STARKNET, "0xab"))).toMatchObject({
    token_name: "Listed",
    visibility_priority: 0,
    sort_order: -1,
    tags: ["qubyt"],
  });
});

test("tags an already listed token without changing it", () => {
  const accumulator = new TokenAccumulator();
  accumulator.add(
    { ...listed, visibility_priority: 2 },
    "AVNU Starknet tokens",
    "https://avnu",
  );
  expect(addQubytTokens(accumulator, { tokens: [row("0xab")] }, launched)).toBe(
    0,
  );
  const token = accumulator.tokens.get(tokenKey(STARKNET, "0xab"));
  expect(token).toMatchObject({
    token_name: "Listed",
    visibility_priority: 2,
    logo_url: "https://example.com/listed.png",
    tags: ["qubyt"],
  });
});

test("never tags curated rows", () => {
  const accumulator = new TokenAccumulator();
  accumulator.add(listed, CURATED_SOURCE.name, CURATED_SOURCE.url);
  addQubytTokens(accumulator, { tokens: [row("0xab")] }, launched);
  expect(accumulator.tokens.get(tokenKey(STARKNET, "0xab"))?.tags).toBe(
    undefined,
  );
});

test("previous output keeps the qubyt tag and drops launchy", () => {
  const restored = previousIndependentTokens(
    [{ ...listed, tags: ["launchy", "qubyt"] }],
    [],
  );
  expect(restored[0]?.tags).toEqual(["qubyt"]);
});

test("rejects a document without a token array", () => {
  expect(() =>
    addQubytTokens(new TokenAccumulator(), {} as { tokens: [] }, launched),
  ).toThrow("did not return a token list");
});

test("reads every launch from each reviewed launcher", async () => {
  const seen: StarknetCall[][] = [];
  const launches = await readQubytLaunches(async (calls) => {
    seen.push(calls);
    // First batch: launch_count per launcher (2, then 0 for the rest).
    if (seen.length === 1)
      return calls.map((_, i) => [i === 0 ? "0x2" : "0x0"]);
    return calls.map((call) => [
      `0x${(0xf0n + BigInt(call.calldata[0] ?? "0")).toString(16)}`,
    ]);
  });
  expect(seen[1]?.map((call) => call.calldata)).toEqual([["0x0"], ["0x1"]]);
  expect([...launches]).toEqual(["240", "241"]);
});

test("the RPC caller fails on a missing result", async () => {
  const call = starknetCaller("https://rpc.invalid", (async () =>
    Response.json([
      { id: 0, error: { code: 40 } },
    ])) as unknown as typeof fetch);
  let failed = false;
  await call([{ contract: "0x1", selector: "0x2", calldata: [] }]).catch(() => {
    failed = true;
  });
  expect(failed).toBe(true);
});
